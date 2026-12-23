// Shared pieces for Nora's call mode (ported from Jsingh-26/nora-news).

export type CallActivity = 'listening' | 'thinking' | 'speaking';

export type TranscriptChunk = {
  speaker: 'user' | 'nora';
  text: string;
  finished?: boolean;
};

export type CallEvents = {
  /** Short note for the call screen; empty string clears it. */
  status: (text: string) => void;
  /** The socket is up and Nora is talking. `limitSeconds` is set for demo calls. */
  live: (limitSeconds: number | null) => void;
  /** The call is over; `text` says why when it wasn't a plain hang-up. */
  ended: (text: string) => void;
  /** Live voice activity state for the call screen pill. */
  activity?: (state: CallActivity) => void;
  /** Live input/output caption chunk from Gemini Live or typed fallback. */
  transcript?: (chunk: TranscriptChunk) => void;
  /** True when WebGL context is lost or unavailable so UI can render a 2D fallback. */
  faceUnavailable?: (unavailable: boolean) => void;
  /** Fires when the microphone couldn't start so UI can reveal the typed fallback. */
  micUnavailable?: (reason: string) => void;
};

export interface CallEngine {
  /** Loads the face into `el`. Safe to call again. */
  prepare(el: HTMLElement): Promise<void>;
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  /** Sends a typed text message to Nora during an active call. */
  sendText?(text: string): void;
  hangUp(): void;
  dispose(): void;
}

/** Headers that identify the caller: the owner's code and/or the Convex sign-in token. */
export type CallHeaders = () => Record<string, string>;

export type SearchResult =
  | { error: { message: string } }
  | { as_of?: string; via?: string; summary?: string; results?: unknown[] };

const SEARCH_BUDGET_MS = 12000;

/** Runs Nora's search_news tool through /api/call/search. The result has no links. */
export async function runSearch(query: string, ticket: string): Promise<SearchResult> {
  try {
    const r = await fetch('/api/call/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, ticket }),
      signal: AbortSignal.timeout(SEARCH_BUDGET_MS),
    });
    const out = await r.json();
    if (out?.error) return { error: { message: String(out.error.message ?? out.error) } };
    return { as_of: out.as_of, via: out.via, summary: out.summary, results: out.results };
  } catch {
    return { error: { message: "The lookup didn't come through." } };
  }
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** The person's date and time, so Nora knows what "today" means. */
export function nowLine(): string {
  const now = new Date();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `For the person it is ${dayFmt.format(now)}, ${timeFmt.format(now)} (${zone}).`;
}

// Opening line. The caller hasn't spoken yet, so Nora must not react as if they
// had (e.g. "it's so good to hear your voice").
export const GREETING =
  "The call has just started and the person has not said anything yet. Greet them by saying exactly: \"Hi, I'm Nora. Ask me anything, or upload a document and we can walk through it together.\" Say only that, in a warm, natural voice. Don't thank them, don't react as if they already spoke, and never say it's good to hear their voice.";

/** Turns a failed token request into a sentence for the call screen. */
export async function tokenError(r: Response): Promise<Error> {
  const data = await r.json().catch(() => ({}) as { error?: string });
  return new Error((data as { error?: string }).error || "Couldn't start the call.");
}
