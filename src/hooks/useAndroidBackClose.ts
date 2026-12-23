import { useEffect, useRef } from 'react';
import { registerBackCloser } from '../lib/androidBack';

export const BACK_LAYER = { callScreen: 0, callTypeBar: 1, history: 2, knowledgeBase: 3, infoMenu: 4 } as const;

/** While `active`, Android Back closes this overlay/screen instead of leaving the app. */
export function useAndroidBackClose(active: boolean, close: () => void, layer: number = 0): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    return registerBackCloser(() => closeRef.current(), layer);
  }, [active, layer]);
}
