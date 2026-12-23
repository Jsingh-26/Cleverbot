import { useEffect, useRef } from 'react';
import { formatModelName } from '../lib/config';
import { downloadMessageAsHtml } from '../lib/exportMessage';
import { highlightCodeBlocks, safeMarkdown } from '../lib/markdown';
import type { KnowledgeCitation } from '../lib/knowledgeBase';

export type LocalMessage = {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  modelId?: string | null;
  streaming?: boolean;
  requestedFile?: 'html';
  retryable?: boolean;
  citations?: KnowledgeCitation[];
};

type Props = {
  message: LocalMessage;
  onRetry?: () => void;
  retryDisabled?: boolean;
};

export function MessageBubble({ message, onRetry, retryDisabled = false }: Props) {
  const contentRef = useRef<HTMLDivElement>(null);
  const type = message.role === 'assistant' ? 'bot' : message.role;
  const showHtmlFile =
    message.role === 'assistant' &&
    !message.streaming &&
    message.requestedFile === 'html' &&
    message.content.trim().length > 0;

  useEffect(() => {
    const el = contentRef.current;
    if (!el || message.role !== 'assistant') return;

    const html = safeMarkdown(message.content);
    if (html === null) {
      el.textContent = message.content;
    } else {
      el.innerHTML = html;
      if (!message.streaming) {
        highlightCodeBlocks(el);
        el.querySelectorAll('pre').forEach((pre) => {
          if (pre.querySelector('.code-copy-btn')) return;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'code-copy-btn';
          btn.textContent = 'Copy';
          btn.setAttribute('aria-label', 'Copy code');
          btn.addEventListener('click', () => {
            const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? '';
            void navigator.clipboard?.writeText(code).then(() => {
              btn.textContent = 'Copied';
              window.setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
            });
          });
          pre.appendChild(btn);
        });
      }
    }
  }, [message.content, message.role, message.streaming]);

  return (
    <div className={`message-wrapper ${type}`}>
      <div className="message-content">
        <div className={`avatar ${type}-avatar`}>
          {type === 'user' ? 'U' : type === 'error' ? '!' : 'C'}
        </div>
        <div className="message" ref={contentRef}>
          {message.role !== 'assistant' ? (
            <>
              <span>{message.content}</span>
              {message.role === 'error' && message.retryable && onRetry && (
                <div className="error-actions">
                  <button
                    type="button"
                    className="error-retry-btn"
                    disabled={retryDisabled}
                    onClick={onRetry}
                  >
                    Try again
                  </button>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
      {message.role === 'assistant' && !message.streaming && message.citations && message.citations.length > 0 && (
        <div className="kb-citations" aria-label="Knowledge Base sources">
          <div className="kb-citations-label">Sources from your Knowledge Base</div>
          <div className="kb-citations-list">
            {message.citations.map((c, idx) => (
              <div key={`${c.docTitle}-${idx}`} className="kb-citation-card">
                <div className="kb-citation-title">
                  {c.docTitle}
                  {c.section ? <span className="kb-citation-section"> · {c.section}</span> : null}
                </div>
                <p className="kb-citation-snippet">{c.snippet}</p>
              </div>
            ))}
          </div>
        </div>
      )}
      {message.role === 'assistant' && !message.streaming && (
        <div className="message-meta">
          {message.modelId && (
            <div className="model-info">
              <div className="model-name" role="status">
                Answered with {formatModelName(message.modelId)}
              </div>
            </div>
          )}
          {showHtmlFile && (
            <div className="message-actions" role="group" aria-label="Requested file">
              <button
                type="button"
                className="msg-dl-btn"
                title="Download requested HTML file"
                aria-label="Download requested HTML file"
                onClick={() => downloadMessageAsHtml(message.content)}
              >
                <span className="msg-dl-icon" aria-hidden="true">
                  HTML
                </span>
                <span className="msg-dl-label">Download file</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ThinkingIndicator() {
  return (
    <div className="thinking" role="status" aria-live="polite">
      <span>Thinking</span>
      <div className="dots">
        <div className="dot" />
        <div className="dot" />
        <div className="dot" />
      </div>
    </div>
  );
}
