// Gemini Live engine: Nora's ears, voice and brain come from Gemini Live (free
// tier); her face is a 3D avatar drawn in the browser by TalkingHead and
// lip-synced from her voice by HeadAudio. Ported from Jsingh-26/nora-news.
//
// Hard-won details kept from there:
// - head.streamStart() creates a new 24 kHz AudioContext, so HeadAudio must be
//   built after it, on that context, or no visemes come out.
// - The mic starts after the socket is up, so a permission prompt can't stall setup.
// - Mute disables the track (silence is still sent), so Gemini's 120 s
//   inactivity close doesn't end a muted call.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { GREETING, nowLine, runSearch, tokenError, type CallEngine, type CallEvents, type CallHeaders } from './types';

const WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const AVATAR = { url: '/avatars/brunette.glb', body: 'F', avatarMood: 'happy', lipsyncLang: 'en' };
const HEADAUDIO = '/vendor/headaudio/headaudio.min.mjs';
const CONNECT_TIMEOUT_MS = 10_000;

const TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'envMap',
] as const;

function disposeMaterial(mat: any) {
  if (!mat) return;
  for (const key of TEXTURE_KEYS) {
    if (mat[key] && typeof mat[key].dispose === 'function') {
      try { mat[key].dispose(); } catch { /* ignore */ }
    }
  }
  if (typeof mat.dispose === 'function') {
    try { mat.dispose(); } catch { /* ignore */ }
  }
}

function disposeThreeResources(head: any) {
  if (!head) return;
  try {
    head.scene?.traverse?.((obj: any) => {
      if (obj?.geometry && typeof obj.geometry.dispose === 'function') {
        try { obj.geometry.dispose(); } catch { /* ignore */ }
      }
      if (Array.isArray(obj?.material)) {
        for (const mat of obj.material) disposeMaterial(mat);
      } else if (obj?.material) {
        disposeMaterial(obj.material);
      }
    });
  } catch { /* ignore */ }

  try {
    const renderer = head.renderer;
    if (renderer) {
      renderer.dispose?.();
      const canvas: HTMLCanvasElement | undefined = renderer.domElement;
      if (canvas?.parentElement) canvas.parentElement.removeChild(canvas);
    }
  } catch { /* ignore */ }

  try {
    if (head.audioCtx && head.audioCtx.state !== 'closed') {
      void head.audioCtx.close().catch(() => {});
    }
  } catch { /* ignore */ }
}

// Face close-up, like a video call: head and neck fill the screen, so her
// arms are never in shot and nothing moves in and out at the edges. Tuned at
// 412x915 (head top ~12% down, chin ~59%). Wide screens get head and shoulders.
function framing(): { cameraDistance: number; cameraY: number } {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  return aspect < 0.8 ? { cameraDistance: 0.6, cameraY: 0.6 } : { cameraDistance: 0.9, cameraY: 0.7 };
}

// She stands relaxed with her arms at her sides: the library's idle poses
// (hand on hip, wide stance, body turn) are replaced with its straight pose,
// and her idle body turn is kept small.
type Anim = { name: string; idle?: { vs: Record<string, unknown> }; [k: string]: unknown };
function calmPoses(head: { animMoods?: Record<string, { anims: Anim[] }> }) {
  for (const mood of Object.values(head.animMoods ?? {})) {
    mood.anims = mood.anims.map((a) =>
      a.name === 'pose' ? { name: 'pose', alt: [{ delay: [5000, 30000], vs: { pose: ['straight'] } }] } : a,
    );
    for (const a of mood.anims) if (a.name === 'head' && a.idle) a.idle.vs.bodyRotateY = [[-0.12, 0.12]];
  }
}

// Says what stopped the mic, in words a caller can act on.
function micProblem(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  const inApp = !!(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return inApp
      ? "Nora can't hear you: turn on Microphone in Settings > Apps > Cleverbot > Permissions, or type below."
      : "Microphone blocked — allow access beside the address bar, or type to Nora below.";
  }
  if (name === 'NotFoundError') return "No microphone found — you can still type to Nora below.";
  if (name === 'NotReadableError') return "Another app is using the microphone — you can type to Nora below.";
  return `Microphone unavailable (${name || 'unknown error'}) — you can type to Nora below.`;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

function closeReason(ev: CloseEvent): string {
  const r = String(ev.reason || '');
  if (/quota/i.test(r)) return "Nora's free allowance is used up for now. Try again later.";
  if (/inactivity/i.test(r)) return 'The call ended after two minutes of silence.';
  if (/expire/i.test(r)) return 'That was the end of the demo call.';
  return 'The call ended.';
}

export class GeminiEngine implements CallEngine {
  private head: any = null;
  private lips: any = null;
  private canvas: HTMLCanvasElement | null = null;
  private ws: WebSocket | null = null;
  private handle: string | null = null;
  private ticket = '';
  private mic: { ctx: AudioContext; stream: MediaStream } | null = null;
  private live = false;
  private ending = false;
  private reconnecting = false;
  private ready = false;
  private muted = false;
  private liveNote = '';
  private limitTimer: ReturnType<typeof setTimeout> | null = null;
  private onVisibility = () => (document.hidden ? this.head?.stop() : this.head?.start());
  private onResize = () => this.head?.setView('head', framing());
  private onContextLost = (e: Event) => {
    e.preventDefault();
    try { this.head?.stop(); } catch { /* ignore */ }
    this.events.faceUnavailable?.(true);
    if (this.live) this.events.status('3D view paused — voice call is still active.');
  };
  private onContextRestored = () => {
    try { this.head?.start(); } catch { /* ignore */ }
    this.events.faceUnavailable?.(false);
    this.events.status(this.liveNote);
  };

  constructor(private events: CallEvents, private headers: CallHeaders) {}

  async prepare(el: HTMLElement): Promise<void> {
    if (this.head) return;
    this.events.status('Loading Nora…');
    try {
      const { TalkingHead } = await import('@met4citizen/talkinghead');
      this.head = new TalkingHead(el, {
        ttsEndpoint: 'N/A',
        lipsyncModules: [],
        lipsyncLang: 'en',
        cameraView: 'head',
        ...framing(),
        // Keep her upright and facing you: the library's idle poses lean and
        // turn her body; 0.15 keeps 15% of that sway. More eye contact, smaller
        // head turns, so she looks at you most of the time but still moves.
        modelMovementFactor: 0.15,
        avatarIdleEyeContact: 0.7,
        avatarIdleHeadMove: 0.3,
        avatarSpeakingEyeContact: 0.85,
        avatarSpeakingHeadMove: 0.4,
        cameraRotateEnable: false,
        cameraZoomEnable: false,
        cameraPanEnable: false,
        lightAmbientIntensity: 2,
      });
      calmPoses(this.head);
      await this.head.showAvatar(AVATAR);
      this.head.poseName = 'straight';
      this.head.setPoseFromTemplate(this.head.poseTemplates.straight, 0);
      this.head.setView('head', framing());

      const canvas: HTMLCanvasElement | null = this.head?.renderer?.domElement ?? el.querySelector('canvas');
      if (canvas) {
        this.canvas = canvas;
        canvas.addEventListener('webglcontextlost', this.onContextLost, false);
        canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);
      }

      document.addEventListener('visibilitychange', this.onVisibility);
      window.addEventListener('resize', this.onResize);
      this.events.faceUnavailable?.(false);
      this.events.status('');
    } catch (e) {
      console.error(e);
      this.events.faceUnavailable?.(true);
      this.events.status("3D view unavailable on this device — voice call still works.");
    }
  }

  private async startVoice() {
    const head = this.head;
    if (!head) return;
    await head.streamStart(
      { sampleRate: 24000, lipsyncType: 'visemes', waitForAudioChunks: false },
      () => {
        if (this.live) this.events.activity?.('speaking');
      },
      () => {
        if (this.ending) {
          this.finish('');
        } else if (this.live) {
          this.events.activity?.('listening');
        }
      },
      null,
      null,
    );
    await head.audioCtx.resume();
    head.start();
    if (this.lips?.context === head.audioCtx) return;
    try {
      const { HeadAudio } = await import(/* @vite-ignore */ HEADAUDIO);
      await head.audioCtx.audioWorklet.addModule('/vendor/headaudio/headworklet.min.mjs');
      const lips = new HeadAudio(head.audioCtx, { visemeMinMs: 120 });
      await lips.loadModel('/vendor/headaudio/model-en-mixed.bin');
      head.audioStreamGainNode.connect(lips);
      lips.onvalue = (key: string, value: number) => {
        Object.assign(head.mtAvatar[key], { newvalue: value, needsUpdate: true });
        if (value > 0.2) (window as any).noraLipFrames = ((window as any).noraLipFrames ?? 0) + 1; // read by tests
      };
      head.opt.update = lips.update.bind(lips);
      lips.start();
      this.lips = lips;
    } catch (e) {
      console.warn('lip-sync unavailable:', e);
    }
  }

  /** '' when the mic is on, otherwise a note saying what to do. */
  private async startMic(): Promise<string> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule('/mic-worklet.js');
      const node = new AudioWorkletNode(ctx, 'mic-pcm');
      node.port.onmessage = (e) =>
        this.send({ realtimeInput: { audio: { data: toBase64(e.data), mimeType: 'audio/pcm;rate=16000' } } });
      ctx.createMediaStreamSource(stream).connect(node);
      this.mic = { ctx, stream };
      this.setMuted(this.muted);
      return '';
    } catch (e) {
      console.warn('no microphone:', e);
      return micProblem(e);
    }
  }

  private stopMic() {
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach((t) => t.stop());
    void this.mic.ctx.close();
    this.mic = null;
  }

  private send(msg: unknown) {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async mintToken(): Promise<{ token: string; limitSeconds: number | null }> {
    const r = await fetch('/api/call/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify({ handle: this.handle }),
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    });
    if (!r.ok) throw await tokenError(r);
    const data = await r.json();
    this.ticket = data.ticket;
    return { token: data.token, limitSeconds: data.limitSeconds ?? null };
  }

  private openSocket(token: string, greet: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = new WebSocket(`${WS_URL}?access_token=${encodeURIComponent(token)}`);
      this.ws = sock;
      this.ready = false;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { sock.close(1000); } catch { /* ignore */ }
        if (this.ws === sock) this.ws = null;
        reject(new Error('Nora took too long to connect. Check your connection and try again.'));
      }, CONNECT_TIMEOUT_MS);

      const clear = () => clearTimeout(timer);

      sock.onopen = () => sock.send(JSON.stringify({ setup: {} }));
      sock.onmessage = async (ev) => {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : await ev.data.text());
        if (msg.setupComplete) {
          if (settled) return;
          settled = true;
          clear();
          this.ready = true;
          resolve();
          if (greet) {
            this.events.activity?.('thinking');
            this.send({ realtimeInput: { text: `(${nowLine()} ${GREETING})` } });
          }
          return;
        }
        this.onMessage(msg);
      };
      sock.onerror = () => {
        if (settled) return;
        settled = true;
        clear();
        reject(new Error("Couldn't connect to Nora. Check your internet connection and try again."));
      };
      sock.onclose = (ev) => {
        clear();
        if (!settled) {
          settled = true;
          reject(new Error(closeReason(ev)));
        } else if (sock === this.ws) {
          this.onClosed(ev);
        }
      };
    });
  }

  private onMessage(msg: any) {
    const head = this.head;
    const sc = msg.serverContent;
    if (sc) {
      if (sc.inputTranscription?.text || sc.inputTranscription?.finished) {
        const text = String(sc.inputTranscription.text ?? '');
        const finished = Boolean(sc.inputTranscription.finished);
        if (text || finished) {
          this.events.transcript?.({ speaker: 'user', text, finished });
        }
        if (finished) this.events.activity?.('thinking');
      }
      if (sc.outputTranscription?.text || sc.outputTranscription?.finished) {
        const text = String(sc.outputTranscription.text ?? '');
        const finished = Boolean(sc.outputTranscription.finished);
        if (text || finished) {
          this.events.transcript?.({ speaker: 'nora', text, finished });
        }
      }
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) {
          this.events.activity?.('speaking');
          if (head) head.streamAudio({ audio: fromBase64(part.inlineData.data) });
        }
      }
      if (sc.interrupted) {
        head?.streamInterrupt();
        this.events.activity?.('listening');
      }
      if (sc.turnComplete) {
        head?.streamNotifyEnd();
        this.events.transcript?.({ speaker: 'nora', text: '', finished: true });
        if (!head) this.events.activity?.('listening');
      }
    }
    if (msg.toolCall) for (const call of msg.toolCall.functionCalls ?? []) void this.onToolCall(call);
    const upd = msg.sessionResumptionUpdate;
    if (upd?.resumable && upd.newHandle) this.handle = upd.newHandle;
    if (msg.goAway) void this.reconnect();
  }

  private async onToolCall(call: any) {
    if (call.name === 'end_call') {
      this.ending = true;
      this.send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { ok: true, scheduling: 'SILENT' } }] } });
      setTimeout(() => this.ending && this.finish(''), 8000);
      return;
    }
    this.events.activity?.('thinking');
    const query = typeof call.args?.query === 'string' ? call.args.query.trim() : '';
    const result =
      call.name === 'search_news' && query
        ? await runSearch(query, this.ticket)
        : { error: { message: call.name === 'search_news' ? 'search_news needs a query' : `Unknown tool ${call.name}` } };
    this.send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { ...result, scheduling: 'WHEN_IDLE' } }] } });
  }

  // Gemini ends each connection after about 10 minutes (goAway first). Uncapped
  // callers carry on through the resumption handle; demo calls just end.
  private async reconnect() {
    if (!this.live || this.reconnecting) return;
    if (!this.handle) { this.finish('The call ended.'); return; }
    this.reconnecting = true;
    this.events.status('Reconnecting…');
    const old = this.ws;
    try {
      const { token } = await this.mintToken();
      await this.openSocket(token, false);
      this.events.status(this.liveNote);
    } catch (e) {
      this.finish((e as Error).message);
    } finally {
      this.reconnecting = false;
      try { old?.close(1000); } catch { /* already closed */ }
    }
  }

  private onClosed(ev: CloseEvent) {
    if (!this.live) return;
    if (/quota|inactivity|expire/i.test(ev.reason || '') || !this.handle) { this.finish(closeReason(ev)); return; }
    void this.reconnect();
  }

  private finish(text: string) {
    if (!this.live && !this.ws) return;
    this.live = false;
    this.ending = false;
    this.handle = null;
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
    this.stopMic();
    const sock = this.ws;
    this.ws = null;
    this.ready = false;
    try { sock?.close(1000); } catch { /* already closed */ }
    try { this.head?.streamStop(); } catch { /* not streaming */ }
    this.events.ended(text);
  }

  async start(): Promise<void> {
    this.live = true;
    this.handle = null;
    this.events.status('');
    try {
      await this.startVoice(); // first, while the click still counts as a user gesture
      const { token, limitSeconds } = await this.mintToken();
      await this.openSocket(token, true);
      if (limitSeconds) {
        // The server's token expires then too; this just ends it tidily.
        this.limitTimer = setTimeout(() => this.finish('That was the end of the demo call.'), limitSeconds * 1000);
      }
      this.events.live(limitSeconds);
      this.liveNote = await this.startMic();
      if (!this.live) { this.stopMic(); return; }
      if (this.liveNote) this.events.micUnavailable?.(this.liveNote);
      this.events.status(this.liveNote);
    } catch (e) {
      const msg =
        (e as Error)?.name === 'TimeoutError'
          ? 'Nora took too long to connect. Check your connection and try again.'
          : (e as Error)?.message || "Couldn't start the call.";
      this.finish(msg);
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.mic?.stream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  }

  sendText(text: string) {
    const clean = text.trim();
    if (!clean || !this.live || !this.ready) return;
    this.events.transcript?.({ speaker: 'user', text: clean, finished: true });
    this.events.activity?.('thinking');
    this.send({ realtimeInput: { text: clean } });
  }

  hangUp() {
    this.finish('');
  }

  dispose() {
    this.finish('');
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('resize', this.onResize);
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
      this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored, false);
      this.canvas = null;
    }
    try { this.lips?.stop?.(); } catch { /* ignore */ }
    try { this.lips?.disconnect?.(); } catch { /* ignore */ }
    try { this.head?.stop?.(); } catch { /* not started */ }
    disposeThreeResources(this.head);
    this.head = null;
    this.lips = null;
  }
}
