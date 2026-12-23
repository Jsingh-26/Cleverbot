import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { useConvexAuth, useMutation, useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import {
  detectTaskHint,
  makeApiRequest,
  processStream,
  refreshSessionModels,
  type ChatMessage,
} from '../lib/api';
import {
  buildApiContent,
  buildPersistContent,
  revokeAttachmentPreviews,
  type ChatAttachment,
} from '../lib/attachments';
import {
  buildRagSystemPrompt,
  hitsToCitations,
  searchKnowledgeChunks,
  type KnowledgeCitation,
} from '../lib/knowledgeBase';
import {
  deleteGuestThread,
  loadGuestThreads,
  upsertGuestThread,
  type GuestThread,
} from '../lib/guestHistory';
import { useKnowledgeBase } from '../hooks/useKnowledgeBase';
import { ChatInput } from './ChatInput';
import { MessageBubble, ThinkingIndicator, type LocalMessage } from './MessageBubble';
import { ThemeToggle } from './ThemeToggle';
import { useTheme } from '../hooks/useTheme';
import { requestsHtmlFile } from '../lib/fileIntent';

const MAX_HISTORY_MESSAGES = 24;
const FALLBACK_BUDGET_MS = 22_000;
const PER_ATTEMPT_TIMEOUT_MS = 12_000;

type RetryContext = {
  historyForApi: ChatMessage[];
  hasImages: boolean;
  forceWebSearch: boolean;
  requestedFile?: 'html';
  citations?: KnowledgeCitation[];
  workingThreadId: Id<'threads'> | null;
  userMsgId: string;
};

type CleverbotUpdatesPlugin = {
  checkForUpdates: () => Promise<{ updateAvailable: boolean; state?: 'up-to-date' | 'allow-installs' | 'installing' }>;
};
const CleverbotUpdates = registerPlugin<CleverbotUpdatesPlugin>('CleverbotUpdates');

type Props = {
  activeThreadId: Id<'threads'> | null;
  onThreadCreated: (id: Id<'threads'>) => void;
  onNewChat: () => void;
  onCall?: () => void;
  onOpenKnowledgeBase: () => void;
  autoFocusInput?: boolean;
};

export function ChatPane({
  activeThreadId,
  onThreadCreated,
  onNewChat,
  onCall,
  onOpenKnowledgeBase,
  autoFocusInput = true,
}: Props) {
  const { isAuthenticated } = useConvexAuth();
  const { resolved, toggleTheme } = useTheme();
  const { docs: kbDocs, chunks: kbChunks } = useKnowledgeBase();
  const createThread = useMutation(api.threads.createThread);
  const appendMessage = useMutation(api.messages.appendMessage);

  const remoteMessages = useQuery(
    api.messages.listMessages,
    isAuthenticated && activeThreadId ? { threadId: activeThreadId } : 'skip',
  );

  const [guestThreads, setGuestThreads] = useState<GuestThread[]>(() => loadGuestThreads());
  const [activeGuestId, setActiveGuestId] = useState<string>(() => `g-${Date.now()}`);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [localMessages, setLocalMessages] = useState<LocalMessage[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const displayRef = useRef<HTMLDivElement>(null);
  const persistedAssistantIds = useRef(new Set<string>());
  const citationsByContent = useRef(new Map<string, KnowledgeCitation[]>());
  const activeRequest = useRef<AbortController | null>(null);
  const lastRetryContext = useRef<RetryContext | null>(null);

  const displayMessages: LocalMessage[] = useMemo(() => {
    if (!isAuthenticated || !activeThreadId) {
      return localMessages;
    }
    let previousUserRequestedHtml = false;
    const remote = (remoteMessages ?? []).map((m) => {
      const requestedFile =
        m.role === 'assistant' && previousUserRequestedHtml ? ('html' as const) : undefined;
      if (m.role === 'user') previousUserRequestedHtml = requestsHtmlFile(m.content);
      return {
        id: m._id,
        role: m.role as 'user' | 'assistant',
        content: m.content,
        modelId: m.modelId,
        requestedFile,
        citations: m.role === 'assistant' ? citationsByContent.current.get(m.content) : undefined,
      };
    });
    const remoteIds = new Set(remote.map((m) => m.content + m.role));
    const pending = localMessages.filter((m) => {
      if (m.role === 'error') return true;
      if (m.streaming) return true;
      return !remoteIds.has(m.content + m.role);
    });
    return [...remote, ...pending];
  }, [isAuthenticated, activeThreadId, remoteMessages, localMessages]);

  const isHome = displayMessages.length === 0 && !thinking;

  // Persist completed guest chats to localStorage automatically
  useEffect(() => {
    if (isAuthenticated) return;
    const finished = localMessages.filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.streaming);
    if (!finished.length) return;
    setGuestThreads((prev) => upsertGuestThread(prev, activeGuestId, finished));
  }, [isAuthenticated, localMessages, activeGuestId]);

  useEffect(() => {
    const el = displayRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [displayMessages, thinking]);

  const startFreshChat = useCallback(() => {
    activeRequest.current?.abort();
    setLocalMessages([]);
    setActiveGuestId(`g-${Date.now()}`);
    setHistoryOpen(false);
    onNewChat();
  }, [onNewChat]);

  const openGuestThread = useCallback((thread: GuestThread) => {
    activeRequest.current?.abort();
    setActiveGuestId(thread.id);
    setLocalMessages(thread.messages);
    setHistoryOpen(false);
  }, []);

  const removeGuestThread = useCallback((id: string) => {
    setGuestThreads((prev) => deleteGuestThread(prev, id));
    if (id === activeGuestId) {
      setLocalMessages([]);
      setActiveGuestId(`g-${Date.now()}`);
    }
  }, [activeGuestId]);

  const buildConversation = useCallback(
    (msgs: LocalMessage[], latestApiContent?: ChatMessage['content'], ragSystemPrompt?: string): ChatMessage[] => {
      const base: ChatMessage[] = msgs
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({
          role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: m.content,
        }));
      if (latestApiContent !== undefined && base.length > 0) {
        for (let i = base.length - 1; i >= 0; i--) {
          if (base[i].role === 'user') {
            base[i] = { role: 'user', content: latestApiContent };
            break;
          }
        }
      }
      if (ragSystemPrompt) {
        return [{ role: 'system', content: ragSystemPrompt }, ...base];
      }
      return base;
    },
    [],
  );

  const runModelFallback = useCallback(
    async (ctx: RetryContext, controller: AbortController): Promise<string | null> => {
      const task = detectTaskHint(ctx.historyForApi, { hasImages: ctx.hasImages });
      const models = await refreshSessionModels({ task });
      if (controller.signal.aborted) return null;

      let succeeded = false;
      let assistantReply: string | null = null;
      let rateLimitedMessage: string | null = null;
      const deadline = Date.now() + FALLBACK_BUDGET_MS;

      const attempts: Array<{ auto: boolean; index: number; label: string }> = [
        { auto: true, index: 0, label: 'auto' },
        ...models.slice(0, 5).map((id, index) => ({
          auto: false,
          index,
          label: id,
        })),
      ];

      for (const attempt of attempts) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;

        const result = await makeApiRequest(ctx.historyForApi, attempt.index, {
          models,
          auto: attempt.auto,
          maxRetries: 1,
          timeoutMs: Math.min(remaining, PER_ATTEMPT_TIMEOUT_MS),
          signal: controller.signal,
          forceWebSearch: ctx.forceWebSearch,
        });
        if (!result.success) {
          if (result.aborted || controller.signal.aborted) break;
          if (result.rateLimited) {
            const wait = result.retryAfter ? ` Wait about ${result.retryAfter}s and try again.` : ' Wait a moment and try again.';
            rateLimitedMessage = `You’re sending messages a little too fast.${wait}`;
            break;
          }
          console.warn(`Model ${attempt.label} failed:`, result.error);
          continue;
        }

        setThinking(false);
        const botId = `local-bot-${Date.now()}`;
        let usedModelId = result.modelId;
        setLocalMessages((prev) => [
          ...prev,
          {
            id: botId,
            role: 'assistant',
            content: '',
            modelId: usedModelId,
            streaming: true,
            requestedFile: ctx.requestedFile,
            citations: ctx.citations,
          },
        ]);

        let rawResponse = '';
        try {
          const { received, modelId: streamedModelId } = await processStream(
            result.response,
            (chunk) => {
              rawResponse += chunk;
              setLocalMessages((prev) =>
                prev.map((m) => (m.id === botId ? { ...m, content: rawResponse } : m)),
              );
            },
            {
              signal: controller.signal,
              onModelId: (id) => {
                usedModelId = id;
                setLocalMessages((prev) =>
                  prev.map((m) => (m.id === botId ? { ...m, modelId: id } : m)),
                );
              },
            },
          );

          if (streamedModelId) usedModelId = streamedModelId;

          if (!received || !rawResponse.trim()) {
            throw new Error('Model returned an empty response');
          }

          if (ctx.citations?.length) {
            citationsByContent.current.set(rawResponse, ctx.citations);
          }

          setLocalMessages((prev) =>
            prev.map((m) =>
              m.id === botId
                ? { ...m, content: rawResponse, streaming: false, modelId: usedModelId, citations: ctx.citations }
                : m,
            ),
          );

          if (isAuthenticated && ctx.workingThreadId) {
            await appendMessage({
              threadId: ctx.workingThreadId,
              role: 'assistant',
              content: rawResponse,
              modelId: usedModelId,
            });
            persistedAssistantIds.current.add(botId);
            setLocalMessages((prev) =>
              prev.filter((m) => m.id !== ctx.userMsgId && m.id !== botId),
            );
          }

          lastRetryContext.current = null;
          assistantReply = rawResponse;
          succeeded = true;
          break;
        } catch (streamError) {
          if (controller.signal.aborted) {
            setLocalMessages((prev) =>
              prev.map((m) => (m.id === botId ? { ...m, streaming: false } : m)),
            );
            break;
          }
          console.warn(`Stream from ${attempt.label} failed:`, (streamError as Error).message);
          setLocalMessages((prev) => prev.filter((m) => m.id !== botId));
        }
      }

      if (!succeeded && !controller.signal.aborted) {
        setThinking(false);
        lastRetryContext.current = ctx;
        setLocalMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'error',
            content:
              rateLimitedMessage ??
              'The free AI models are busy right now. Please try again in a moment.',
            retryable: true,
          },
        ]);
      }

      return assistantReply;
    },
    [appendMessage, isAuthenticated],
  );

  const sendMessage = useCallback(
    async (text: string, attachments: ChatAttachment[] = [], forceWebSearch = false): Promise<string | null> => {
      if (isProcessing) return null;
      if (!text.trim() && attachments.length === 0) return null;

      setIsProcessing(true);
      setThinking(true);
      const controller = new AbortController();
      activeRequest.current = controller;

      const persistContent = buildPersistContent(text, attachments);
      const apiContent = buildApiContent(text, attachments);
      const hasImages = attachments.some((a) => a.kind === 'image');
      const requestedFile = requestsHtmlFile(text) ? ('html' as const) : undefined;

      const kbHits = kbChunks.length > 0 ? searchKnowledgeChunks(text, kbChunks, { topK: 5, maxChars: 5500 }) : [];
      const ragSystemPrompt = kbHits.length > 0 ? buildRagSystemPrompt(kbHits, kbDocs.map((d) => d.title)) : undefined;
      const citations = kbHits.length > 0 ? hitsToCitations(kbHits) : undefined;

      const userMsg: LocalMessage = {
        id: `local-user-${Date.now()}`,
        role: 'user',
        content: persistContent,
      };

      let workingThreadId = activeThreadId;
      let assistantReply: string | null = null;

      try {
        setLocalMessages((prev) => [...prev.filter((m) => m.role !== 'error'), userMsg]);

        if (isAuthenticated) {
          if (!workingThreadId) {
            workingThreadId = await createThread({});
            onThreadCreated(workingThreadId);
          }
          await appendMessage({
            threadId: workingThreadId,
            role: 'user',
            content: persistContent,
          });
        }

        const historyForApi = buildConversation(
          isAuthenticated && activeThreadId && remoteMessages
            ? [
                ...remoteMessages.map((m) => ({
                  id: m._id,
                  role: m.role as 'user' | 'assistant',
                  content: m.content,
                })),
                ...localMessages,
                userMsg,
              ]
            : [...localMessages, userMsg],
          apiContent,
          ragSystemPrompt,
        );

        assistantReply = await runModelFallback(
          {
            historyForApi,
            hasImages,
            forceWebSearch,
            requestedFile,
            citations,
            workingThreadId,
            userMsgId: userMsg.id,
          },
          controller,
        );
      } catch (error) {
        if (controller.signal.aborted) return assistantReply;
        console.error('Unexpected error in sendMessage:', error);
        setThinking(false);
        setLocalMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'error',
            content: 'Something went wrong while sending your message. Please try again.',
            retryable: Boolean(lastRetryContext.current),
          },
        ]);
      } finally {
        if (activeRequest.current === controller) activeRequest.current = null;
        revokeAttachmentPreviews(attachments);
        setIsProcessing(false);
        setThinking(false);
      }

      return assistantReply;
    },
    [
      activeThreadId,
      appendMessage,
      buildConversation,
      createThread,
      isAuthenticated,
      isProcessing,
      kbChunks,
      kbDocs,
      localMessages,
      onThreadCreated,
      remoteMessages,
      runModelFallback,
    ],
  );

  const retryLastMessage = useCallback(async () => {
    const ctx = lastRetryContext.current;
    if (!ctx || isProcessing) return;

    setIsProcessing(true);
    setThinking(true);
    setLocalMessages((prev) => prev.filter((m) => m.role !== 'error'));
    const controller = new AbortController();
    activeRequest.current = controller;

    try {
      await runModelFallback(ctx, controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Unexpected error on retry:', error);
      setThinking(false);
      setLocalMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'error',
          content: 'Something went wrong while retrying. Please try again.',
          retryable: true,
        },
      ]);
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      setIsProcessing(false);
      setThinking(false);
    }
  }, [isProcessing, runModelFallback]);

  const checkForUpdates = useCallback(async () => {
    setUpdateStatus('Checking…');
    try {
      const { updateAvailable, state } = await CleverbotUpdates.checkForUpdates();
      setUpdateStatus(
        state === 'allow-installs'
          ? 'Allow installs from Cleverbot, then check again'
          : updateAvailable
            ? 'Installing update…'
            : 'Up to date',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/tester/i.test(message)) {
        window.open('https://github.com/Jsingh-26/Cleverbot/releases/latest', '_blank');
        setUpdateStatus('Get the new app from GitHub');
      } else {
        setUpdateStatus(message || 'Update check failed');
      }
    } finally {
      window.setTimeout(() => setUpdateStatus(null), 3500);
    }
  }, []);

  const stopGenerating = useCallback(() => {
    activeRequest.current?.abort();
    setThinking(false);
    setIsProcessing(false);
  }, []);

  return (
    <div className={`chat-pane${isHome ? ' chat-pane--home' : ''}`}>
      <header className={`header${isHome ? ' header--minimal' : ''}`} role="banner">
        <div className="header-leading">
          {!isAuthenticated && guestThreads.length > 0 && (
            <button
              type="button"
              className="header-icon-btn"
              aria-label="Recent chats"
              aria-expanded={historyOpen}
              title="Recent chats"
              onClick={() => setHistoryOpen((v) => !v)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <path d="M3 12h18M3 6h18M3 18h12" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="header-wordmark"
            onClick={startFreshChat}
            title="New chat"
          >
            Cleverbot
          </button>
          {!isHome && (
            <button
              type="button"
              className="header-icon-btn"
              aria-label="New chat"
              title="New chat"
              onClick={startFreshChat}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          )}
        </div>
        <div className="header-actions">
          {Capacitor.isNativePlatform() && (
            <button type="button" className="header-update-btn" onClick={() => void checkForUpdates()}>
              {updateStatus ?? 'Update'}
            </button>
          )}
          <button
            type="button"
            className={`header-icon-btn${kbDocs.length > 0 ? ' header-icon-btn--kb-active' : ''}`}
            onClick={onOpenKnowledgeBase}
            aria-label={kbDocs.length > 0 ? `Knowledge Base (${kbDocs.length} documents)` : 'Knowledge Base'}
            title={kbDocs.length > 0 ? `Knowledge Base (${kbDocs.length})` : 'Knowledge Base'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden="true">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
            {kbDocs.length > 0 && <span className="header-icon-badge">{kbDocs.length}</span>}
          </button>
          <ThemeToggle resolved={resolved} onToggle={toggleTheme} />
        </div>
      </header>

      {!isAuthenticated && historyOpen && (
        <div className="guest-history-backdrop" onClick={() => setHistoryOpen(false)}>
          <aside
            className="guest-history-drawer"
            aria-label="Recent chats"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="guest-history-head">
              <span>Recent</span>
              <button type="button" className="header-icon-btn" aria-label="Close" onClick={() => setHistoryOpen(false)}>
                ✕
              </button>
            </div>
            <button type="button" className="guest-history-new" onClick={startFreshChat}>
              + New chat
            </button>
            <ul className="guest-history-list">
              {guestThreads.map((t) => (
                <li key={t.id} className={`guest-history-item${t.id === activeGuestId && !isHome ? ' guest-history-item--active' : ''}`}>
                  <button type="button" className="guest-history-title" onClick={() => openGuestThread(t)}>
                    {t.title}
                  </button>
                  <button
                    type="button"
                    className="guest-history-del"
                    aria-label={`Delete ${t.title}`}
                    onClick={() => removeGuestThread(t.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}

      {isHome ? (
        <main className="home-stage" aria-label="Start a conversation">
          <div className="home-center">
            <h1 className="home-wordmark">Cleverbot</h1>
            <ChatInput
              variant="hero"
              disabled={isProcessing}
              isGenerating={isProcessing}
              onStop={stopGenerating}
              onSend={(text, attachments, forceWebSearch) => void sendMessage(text, attachments, forceWebSearch)}
              onOpenKnowledgeBase={onOpenKnowledgeBase}
              autoFocus={autoFocusInput}
            />
            {onCall && (
              <button type="button" className="home-call-btn" onClick={onCall}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
                </svg>
                <span>Call Nora</span>
              </button>
            )}
          </div>
        </main>
      ) : (
        <>
          <div id="chat-display" role="log" aria-label="Chat messages" ref={displayRef}>
            <div className="message-container" role="list">
              {displayMessages.map((m) => (
                <MessageBubble
                  key={m.id}
                  message={m}
                  onRetry={m.role === 'error' && m.retryable ? () => void retryLastMessage() : undefined}
                  retryDisabled={isProcessing}
                />
              ))}
              {thinking && <ThinkingIndicator />}
            </div>
          </div>

          <ChatInput
            variant="dock"
            disabled={isProcessing}
            isGenerating={isProcessing}
            onStop={stopGenerating}
            onSend={(text, attachments, forceWebSearch) => void sendMessage(text, attachments, forceWebSearch)}
            onCall={onCall}
            onOpenKnowledgeBase={onOpenKnowledgeBase}
            autoFocus={autoFocusInput}
          />
        </>
      )}
    </div>
  );
}
