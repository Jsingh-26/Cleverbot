// Nuance Live engine: a lifelike video Nora. Runs when the server has
// NUANCE_API_KEY and ENGINE=nuance. Ported from Jsingh-26/nora-news.
// Untested end to end: Nuance doesn't serve India yet, so no key exists.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { GREETING, nowLine, runSearch, tokenError, type CallEngine, type CallEvents, type CallHeaders } from './types';

const MAX_SESSION_SECONDS = 600; // uncapped calls: 10 minutes keeps the daily credits in reach

export class NuanceEngine implements CallEngine {
  private sdk: any = null;
  private conversation: any = null;
  private video: HTMLVideoElement | null = null;
  private audio: HTMLAudioElement | null = null;
  private ticket = '';
  private limitSeconds: number | null = null;
  private muted = false;
  private limitTimer: ReturnType<typeof setTimeout> | null = null;
  private endNote = '';

  constructor(private events: CallEvents, private headers: CallHeaders) {}

  async prepare(el: HTMLElement): Promise<void> {
    if (this.video) return;
    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.className = 'call-video';
    this.audio = document.createElement('audio');
    this.audio.autoplay = true;
    el.append(this.video, this.audio);
  }

  private async build() {
    this.sdk = await import('@nuancelabs/js-sdk');
    const conversation = this.sdk.createNuanceConversation({
      token: async () => {
        const r = await fetch('/api/call/nuance-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...this.headers() },
          body: JSON.stringify({ visitor: visitorId() }),
        });
        if (!r.ok) throw await tokenError(r);
        const data = await r.json();
        this.ticket = data.ticket;
        this.limitSeconds = data.limitSeconds ?? null;
        return data.token;
      },
      maxSessionSeconds: MAX_SESSION_SECONDS,
      mediaDevices: { cameraEnabled: false },
    });
    this.conversation = conversation;

    conversation.onChange((event: any) => {
      switch (event.type) {
        case 'state-changed':
          if (event.state === 'queued') this.events.status('Waiting for a free slot…');
          if (event.state === 'failed') this.events.ended('The call failed.');
          break;
        case 'avatar-preparing':
          this.events.status('Nora is getting ready…');
          break;
        case 'tracks-changed':
          conversation.avatar.videoTrack?.attach(this.video);
          conversation.avatar.audioTrack?.attach(this.audio);
          break;
        case 'avatar-presented':
          this.events.status('');
          this.events.live(this.limitSeconds);
          if (this.muted) void conversation.user.muteAudio();
          void conversation.sendInterfaceEvent({ type: 'response.create', response: { instructions: `${nowLine()} ${GREETING}` } });
          this.endNote = '';
          if (this.limitSeconds) this.limitTimer = setTimeout(() => this.hangUp('That was the end of the demo call.'), this.limitSeconds * 1000);
          break;
        case 'network-changed':
          if (event.quality === 'poor' || event.quality === 'lost') this.events.status(`Connection ${event.quality}…`);
          break;
        case 'session-ended':
          this.clearLimit();
          this.events.ended(this.endNote);
          break;
      }
    });

    conversation.onInterfaceEvent((event: any) => {
      if (event.type === 'error') console.warn('Nuance event error:', event.error);
    });

    conversation.onToolCall(async (call: any) => {
      const query = typeof call.arguments?.query === 'string' ? call.arguments.query.trim() : '';
      const result =
        call.name === 'search_news' && query
          ? await runSearch(query, this.ticket)
          : { error: { message: call.name === 'search_news' ? 'search_news needs a query' : `Unknown tool ${call.name}` } };
      await conversation.sendToolResult(call.callId, result).catch((e: unknown) => console.warn('tool result not sent:', e));
    });
  }

  async start(): Promise<void> {
    try {
      if (!this.conversation) await this.build();
      await this.conversation.connect();
    } catch (err: any) {
      const sdk = this.sdk;
      let msg = err?.message || "Couldn't start the call.";
      if (sdk && err instanceof sdk.MediaAccessError) msg = 'Nora needs your microphone. Allow it in the browser and try again.';
      else if (sdk && err instanceof sdk.ActiveSessionError) msg = 'A call is already running in another tab.';
      else if (sdk && err instanceof sdk.ApiError) {
        if (err.code === 'credits_spent') msg = "Nora's free credits are used up for today.";
        else if (err.code === 'capacity_unavailable' || err.code === 'busy') msg = 'Nora is busy right now. Try again in a minute.';
        else if (err.code === 'concurrency_limit') msg = 'Another call is still running.';
      }
      this.events.ended(msg);
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    const user = this.conversation?.user;
    if (user) void (muted ? user.muteAudio() : user.unmuteAudio()).catch(() => {});
  }

  private clearLimit() {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
  }

  hangUp(text = '') {
    this.clearLimit();
    this.endNote = text;
    void this.conversation?.disconnect();
    this.events.ended(text);
  }

  dispose() {
    this.clearLimit();
    void this.conversation?.disconnect();
    this.video?.remove();
    this.audio?.remove();
    this.video = this.audio = null;
    this.conversation = null;
  }
}

function visitorId(): string {
  try {
    let v = localStorage.getItem('cleverbot.visitor');
    if (!v) {
      v = crypto.randomUUID().replace(/-/g, '');
      localStorage.setItem('cleverbot.visitor', v);
    }
    return v;
  } catch {
    return 'anonymous-visitor';
  }
}
