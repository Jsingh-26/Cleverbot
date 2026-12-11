// Shared pieces for Nora's call mode (ported from Jsingh-26/nora-news).

export type CallEvents = {
  /** Short note for the call screen; empty string clears it. */
  status: (text: string) => void;
  /** The socket is up and Nora is talking. `limitSeconds` is set for demo calls. */
  live: (limitSeconds: number | null) => void;
  /** The call is over; `text` says why when it wasn't a plain hang-up. */
  ended: (text: string) => void;
};

export interface CallEngine {
  /** Loads the face into `el`. Safe to call again. */
  prepare(el: HTMLElement): Promise<void>;
  start(): Promise<void>;
  setMuted(muted: boolean): void;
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

export const GREETING =
  "Say hello as Nora in one short, warm sentence and ask what they'd like to talk about today. Don't mention news or searching.";

/** Turns a failed token request into a sentence for the call screen. */
export async function tokenError(r: Response): Promise<Error> {
  const data = await r.json().catch(() => ({}) as { error?: string });
  return new Error((data as { error?: string }).error || "Couldn't start the call.");
}
