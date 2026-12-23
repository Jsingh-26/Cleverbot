import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.jsingh26.cleverbot',
  appName: 'Cleverbot',
  webDir: 'dist',
  server: {
    url: 'https://jaspreet-cleverbot.vercel.app',
    cleartext: false,
    androidScheme: 'https',
  },
  // Dark background while the live site loads, instead of a white flash.
  backgroundColor: '#0b0f17',
  android: {
    allowMixedContent: false,
    // Full Android keyboard (suggestions, autocorrect, emoji, swipe typing).
    captureInput: false,
  },
};

export default config;
