// Decides whether Cleverbot offers a call with Nora, builds caller identity
// headers, and reads the guest demo call time limit.
import { useCallback, useEffect, useState } from 'react';
import { useAuthToken } from '@convex-dev/auth/react';
import type { CallHeaders } from './types';

const CODE_KEY = 'cleverbot.callCode';
const DEFAULT_GUEST_SECONDS = 180;

// The owner opens the site once with #code=<ACCESS_CODE> to make their calls
// uncapped on this browser. The hash never reaches the server or its logs.
function readOwnerCode(): string {
  try {
    const m = location.hash.match(/(?:^#|&)code=([^&]{4,200})/);
    if (m) {
      localStorage.setItem(CODE_KEY, decodeURIComponent(m[1]));
      history.replaceState(null, '', location.pathname + location.search);
    }
    return localStorage.getItem(CODE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function useCallMode() {
  const token = useAuthToken();
  const [engine, setEngine] = useState<'gemini' | 'nuance' | null>(null);
  const [guestSeconds, setGuestSeconds] = useState<number>(DEFAULT_GUEST_SECONDS);
  const [isOwnerUncapped, setIsOwnerUncapped] = useState(false);
  const [checked, setChecked] = useState(false);
  const [ownerCode] = useState(readOwnerCode);

  const headers: CallHeaders = useCallback(() => {
    const h: Record<string, string> = {};
    if (ownerCode) h['x-access-code'] = ownerCode;
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [ownerCode, token]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/call/config', { headers: headers() })
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (cancelled || !cfg) return;
        if (cfg.engine === 'gemini' || cfg.engine === 'nuance') setEngine(cfg.engine);
        if (typeof cfg.guestSeconds === 'number' && cfg.guestSeconds > 0) {
          setGuestSeconds(cfg.guestSeconds);
        }
        setIsOwnerUncapped(Boolean(cfg.uncapped));
      })
      .catch(() => {})
      .finally(() => !cancelled && setChecked(true));
    return () => { cancelled = true; };
  }, [headers]);

  return { engine, checked, headers, guestSeconds, isOwnerUncapped };
}
