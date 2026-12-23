import { useCallback, useEffect, useState } from 'react';
import { useConvexAuth } from 'convex/react';
import type { Id } from '../convex/_generated/dataModel';
import { Sidebar } from './components/Sidebar';
import { ChatPane } from './components/ChatPane';
import { KnowledgeBaseDrawer } from './components/KnowledgeBaseDrawer';
import { useKnowledgeBase } from './hooks/useKnowledgeBase';
import { refreshSessionModels } from './lib/api';
import { CallScreen } from './call/CallScreen';
import { useCallMode } from './call/useCallMode';
import { BACK_LAYER, useAndroidBackClose } from './hooks/useAndroidBackClose';

export default function App() {
  const { isAuthenticated } = useConvexAuth();
  const { docs: kbDocs } = useKnowledgeBase();
  const [activeThreadId, setActiveThreadId] = useState<Id<'threads'> | null>(null);
  const [guestEpoch, setGuestEpoch] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [kbOpen, setKbOpen] = useState(false);
  const [kbPaste, setKbPaste] = useState(false);
  const [modelEpoch, setModelEpoch] = useState(0);
  // Nora's screen opens first when calls are available; chat sits behind it.
  const [call_, setCall] = useState<{ open: boolean; autoStart: boolean }>({ open: true, autoStart: false });
  const call = useCallMode();

  // Fresh live ranking on initial load and every new chat.
  useEffect(() => {
    void (async () => {
      await refreshSessionModels();
    })();
  }, [modelEpoch, guestEpoch]);

  useEffect(() => {
    if (!isAuthenticated) setSidebarOpen(false);
  }, [isAuthenticated]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sidebarOpen]);

  // Android Back closes the open call screen (ending any live call cleanly)
  // instead of closing the app. Overlays opened above it register later and go first.
  const callScreenVisible = call_.open && (!call.checked || Boolean(call.engine));
  useAndroidBackClose(callScreenVisible, () => setCall({ open: false, autoStart: false }), BACK_LAYER.callScreen);
  useAndroidBackClose(sidebarOpen, () => setSidebarOpen(false), BACK_LAYER.history);

  const handleNewChat = useCallback(() => {
    setActiveThreadId(null);
    setModelEpoch((n) => n + 1);
    if (!isAuthenticated) {
      setGuestEpoch((n) => n + 1);
    }
    setSidebarOpen(false);
  }, [isAuthenticated]);

  const handleSelectThread = useCallback((id: Id<'threads'> | null) => {
    setActiveThreadId(id);
    setSidebarOpen(false);
  }, []);

  const openKb = useCallback(() => {
    setKbPaste(false);
    setKbOpen(true);
  }, []);
  const openKbPaste = useCallback(() => {
    setKbPaste(true);
    setKbOpen(true);
  }, []);
  const closeKb = useCallback(() => {
    setKbOpen(false);
    setKbPaste(false);
  }, []);

  return (
    <div
      className={`app-shell${isAuthenticated ? ' app-shell--authed' : ' app-shell--guest'}${
        sidebarOpen ? ' sidebar-open' : ''
      }`}
    >
      {isAuthenticated && (
        <>
          <button
            type="button"
            className="sidebar-toggle"
            aria-label="Toggle chat history"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            ☰
          </button>
          <div
            className="sidebar-backdrop"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <Sidebar
            activeThreadId={activeThreadId}
            onSelectThread={handleSelectThread}
            onNewChat={handleNewChat}
          />
        </>
      )}
      <ChatPane
        key={isAuthenticated ? String(activeThreadId) : `guest-${guestEpoch}`}
        activeThreadId={activeThreadId}
        onThreadCreated={(id) => setActiveThreadId(id)}
        onNewChat={handleNewChat}
        onCall={!call.checked || call.engine ? () => setCall({ open: true, autoStart: true }) : undefined}
        callReady={Boolean(call.engine)}
        onOpenKnowledgeBase={openKb}
        onPasteToKnowledgeBase={openKbPaste}
        autoFocusInput={!call_.open && !kbOpen}
      />
      {call_.open && !call.checked && <div className="call-screen" aria-hidden="true" />}
      {call_.open && call.engine && (
        <CallScreen
          engineName={call.engine}
          headers={call.headers}
          guestSeconds={call.guestSeconds}
          isOwnerUncapped={call.isOwnerUncapped}
          autoStart={call_.autoStart}
          kbDocCount={kbDocs.length}
          onOpenKnowledgeBase={openKb}
          onClose={() => setCall({ open: false, autoStart: false })}
        />
      )}
      <KnowledgeBaseDrawer open={kbOpen} onClose={closeKb} initialPaste={kbPaste} />
    </div>
  );
}
