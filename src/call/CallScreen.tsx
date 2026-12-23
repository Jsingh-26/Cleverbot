// Nora's screen, which is also Cleverbot's start screen: her face, one big
// Call button and a quiet "Type instead" link to chat. During a call: live
// activity indicator (Listening / Thinking / Speaking), live countdown timer
// for demo calls, optional live captions, push-to-talk mode, typed message
// fallback, and direct access to the Bring-Your-Own Knowledge Base drawer.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { CallActivity, CallEngine, CallHeaders, TranscriptChunk } from './types';
import { BACK_LAYER, useAndroidBackClose } from '../hooks/useAndroidBackClose';
import { Capacitor } from '@capacitor/core';
import { InfoMenu, type InfoMenuItem } from '../components/InfoMenu';
import { useUpdateCheck } from '../hooks/useUpdateCheck';

type Props = {
  engineName: 'gemini' | 'nuance';
  headers: CallHeaders;
  /** Leaves for the chat. */
  onClose: () => void;
  /** Opens the Knowledge Base drawer right over the call/start screen. */
  onOpenKnowledgeBase: () => void;
  kbDocCount: number;
  /** Demo time cap in seconds for public visitors (default 180). */
  guestSeconds?: number;
  /** True when caller holds the owner ACCESS_CODE (#code=...) for unlimited calls. */
  isOwnerUncapped?: boolean;
  /** Start the call as soon as her face is ready (the tap that opened this counts). */
  autoStart?: boolean;
};

type State = 'idle' | 'connecting' | 'live';

type CaptionEntry = {
  id: number;
  speaker: 'user' | 'nora';
  text: string;
  finished: boolean;
};

const MAX_CAPTIONS = 30;
const DEMO_ENDED_MESSAGE = 'Demo time ended — start a new call or continue in chat.';

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function CallScreen({
  engineName,
  headers,
  onClose,
  onOpenKnowledgeBase,
  kbDocCount,
  guestSeconds = 180,
  isOwnerUncapped = false,
  autoStart = false,
}: Props) {
  const faceRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CallEngine | null>(null);
  const headersRef = useRef(headers);
  headersRef.current = headers;
  const captionsEndRef = useRef<HTMLDivElement>(null);
  const nextCaptionId = useRef(1);
  const endedByTimerRef = useRef(false);

  const [state, setState] = useState<State>('idle');
  const [ready, setReady] = useState(false);
  const [muted, setMuted] = useState(false);
  const [pttEnabled, setPttEnabled] = useState(false);
  const [pttHolding, setPttHolding] = useState(false);
  const [activity, setActivity] = useState<CallActivity>('listening');
  const [captionsOpen, setCaptionsOpen] = useState(false);
  const [captions, setCaptions] = useState<CaptionEntry[]>([]);
  const [typeBarOpen, setTypeBarOpen] = useState(false);
  useAndroidBackClose(typeBarOpen, () => setTypeBarOpen(false), BACK_LAYER.callTypeBar);
  const [typedText, setTypedText] = useState('');
  const [faceUnavailable, setFaceUnavailable] = useState(false);
  const [status, setStatus] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const { updateStatus, checkForUpdates } = useUpdateCheck();
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const autoStarted = useRef(false);

  const appendCaption = useCallback((chunk: TranscriptChunk) => {
    setCaptions((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last && last.speaker === chunk.speaker && !last.finished) {
        const mergedText = chunk.text ? last.text + chunk.text : last.text;
        next[next.length - 1] = {
          ...last,
          text: mergedText,
          finished: Boolean(chunk.finished),
        };
        return next;
      }
      if (!chunk.text.trim()) return prev;
      next.push({
        id: nextCaptionId.current++,
        speaker: chunk.speaker,
        text: chunk.text,
        finished: Boolean(chunk.finished),
      });
      return next.length > MAX_CAPTIONS ? next.slice(-MAX_CAPTIONS) : next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const events = {
      status: (text: string) => !cancelled && setStatus(text),
      live: (serverLimitSeconds: number | null) => {
        if (cancelled) return;
        endedByTimerRef.current = false;
        setState('live');
        setCanRetry(false);
        setActivity('listening');
        // Enforce guest demo timer client-side even if CALL_LIMITS=off on server,
        // while keeping the owner's #code=<ACCESS_CODE> browser truly uncapped.
        const effectiveCap = isOwnerUncapped ? null : (serverLimitSeconds ?? guestSeconds);
        setSecondsLeft(effectiveCap && effectiveCap > 0 ? effectiveCap : null);
      },
      ended: (text: string) => {
        if (cancelled) return;
        setState('idle');
        setMuted(false);
        setPttHolding(false);
        setActivity('listening');
        setSecondsLeft(null);
        const finalText = endedByTimerRef.current ? DEMO_ENDED_MESSAGE : text;
        endedByTimerRef.current = false;
        setStatus(finalText);
        setCanRetry(Boolean(finalText));
      },
      activity: (next: CallActivity) => !cancelled && setActivity(next),
      transcript: (chunk: TranscriptChunk) => !cancelled && appendCaption(chunk),
      faceUnavailable: (unavailable: boolean) => !cancelled && setFaceUnavailable(unavailable),
      micUnavailable: () => {
        if (!cancelled) setTypeBarOpen(true);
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
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [engineName, appendCaption, guestSeconds, isOwnerUncapped]);

  // Live 1-second countdown timer for demo calls
  useEffect(() => {
    if (state !== 'live' || secondsLeft === null) return;
    if (secondsLeft <= 0) {
      endedByTimerRef.current = true;
      engineRef.current?.hangUp();
      return;
    }
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          endedByTimerRef.current = true;
          engineRef.current?.hangUp();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [state, secondsLeft !== null]);

  useEffect(() => {
    if (captionsOpen) {
      captionsEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [captions, captionsOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && state === 'idle' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, state]);

  // Spacebar support for Push-to-Talk when not focused inside a text input.
  useEffect(() => {
    if (state !== 'live' || !pttEnabled) return;
    const isTypingTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isTypingTarget(e.target)) return;
      e.preventDefault();
      setPttHolding(true);
      setMuted(false);
      engineRef.current?.setMuted(false);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTypingTarget(e.target)) return;
      e.preventDefault();
      setPttHolding(false);
      setMuted(true);
      engineRef.current?.setMuted(true);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [state, pttEnabled]);

  const toggleCall = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (state === 'idle') {
      endedByTimerRef.current = false;
      setState('connecting');
      setCanRetry(false);
      setCaptions([]);
      setSecondsLeft(null);
      const startMuted = pttEnabled;
      setMuted(startMuted);
      setPttHolding(false);
      engine.setMuted(startMuted);
      await engine.start();
    } else {
      engine.hangUp();
    }
  }, [state, pttEnabled]);

  useEffect(() => {
    if (ready && autoStart && !autoStarted.current) {
      autoStarted.current = true;
      void toggleCall();
    }
  }, [ready, autoStart, toggleCall]);

  const toggleMute = useCallback(() => {
    if (pttEnabled) return;
    const next = !muted;
    setMuted(next);
    engineRef.current?.setMuted(next);
  }, [muted, pttEnabled]);

  const togglePtt = useCallback(() => {
    setPttEnabled((prev) => {
      const next = !prev;
      setPttHolding(false);
      setMuted(next);
      engineRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const startPttHold = useCallback(() => {
    if (state !== 'live' || !pttEnabled) return;
    setPttHolding(true);
    setMuted(false);
    engineRef.current?.setMuted(false);
  }, [state, pttEnabled]);

  const endPttHold = useCallback(() => {
    if (!pttEnabled) return;
    setPttHolding(false);
    setMuted(true);
    engineRef.current?.setMuted(true);
  }, [pttEnabled]);

  const handleSendTyped = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const clean = typedText.trim();
      if (!clean || state !== 'live') return;
      engineRef.current?.sendText?.(clean);
      setTypedText('');
    },
    [typedText, state],
  );

  const canSendText = typeof engineRef.current?.sendText === 'function' || engineName === 'gemini';

  const activityLabel =
    state === 'connecting'
      ? 'Connecting…'
      : activity === 'speaking'
        ? 'Speaking'
        : activity === 'thinking'
          ? 'Thinking…'
          : pttEnabled && !pttHolding
            ? 'Hold to talk'
            : muted
              ? 'Muted'
              : 'Listening';

  const activityTone =
    state === 'connecting'
      ? 'connecting'
      : activity === 'speaking'
        ? 'speaking'
        : activity === 'thinking'
          ? 'thinking'
          : muted
            ? 'muted'
            : 'listening';

  const timerTone =
    secondsLeft === null
      ? 'unlimited'
      : secondsLeft <= 10
        ? 'urgent'
        : secondsLeft <= 30
          ? 'warn'
          : 'normal';

  const disclaimerNote = (
    <>
      <p>
        Nora is an AI demo assistant. Her answers can be inaccurate or incomplete, so please
        double-check anything important.
      </p>
      <p className="info-menu-credit">
        Avatar “Brunette” by Ready Player Me (CC BY-NC 4.0).{' '}
        <a href="https://github.com/met4citizen/TalkingHead" target="_blank" rel="noreferrer">TalkingHead</a> and{' '}
        <a href="https://github.com/met4citizen/HeadAudio" target="_blank" rel="noreferrer">HeadAudio</a> (MIT).
      </p>
    </>
  );

  const infoItems: InfoMenuItem[] = [
    {
      key: 'disclaimer',
      label: 'Disclaimer',
      keepOpen: true,
      pressed: disclaimerOpen,
      onSelect: () => setDisclaimerOpen((v) => !v),
    },
    {
      key: 'kb',
      label: 'Knowledge Base',
      detail: kbDocCount > 0 ? String(kbDocCount) : undefined,
      onSelect: onOpenKnowledgeBase,
    },
    ...(state === 'live'
      ? [
          {
            key: 'cc',
            label: 'Live captions',
            detail: captionsOpen ? 'On' : 'Off',
            pressed: captionsOpen,
            onSelect: () => setCaptionsOpen((v) => !v),
          },
          {
            key: 'ptt',
            label: 'Push-to-talk',
            detail: pttEnabled ? 'On' : 'Off',
            pressed: pttEnabled,
            onSelect: togglePtt,
          },
        ]
      : []),
    ...(Capacitor.isNativePlatform()
      ? [{ key: 'update', label: 'Check for Updates', detail: updateStatus ?? undefined, keepOpen: true, onSelect: () => void checkForUpdates() }]
      : []),
  ];

  return (
    <div
      className="call-screen"
      data-state={state}
      data-typebar={typeBarOpen ? 'open' : 'closed'}
      role="dialog"
      aria-modal="true"
      aria-label="Call with Nora"
    >
      <div ref={faceRef} className="call-face" aria-hidden={faceUnavailable} />

      {faceUnavailable && (
        <div className={`call-fallback-avatar call-fallback-avatar--${activityTone}`} aria-hidden="true">
          <div className="call-fallback-ring" />
          <div className="call-fallback-disc">N</div>
          <span className="call-fallback-name">Nora</span>
        </div>
      )}

      {state !== 'idle' && (
        <div className={`call-activity call-activity--${activityTone}`} role="status" aria-live="polite">
          <span className="call-activity-dot" aria-hidden="true" />
          <span>{activityLabel}</span>
        </div>
      )}

      <div className="call-top-actions">
        <InfoMenu variant="call" items={infoItems} note={disclaimerOpen ? disclaimerNote : undefined} />
      </div>

      {state === 'live' && captionsOpen && (
        <div className="call-captions" role="log" aria-live="polite" aria-label="Live captions">
          {captions.length === 0 ? (
            <p className="call-captions-empty">Live captions will appear here…</p>
          ) : (
            captions.map((c) => (
              <p key={c.id} className={`call-caption call-caption--${c.speaker}`}>
                <span className="call-caption-speaker">{c.speaker === 'nora' ? 'Nora' : 'You'}:</span>{' '}
                <span>{c.text}</span>
              </p>
            ))
          )}
          <div ref={captionsEndRef} />
        </div>
      )}

      {status && (
        <div className="call-status-wrap" role="status">
          <p className="call-status">{status}</p>
          {state === 'idle' && canRetry && ready && (
            <button type="button" className="call-retry-btn" onClick={() => void toggleCall()}>
              Retry call
            </button>
          )}
        </div>
      )}

      <nav className="call-controls" aria-label="Call">
        {state === 'live' && (
          <div
            className={`call-timer call-timer--${timerTone}`}
            role="timer"
            aria-live="off"
            aria-label={secondsLeft === null ? 'Unlimited call time' : `${formatCountdown(secondsLeft)} remaining`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
            <span>
              {secondsLeft === null ? 'Unlimited' : `${formatCountdown(secondsLeft)} left`}
            </span>
          </div>
        )}

        {state === 'live' && typeBarOpen && canSendText && (
          <form className="call-type-bar" onSubmit={handleSendTyped}>
            <input
              type="text"
              className="call-type-input"
              value={typedText}
              onChange={(e) => setTypedText(e.target.value)}
              placeholder="Type to Nora…"
              aria-label="Type a message to Nora"
              maxLength={1000}
            />
            <button type="submit" className="call-type-send" disabled={!typedText.trim()}>
              Send
            </button>
          </form>
        )}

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
            {pttEnabled ? (
              <button
                type="button"
                className={`call-ptt-hold${pttHolding ? ' call-ptt-hold--active' : ''}`}
                disabled={state !== 'live'}
                aria-label="Hold to talk"
                aria-pressed={pttHolding}
                onPointerDown={startPttHold}
                onPointerUp={endPttHold}
                onPointerLeave={endPttHold}
                onPointerCancel={endPttHold}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
                <span>{pttHolding ? 'Release to send' : 'Hold to talk'}</span>
              </button>
            ) : (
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
            )}

            {canSendText && (
              <button
                type="button"
                className="call-round call-keyboard"
                aria-label={typeBarOpen ? 'Hide text input' : 'Type to Nora'}
                aria-pressed={typeBarOpen}
                disabled={state !== 'live'}
                onClick={() => setTypeBarOpen((v) => !v)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15h6" />
                </svg>
              </button>
            )}

            <button type="button" className="call-round call-main" aria-label="End call" onClick={() => void toggleCall()}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="filled"><path d="M3 14.5c5-4.6 13-4.6 18 0l-2.3 2.7-3.6-1.4v-2.5a12 12 0 0 0-6.2 0v2.5l-3.6 1.4z" /></svg>
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}
