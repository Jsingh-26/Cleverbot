// Android hardware/gesture Back support.
//
// MainActivity asks window.__cleverbotHandleBack() before leaving the app. Open
// overlays/screens register a closer with a layer; Back closes the topmost
// layer first: Knowledge Base drawer (3) > chat history / sidebar (2) >
// Nora's typed-message bar (1) > Nora's call screen (0). Within a layer the
// most recently opened goes first. When nothing is open it returns false and
// Android leaves the app.

type Entry = { layer: number; close: () => void };

const stack: Entry[] = [];

/** Registers an open overlay; call the returned function when it closes. */
export function registerBackCloser(close: () => void, layer = 0): () => void {
  const entry = { layer, close };
  stack.push(entry);
  return () => {
    const i = stack.lastIndexOf(entry);
    if (i !== -1) stack.splice(i, 1);
  };
}

export function handleAndroidBack(): boolean {
  if (stack.length === 0) return false;
  let top = 0;
  for (let i = 1; i < stack.length; i++) {
    if (stack[i].layer >= stack[top].layer) top = i;
  }
  const [entry] = stack.splice(top, 1);
  entry.close();
  return true;
}

declare global {
  interface Window {
    __cleverbotHandleBack?: () => boolean;
  }
}

if (typeof window !== 'undefined') {
  window.__cleverbotHandleBack = handleAndroidBack;
}
