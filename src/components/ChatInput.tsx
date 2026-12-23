import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  type ChatAttachment,
  loadAttachment,
  revokeAttachmentPreviews,
} from '../lib/attachments';

type Props = {
  disabled?: boolean;
  isGenerating?: boolean;
  onStop?: () => void;
  onSend: (text: string, attachments: ChatAttachment[]) => void;
  /** Opens a voice call with Nora; shown inside the docked composer only (never duplicated in hero). */
  onCall?: () => void;
  /** Opens the Knowledge Base drawer (docs chip, "Paste text" option). */
  onOpenKnowledgeBase?: () => void;
  /** Documents picked via + (PDF, DOCX, TXT, MD, CSV…) are ingested into the persistent Knowledge Base. */
  onAddKnowledgeFiles?: (files: File[]) => Promise<void> | void;
  /** Opens the Knowledge Base drawer with the paste-text form ready. */
  onPasteToKnowledgeBase?: () => void;
  kbDocCount?: number;
  kbBusy?: boolean;
  variant?: 'hero' | 'dock';
  /** Focus the message box on mount (off while Nora's screen covers the chat). */
  autoFocus?: boolean;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as Window & {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function ChatInput({
  disabled,
  isGenerating,
  onStop,
  onSend,
  onCall,
  onOpenKnowledgeBase,
  onAddKnowledgeFiles,
  onPasteToKnowledgeBase,
  kbDocCount = 0,
  kbBusy = false,
  variant = 'dock',
  autoFocus = true,
}: Props) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [speechSupported] = useState(() => Boolean(getSpeechRecognitionCtor()));
  const fileRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseValueRef = useRef('');

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !disabled;

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!attachMenuRef.current?.contains(e.target as Node)) setAttachMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAttachMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [attachMenuOpen]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    if (listening) stopListening();
    const text = value.trim();
    const pending = attachments;
    onSend(text, pending);
    setValue('');
    setAttachments([]);
    setAttachError(null);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const victim = prev.find((a) => a.id === id);
      if (victim) revokeAttachmentPreviews([victim]);
      return prev.filter((a) => a.id !== id);
    });
  };

  const isImageFile = (file: File) =>
    file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name);

  // One picker for everything: images attach to this message, documents go to the Knowledge Base.
  const onPickFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setAttachError(null);
    setUploadStatus(null);
    const images: File[] = [];
    const docs: File[] = [];
    for (const file of Array.from(files)) (isImageFile(file) ? images : docs).push(file);

    const next: ChatAttachment[] = [];
    for (const file of images) {
      try {
        next.push(await loadAttachment(file));
      } catch (err) {
        setAttachError(err instanceof Error ? err.message : 'Could not add image');
      }
    }
    if (next.length) setAttachments((prev) => [...prev, ...next].slice(0, 6));

    if (docs.length && onAddKnowledgeFiles) {
      setUploadStatus(docs.length === 1 ? `Adding “${docs[0].name}” to Knowledge Base…` : `Adding ${docs.length} documents to Knowledge Base…`);
      try {
        await onAddKnowledgeFiles(docs);
        setUploadStatus(null);
      } catch (err) {
        setUploadStatus(null);
        setAttachError(err instanceof Error ? err.message : 'Could not add document');
      }
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const stopListening = () => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    }
    setListening(false);
  };

  const toggleListening = () => {
    if (!speechSupported || disabled) return;

    if (listening) {
      stopListening();
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || 'en-US';
    baseValueRef.current = value;
    recognitionRef.current = recognition;

    recognition.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) finalChunk += transcript;
        else interim += transcript;
      }
      if (finalChunk) {
        const sep = baseValueRef.current && !baseValueRef.current.endsWith(' ') ? ' ' : '';
        baseValueRef.current = `${baseValueRef.current}${sep}${finalChunk.trim()}`;
      }
      const interimText = interim.trim();
      const next =
        interimText.length > 0
          ? `${baseValueRef.current}${baseValueRef.current && !baseValueRef.current.endsWith(' ') ? ' ' : ''}${interimText}`
          : baseValueRef.current;
      setValue(next);
    };

    recognition.onerror = (event) => {
      const err = event.error || '';
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        setAttachError('Microphone permission denied. Allow mic access to use voice input.');
      } else if (err && err !== 'aborted' && err !== 'no-speech') {
        setAttachError('Voice input failed. Try again.');
      }
      setListening(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      setValue(baseValueRef.current);
    };

    try {
      recognition.start();
      setListening(true);
      setAttachError(null);
    } catch {
      setAttachError('Could not start voice input.');
      setListening(false);
      recognitionRef.current = null;
    }
  };

  const micTitle = !speechSupported
    ? 'Voice input is not supported in this browser'
    : listening
      ? 'Stop listening'
      : 'Voice dictation';

  return (
    <div
      className={`input-section input-section--${variant}`}
      role="form"
      aria-label="Message input"
    >
      {attachments.length > 0 && (
        <ul className="attach-chips" aria-label="Attachments">
          {attachments.map((a) => (
            <li key={a.id} className={`attach-chip attach-chip--${a.kind}`}>
              {a.kind === 'image' && a.previewUrl ? (
                <img src={a.previewUrl} alt="" className="attach-thumb" />
              ) : (
                <span className="attach-file-icon" aria-hidden="true">
                  📄
                </span>
              )}
              <span className="attach-name" title={a.name}>
                {a.name}
              </span>
              <button
                type="button"
                className="attach-remove"
                aria-label={`Remove ${a.name}`}
                onClick={() => removeAttachment(a.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {(kbDocCount > 0 || kbBusy) && onOpenKnowledgeBase && (
        <div className="kb-chip-row">
          <button
            type="button"
            className="kb-chip"
            onClick={onOpenKnowledgeBase}
            aria-label={kbBusy ? 'Adding documents to Knowledge Base' : `Knowledge Base: ${kbDocCount} ${kbDocCount === 1 ? 'doc' : 'docs'} loaded. Open to view or remove.`}
            title="View or remove Knowledge Base documents"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
            <span>{kbBusy ? 'Adding document…' : `${kbDocCount} ${kbDocCount === 1 ? 'doc' : 'docs'} loaded`}</span>
          </button>
        </div>
      )}
      {uploadStatus && (
        <p className="attach-status" role="status">
          {uploadStatus}
        </p>
      )}
      {attachError && (
        <p className="attach-error" role="alert">
          {attachError}
        </p>
      )}
      <form className={`input-group composer-pill composer-pill--${variant}`} onSubmit={submit}>
        <input
          ref={fileRef}
          type="file"
          className="visually-hidden"
          accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.txt,.md,.markdown,.csv,.json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv,application/json"
          multiple
          onChange={(e) => void onPickFiles(e.target.files)}
        />

        <div className="attach-menu" ref={attachMenuRef}>
          <button
            type="button"
            className={`composer-icon-btn${attachMenuOpen ? ' composer-icon-btn--active' : ''}`}
            aria-label="Add a file, image, or document"
            aria-expanded={attachMenuOpen}
            aria-haspopup="menu"
            disabled={disabled}
            onClick={() => setAttachMenuOpen((v) => !v)}
            title="Add file or image"
          >
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          {attachMenuOpen && (
            <div className="attach-menu-panel" role="menu" aria-label="Add options">
              <button
                type="button"
                role="menuitem"
                className="attach-menu-item"
                onClick={() => {
                  setAttachMenuOpen(false);
                  fileRef.current?.click();
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M21 15V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
                </svg>
                <span>Upload file or image</span>
              </button>
              {(onPasteToKnowledgeBase || onOpenKnowledgeBase) && (
                <button
                  type="button"
                  role="menuitem"
                  className="attach-menu-item"
                  onClick={() => {
                    setAttachMenuOpen(false);
                    (onPasteToKnowledgeBase ?? onOpenKnowledgeBase)?.();
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                    <rect x="8" y="3" width="8" height="4" rx="1" />
                    <path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2" />
                  </svg>
                  <span>Paste text to Knowledge Base</span>
                </button>
              )}
              <p className="attach-menu-hint">Images attach to your message. Documents (PDF, DOCX, TXT…) go to your Knowledge Base for chat and Nora calls.</p>
            </div>
          )}
        </div>

        <textarea
          ref={composerRef}
          id="chat-input"
          rows={1}
          placeholder={listening ? 'Listening…' : 'Ask anything…'}
          aria-label="Type your message"
          autoFocus={autoFocus}
          disabled={disabled}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />

        <button
          type="button"
          className={`composer-icon-btn${listening ? ' composer-icon-btn--listening' : ''}`}
          aria-label={micTitle}
          aria-pressed={listening}
          title={micTitle}
          disabled={disabled || !speechSupported}
          onClick={toggleListening}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        </button>

        {variant === 'dock' && onCall && (
          <button
            type="button"
            className="composer-icon-btn composer-icon-btn--call"
            aria-label="Call Nora"
            title="Call Nora"
            onClick={onCall}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
            </svg>
          </button>
        )}

        {isGenerating ? (
          <button id="stop" className="composer-send-btn composer-send-btn--stop" type="button" aria-label="Stop generating" onClick={onStop}>
            <span className="stop-icon" aria-hidden="true" />
          </button>
        ) : (
          <button id="send" className="composer-send-btn" type="submit" aria-label="Send message" disabled={!canSend}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        )}
      </form>
    </div>
  );
}
