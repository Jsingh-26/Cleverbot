import { useCallback, useEffect, useRef, useState } from 'react';
import { registerPlugin } from '@capacitor/core';

// "Check for updates" in the Android app: the native CleverbotUpdates plugin
// reads the latest GitHub release and opens the installer when it's newer.
type CleverbotUpdatesPlugin = {
  checkForUpdates: () => Promise<{ updateAvailable: boolean; state?: 'up-to-date' | 'allow-installs' | 'installing' }>;
};
const CleverbotUpdates = registerPlugin<CleverbotUpdatesPlugin>('CleverbotUpdates');

/** Returns a short status line while/after checking, or null when idle. */
export function useUpdateCheck() {
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const checkForUpdates = useCallback(async () => {
    setUpdateStatus('Checking…');
    try {
      const { updateAvailable, state } = await CleverbotUpdates.checkForUpdates();
      setUpdateStatus(
        state === 'allow-installs'
          ? 'Allow installs from Cleverbot, then check again'
          : updateAvailable
            ? 'Installing update…'
            : 'Up to date',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/tester/i.test(message)) {
        window.open('https://github.com/Jsingh-26/Cleverbot/releases/latest', '_blank');
        setUpdateStatus('Get the new app from GitHub');
      } else {
        setUpdateStatus(message || 'Update check failed');
      }
    } finally {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setUpdateStatus(null), 3500);
    }
  }, []);

  return { updateStatus, checkForUpdates };
}
