import { useCallback, useEffect, useState } from 'react';
import {
  addKnowledgeEntry,
  clearKnowledgeBase,
  getKnowledgeState,
  hydrateKnowledgeBase,
  ingestKnowledgeFile,
  ingestPastedText,
  removeKnowledgeDoc,
  subscribeKnowledgeBase,
  type KnowledgeState,
} from '../lib/knowledgeBase';

export function useKnowledgeBase() {
  const [state, setState] = useState<KnowledgeState>(() => getKnowledgeState());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeKnowledgeBase(() => setState(getKnowledgeState()));
    void hydrateKnowledgeBase();
    return unsub;
  }, []);

  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setBusy(true);
    setError(null);
    const errors: string[] = [];
    for (const file of list) {
      try {
        const entry = await ingestKnowledgeFile(file);
        await addKnowledgeEntry(entry);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : `Could not read "${file.name}".`);
      }
    }
    if (errors.length) setError(errors.join(' '));
    setBusy(false);
  }, []);

  const addPastedText = useCallback(async (title: string, text: string) => {
    setBusy(true);
    setError(null);
    try {
      const entry = ingestPastedText(title, text);
      await addKnowledgeEntry(entry);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add pasted text.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const removeDoc = useCallback(async (docId: string) => {
    setError(null);
    await removeKnowledgeDoc(docId);
  }, []);

  const clearAll = useCallback(async () => {
    setError(null);
    await clearKnowledgeBase();
  }, []);

  return {
    docs: state.docs,
    chunks: state.chunks,
    busy,
    error,
    clearError: () => setError(null),
    uploadFiles,
    addPastedText,
    removeDoc,
    clearAll,
  };
}
