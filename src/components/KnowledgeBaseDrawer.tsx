import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { ACCEPTED_KB_EXTENSIONS } from '../lib/knowledgeBase';
import { useKnowledgeBase } from '../hooks/useKnowledgeBase';
import { BACK_LAYER, useAndroidBackClose } from '../hooks/useAndroidBackClose';

type Props = {
  open: boolean;
  onClose: () => void;
  /** Open straight into the "paste text" form (from the composer's + menu). */
  initialPaste?: boolean;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function KnowledgeBaseDrawer({ open, onClose, initialPaste = false }: Props) {
  useAndroidBackClose(open, onClose, BACK_LAYER.knowledgeBase);
  const { docs, busy, error, clearError, uploadFiles, addPastedText, removeDoc, clearAll } =
    useKnowledgeBase();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(initialPaste);
  const pasteBodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) setPasteOpen(initialPaste);
  }, [open, initialPaste]);

  useEffect(() => {
    if (open && pasteOpen && initialPaste) pasteBodyRef.current?.focus();
  }, [open, pasteOpen, initialPaste]);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteBody, setPasteBody] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) {
      void uploadFiles(e.dataTransfer.files);
    }
  };

  const handlePasteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await addPastedText(pasteTitle, pasteBody);
    if (ok) {
      setPasteTitle('');
      setPasteBody('');
      setPasteOpen(false);
    }
  };

  return (
    <div
      className="kb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Knowledge Base"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="kb-drawer">
        <header className="kb-header">
          <div>
            <h2>Knowledge Base</h2>
            <p className="kb-subtitle">
              Upload your documents — both chat and Nora voice calls will answer from them with citations.
            </p>
          </div>
          <button type="button" className="kb-close" aria-label="Close Knowledge Base" onClick={onClose}>
            ✕
          </button>
        </header>

        <div
          className={`kb-dropzone${dragging ? ' kb-dropzone--drag' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_KB_EXTENSIONS}
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <p className="kb-dropzone-title">
            {busy ? 'Processing document…' : 'Drop PDF, DOCX, TXT, MD, or CSV here'}
          </p>
          <p className="kb-dropzone-hint">Processed privately in your browser — 100% free, no account needed.</p>
          <div className="kb-dropzone-actions">
            <button
              type="button"
              className="kb-primary-btn"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              Upload files
            </button>
            <button
              type="button"
              className="kb-secondary-btn"
              disabled={busy}
              onClick={() => {
                clearError();
                setPasteOpen((v) => !v);
              }}
            >
              {pasteOpen ? 'Cancel paste' : 'Paste text'}
            </button>
          </div>
        </div>

        {pasteOpen && (
          <form className="kb-paste-form" onSubmit={(e) => void handlePasteSubmit(e)}>
            <input
              type="text"
              className="kb-input"
              placeholder="Document title (e.g. Company FAQ, Pricing Guide)"
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              maxLength={100}
            />
            <textarea
              ref={pasteBodyRef}
              className="kb-textarea"
              placeholder="Paste policies, product specs, FAQs, or notes…"
              rows={5}
              value={pasteBody}
              onChange={(e) => setPasteBody(e.target.value)}
              required
            />
            <button type="submit" className="kb-primary-btn" disabled={busy || !pasteBody.trim()}>
              Add to Knowledge Base
            </button>
          </form>
        )}

        {error && (
          <div className="kb-error" role="alert">
            <span>{error}</span>
            <button type="button" className="kb-error-dismiss" onClick={clearError} aria-label="Dismiss error">
              ✕
            </button>
          </div>
        )}

        <div className="kb-list-section">
          <div className="kb-list-header">
            <span>
              Active documents ({docs.length})
            </span>
            {docs.length > 0 && (
              <button type="button" className="kb-clear-btn" onClick={() => void clearAll()}>
                Clear all
              </button>
            )}
          </div>

          {docs.length === 0 ? (
            <p className="kb-empty">
              No documents uploaded yet. Upload a brochure, FAQ, or policy doc to demo grounded answers in chat and voice calls.
            </p>
          ) : (
            <ul className="kb-list">
              {docs.map((doc) => (
                <li key={doc.id} className="kb-item">
                  <div className="kb-item-meta">
                    <span className="kb-item-title" title={doc.title}>
                      {doc.title}
                    </span>
                    <span className="kb-item-sub">
                      {doc.fileType.toUpperCase()} · {formatBytes(doc.sizeBytes)} · {doc.chunkCount} chunks
                    </span>
                  </div>
                  <button
                    type="button"
                    className="kb-remove-btn"
                    aria-label={`Remove ${doc.title}`}
                    onClick={() => void removeDoc(doc.id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
