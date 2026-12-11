// Nora's screen, which is also Cleverbot's start screen: her face, one big
// Call button and a quiet "Type instead" link to chat. During a call: mute and
// hang up only. No transcript, no typing. The avatar credit sits behind (i).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallEngine, CallHeaders } from './types';

type Props = {
  engineName: 'gemini' | 'nuance';
  headers: CallHeaders;
  /** Leaves for the chat. */
  onClose: () => void;
  /** Start the call as soon as her face is ready (the tap that opened this counts). */
  autoStart?: boolean;
};

type State = 'idle' | 'connecting' | 'live';

export function CallScreen({ engineName, headers, onClose, autoStart = false }: Props) {
  const faceRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CallEngine | null>(null);
  const headersRef = useRef(headers);
  headersRef.current = headers;
  const [state, setState] = useState<State>('idle');
  const [ready, setReady] = useState(false);
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState('');
  const [creditOpen, setCreditOpen] = useState(false);
  const autoStarted = useRef(false);
  const warnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const events = {
      status: (text: string) => !cancelled && setStatus(text),
      live: (limitSeconds: number | null) => {
        if (cancelled) return;
        setState('live');
        if (limitSeconds && limitSeconds > 30) {
          warnTimer.current = setTimeout(() => setStatus('30 seconds left in this demo call.'), (limitSeconds - 30) * 1000);
        }
      },
      ended: (text: string) => {
        if (cancelled) return;
        if (warnTimer.current) clearTimeout(warnTimer.current);
        setState('idle');
        setMuted(false);
        setStatus(text);
      },
    };
    void (async () => {
      const mod = engineName === 'nuance' ? await import('./nuanceEngine') : await import('./geminiEngine');
      if (cancelled || !faceRef.current) return;
      const Engine = 'NuanceEngine' in mod ? mod.NuanceEngine : mod.GeminiEngine;
      const engine = new Engine(events, () => headersRef.current());
      engineRef.current = engine;
      await engine.prepare(faceRef.current);
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
      if (warnTimer.current) clearTimeout(warnTimer.current);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [engineName]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && state === 'idle' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, state]);

  const toggleCall = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (state === 'idle') {
      setState('connecting');
      setMuted(false);
      engine.setMuted(false);
      await engine.start();
    } else {
      engine.hangUp();
    }
  }, [state]);

  useEffect(() => {
    if (ready && autoStart && !autoStarted.current) {
      autoStarted.current = true;
      void toggleCall();
    }
  }, [ready, autoStart, toggleCall]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMuted(next);
    engineRef.current?.setMuted(next);
  }, [muted]);

  return (
    <div className="call-screen" data-state={state} role="dialog" aria-modal="true" aria-label="Call with Nora">
      <div ref={faceRef} className="call-face" />

      <button
        type="button"
        className="call-info"
        aria-label="Credits"
        aria-expanded={creditOpen}
        onClick={() => setCreditOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      </button>
      {creditOpen && (
        <p className="call-credit" role="note">
          Avatar “Brunette” by Ready Player Me (CC BY-NC 4.0).{' '}
          <a href="https://github.com/met4citizen/TalkingHead" target="_blank" rel="noreferrer">TalkingHead</a> and{' '}
          <a href="https://github.com/met4citizen/HeadAudio" target="_blank" rel="noreferrer">HeadAudio</a> (MIT).
        </p>
      )}

      {status && <p className="call-status" role="status">{status}</p>}

      <nav className="call-controls" aria-label="Call">
        {state === 'idle' ? (
          <>
            <button
              type="button"
              className="call-start"
              disabled={!ready}
              onClick={() => void toggleCall()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="filled"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>
              <span>{ready ? 'Call Nora' : 'Loading…'}</span>
            </button>
            <button type="button" className="call-type" onClick={onClose}>
              Type instead
            </button>
          </>
        ) : (
          <div className="call-live-row">
            <button
              type="button"
              className="call-round call-mute"
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={muted}
              disabled={state !== 'live'}
              onClick={toggleMute}
            >
              {muted ? (
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 10V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 5 2.2" /><path d="M5 11a7 7 0 0 0 11.4 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M4 4l16 16" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
              )}
            </button>
            <button type="button" className="call-round call-main" aria-label="End call" onClick={() => void toggleCall()}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="filled"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.7-3.6-1.4v-2.5a12 12 0 0 0-6.2 0v2.5l-3.6 1.4z" /></svg>
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}
