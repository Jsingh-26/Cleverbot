import type { LocalMessage } from '../components/MessageBubble';

export type GuestThread = {
  id: string;
  title: string;
  updatedAt: number;
  messages: LocalMessage[];
};

const STORAGE_KEY = 'cleverbot.guestThreads.v1';
const MAX_THREADS = 20;
const MAX_MESSAGES_PER_THREAD = 60;

export function loadGuestThreads(): GuestThread[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t.id === 'string' && Array.isArray(t.messages))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, MAX_THREADS);
  } catch {
    return [];
  }
}

export function saveGuestThreads(threads: GuestThread[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed = threads
      .filter((t) => t.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_THREADS)
      .map((t) => ({
        ...t,
        messages: t.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-MAX_MESSAGES_PER_THREAD)
          .map((m) => ({ ...m, streaming: false })),
      }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function deriveThreadTitle(messages: LocalMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim());
  if (!firstUser) return 'New chat';
  const flat = firstUser.content.replace(/\s+/g, ' ').trim();
  return flat.length > 48 ? `${flat.slice(0, 48)}…` : flat;
}

export function upsertGuestThread(
  threads: GuestThread[],
  threadId: string,
  messages: LocalMessage[],
): GuestThread[] {
  const clean = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  if (!clean.length) return threads;
  const next: GuestThread = {
    id: threadId,
    title: deriveThreadTitle(clean),
    updatedAt: Date.now(),
    messages: clean,
  };
  const merged = [next, ...threads.filter((t) => t.id !== threadId)].slice(0, MAX_THREADS);
  saveGuestThreads(merged);
  return merged;
}

export function deleteGuestThread(threads: GuestThread[], threadId: string): GuestThread[] {
  const next = threads.filter((t) => t.id !== threadId);
  saveGuestThreads(next);
  return next;
}
