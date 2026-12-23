import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BACK_LAYER, useAndroidBackClose } from '../hooks/useAndroidBackClose';

export type InfoMenuItem = {
  key: string;
  label: ReactNode;
  onSelect: () => void;
  /** Keep the menu open after choosing (e.g. while showing an update status). */
  keepOpen?: boolean;
  pressed?: boolean;
  detail?: ReactNode;
};

type Props = {
  items: InfoMenuItem[];
  /** Extra note shown under the items (e.g. the call disclaimer). */
  note?: ReactNode;
  variant?: 'chat' | 'call';
};

/** The single top-right "i" button and its compact popover menu. */
export function InfoMenu({ items, note, variant = 'chat' }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useAndroidBackClose(open, () => setOpen(false), BACK_LAYER.infoMenu);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`info-menu info-menu--${variant}`} ref={rootRef}>
      <button
        type="button"
        className="info-menu-btn"
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More options"
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      </button>
      {open && (
        <div className="info-menu-pop" role="menu" aria-label="More options">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="info-menu-item"
              aria-pressed={item.pressed}
              onClick={() => {
                item.onSelect();
                if (!item.keepOpen) setOpen(false);
              }}
            >
              <span>{item.label}</span>
              {item.detail != null && <span className="info-menu-detail">{item.detail}</span>}
            </button>
          ))}
          {note && <div className="info-menu-note">{note}</div>}
        </div>
      )}
    </div>
  );
}
