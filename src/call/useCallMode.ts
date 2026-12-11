// Decides whether Cleverbot offers a call with Nora, and builds the caller's
// identity headers. Calls are hidden on the Android app (its WebView has no
// microphone permission yet) and when the server has no voice engine.
import { useCallback, useEffect, useState } from 'react';
import { useAuthToken } from '@convex-dev/auth/react';
import { Capacitor } from '@capacitor/core';
import type { CallHeaders } from './types';

const CODE_KEY = 'cleverbot.callCode';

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
  const [ownerCode] = useState(readOwnerCode);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    let cancelled = false;
    fetch('/api/call/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (!cancelled && (cfg?.engine === 'gemini' || cfg?.engine === 'nuance')) setEngine(cfg.engine);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const headers: CallHeaders = useCallback(() => {
    const h: Record<string, string> = {};
    if (ownerCode) h['x-access-code'] = ownerCode;
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [ownerCode, token]);

  return { engine, headers };
}
