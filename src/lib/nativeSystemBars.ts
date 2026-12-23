import { Capacitor, registerPlugin } from '@capacitor/core';

// Inside the Android app, keeps the status and navigation bars the same colour
// as Cleverbot's theme (dark #0b0f17 / light #ffffff). No-op on the web.
const SystemBars = registerPlugin<{ setTheme(options: { theme: 'light' | 'dark' }): Promise<void> }>(
  'CleverbotSystemBars',
);

export function syncNativeSystemBars(theme: 'light' | 'dark'): void {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
  SystemBars.setTheme({ theme }).catch(() => {
    /* older installed APKs don't have this plugin yet */
  });
}
