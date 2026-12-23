// Gemini Live engine: Nora's ears, voice and brain come from Gemini Live (free
// tier); her face is a commercial-safe CC0 3D avatar (MPFB2) drawn in the browser
// by TalkingHead with ACESFilmic studio lighting and lip-synced by HeadAudio.
//
// Hard-won details kept:
// - head.streamStart() creates a new 24 kHz AudioContext, so HeadAudio must be
//   built after it, on that context, or no visemes come out.
// - The mic starts after the socket is up, so a permission prompt can't stall setup.
// - Mute disables the track (silence is still sent), so Gemini's 120 s
//   inactivity close doesn't end a muted call.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { GREETING, nowLine, runSearch, tokenError, type CallEngine, type CallEvents, type CallHeaders } from './types';
import { getKnowledgeState, hydrateKnowledgeBase, searchKnowledgeChunks } from '../lib/knowledgeBase';

const WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const AVATAR = { url: '/avatars/brunette.glb', body: 'F', avatarMood: 'happy', lipsyncLang: 'en' };
const HEADAUDIO = '/vendor/headaudio/headaudio.min.mjs';
const CONNECT_TIMEOUT_MS = 10_000;
// Android app: minimum time between opening the mic (route switch) and asking
// Nora to greet, so her first words reach an already-settled speaker route.
const ANDROID_ROUTE_SETTLE_MS = 2500;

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

// Responsive framing for desktop & mobile web: keeps Nora's head and upper
// shoulders cleanly centered in the upper-middle safe area, never clipped at
// the top or hidden behind bottom call controls / captions.
function framing(): { cameraDistance: number; cameraY: number } {
  const w = window.visualViewport?.width ?? window.innerWidth;
  const h = Math.max(1, window.visualViewport?.height ?? window.innerHeight);
  const aspect = w / h;
  if (aspect < 0.72) {
    // Narrow mobile portrait (e.g. 390x844)
    return { cameraDistance: 0.68, cameraY: 0.56 };
  }
  if (aspect < 1.15) {
    // Tablet / square split-screen
    return { cameraDistance: 0.82, cameraY: 0.64 };
  }
  // Wide desktop
  return { cameraDistance: 0.95, cameraY: 0.68 };
}

// Keep her posture calm and professional: straight pose with subtle natural sway.
type Anim = { name: string; idle?: { vs: Record<string, unknown> }; [k: string]: unknown };
function calmPoses(head: { animMoods?: Record<string, { anims: Anim[] }> }) {
  for (const mood of Object.values(head.animMoods ?? {})) {
    mood.anims = mood.anims.map((a) =>
      a.name === 'pose' ? { name: 'pose', alt: [{ delay: [5000, 30000], vs: { pose: ['straight'] } }] } : a,
    );
    for (const a of mood.anims) if (a.name === 'head' && a.idle) a.idle.vs.bodyRotateY = [[-0.1, 0.1]];
  }
}

/** Infers a subtle, cohesive business mood shift from Nora's spoken words. */
function inferProfessionalMood(text: string): 'happy' | 'neutral' | null {
  if (/\b(hello|hi|welcome|glad|happy|great|wonderful|pleasure|of course|absolutely|certainly|thank)\b/i.test(text)) {
    return 'happy';
  }
  if (/\b(sorry|unfortunately|however|important|note that|policy|technical|detail|according to|specifically)\b/i.test(text)) {
    return 'neutral';
  }
  return null;
}

function isNativeApp(): boolean {
  return !!(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Says what stopped the mic, in words a caller can act on.
function micProblem(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  const inApp = isNativeApp();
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
  private pmrem: any = null;
  private envRT: any = null;
  private studioLights: any[] = [];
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
  private currentMood: 'happy' | 'neutral' = 'happy';
  private lastMoodChange = 0;
  private lastListenCue = 0;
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

  private async upgradeStudioLighting() {
    const head = this.head;
    if (!head?.renderer || !head?.scene) return;
    try {
      const [THREE, { RoomEnvironment }] = await Promise.all([
        import('three'),
        import('three/examples/jsm/environments/RoomEnvironment.js'),
      ]);
      const renderer = head.renderer;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.92;
      if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
        renderer.outputColorSpace = THREE.SRGBColorSpace;
      }

      // Subtle procedural studio IBL for natural eye catchlights without washing out skin
      this.pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      this.envRT = this.pmrem.fromScene(roomEnv, 0.04);
      head.scene.environment = this.envRT.texture;
      if ('environmentIntensity' in head.scene) head.scene.environmentIntensity = 0.34;
      roomEnv.dispose();

      // Gentle cool rim light behind Nora to separate hair/shoulders from the backdrop
      // (TalkingHead's own ambient + directional lights handle front key/fill cleanly)
      const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
      rimLight.position.set(-1.2, 2.2, -2.0);

      // Soft warm fill from the front-right, opposite the key, to open up shadows
      // under the glasses and chin without flattening or washing out her skin.
      const fillLight = new THREE.DirectionalLight(0xfff1e0, 0.35);
      fillLight.position.set(1.6, 0.6, 2.2);

      head.scene.add(rimLight);
      head.scene.add(fillLight);
      this.studioLights = [rimLight, fillLight];
    } catch (e) {
      console.warn('Studio lighting upgrade skipped:', e);
    }
  }

  // Anisotropic filtering keeps her eyes, skin, hair and outfit crisp at oblique
  // angles and on high-DPI screens. Textures and geometry are otherwise untouched.
  private sharpenAvatarTextures() {
    const head = this.head;
    const renderer = head?.renderer;
    const root = head?.scene ?? head?.armature;
    if (!renderer || !root) return;
    try {
      const maxAniso = Math.min(renderer.capabilities?.getMaxAnisotropy?.() ?? 1, 8);
      if (maxAniso <= 1) return;
      const seen = new Set<any>();
      root.traverse((o: any) => {
        if (!o.isMesh || !o.material) return;
        for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
          for (const key of TEXTURE_KEYS) {
            const tex = mat?.[key];
            if (tex?.isTexture && !seen.has(tex)) {
              seen.add(tex);
              if (tex.anisotropy !== maxAniso) {
                tex.anisotropy = maxAniso;
                tex.needsUpdate = true;
              }
            }
          }
        }
      });
    } catch { /* cosmetic only */ }
  }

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
        // Crisp on high-DPI screens without paying for 3x+ buffers on phones.
        modelPixelRatio: Math.min(window.devicePixelRatio || 1, 2) / (window.devicePixelRatio || 1),
        ...framing(),
        modelMovementFactor: 0.14,
        avatarIdleEyeContact: 0.75,
        avatarIdleHeadMove: 0.28,
        avatarSpeakingEyeContact: 0.88,
        avatarSpeakingHeadMove: 0.36,
        cameraRotateEnable: false,
        cameraZoomEnable: false,
        cameraPanEnable: false,
        lightAmbientColor: 0xf8fafc,
        lightAmbientIntensity: 1.25,
        lightDirectColor: 0xfff5e8,
        lightDirectIntensity: 1.8,
      });
      calmPoses(this.head);
      await this.upgradeStudioLighting();
      await this.head.showAvatar(AVATAR);
      this.sharpenAvatarTextures();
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
      window.visualViewport?.addEventListener('resize', this.onResize);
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
      // Tuned for crisp, responsive lip-sync without robotic jaw chatter
      const lips = new HeadAudio(head.audioCtx, { visemeMinMs: 85, visemeMaxMs: 320 });
      await lips.loadModel('/vendor/headaudio/model-en-mixed.bin');
      head.audioStreamGainNode.connect(lips);
      lips.onvalue = (key: string, value: number) => {
        if (!head.mtAvatar?.[key]) return;
        Object.assign(head.mtAvatar[key], { newvalue: value, needsUpdate: true });
        if (value > 0.2) (window as any).noraLipFrames = ((window as any).noraLipFrames ?? 0) + 1;
      };
      head.opt.update = lips.update.bind(lips);
      lips.start();
      this.lips = lips;
    } catch (e) {
      console.warn('lip-sync unavailable:', e);
    }
  }

  /**
   * Android app only. Opening the mic puts Android's audio into communication
   * (VoIP) routing, and for the next couple of seconds the speaker output can be
   * silent or ducked while the route settles. The mic used to open right after
   * Nora's greeting was requested, so her first 2-3 seconds played into that
   * gap (her lips still moved, because lip-sync reads the audio graph, not the
   * speaker). So in the app the mic opens first, then we wait until the playback
   * clock is running and the route has had time to settle, and only then ask
   * Nora to greet. Resolves early if the call ends meanwhile.
   */
  private async prepareAndroidAudioRoute(): Promise<void> {
    this.liveNote = await this.startMic();
    // Count from when the mic is actually open: a first-time permission prompt
    // can hold getUserMedia for seconds before Android switches the route.
    const openedAt = Date.now();
    const ctx: AudioContext | undefined = this.head?.audioCtx;
    if (ctx) {
      try {
        if (ctx.state !== 'running') await Promise.race([ctx.resume(), sleep(1000)]);
        // A silent blip makes sure the output stream is actually pulled.
        const blip = ctx.createBufferSource();
        blip.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        blip.connect(ctx.destination);
        blip.start();
      } catch { /* ignore */ }
      // Wait for the audio clock to advance (output is live), up to 1.5 s.
      const t0 = ctx.currentTime;
      const waitStart = Date.now();
      while (this.live && (ctx.state !== 'running' || ctx.currentTime <= t0) && Date.now() - waitStart < 1500) {
        await sleep(50);
      }
    }
    // Let the communication route finish switching before Nora speaks.
    // No mic means no route switch, so there's nothing to wait for.
    const settleLeft = this.mic ? ANDROID_ROUTE_SETTLE_MS - (Date.now() - openedAt) : 0;
    const until = Date.now() + Math.max(0, settleLeft);
    while (this.live && Date.now() < until) await sleep(50);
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
    await hydrateKnowledgeBase();
    const kbTitles = getKnowledgeState().docs.map((d) => d.title).slice(0, 10);
    const r = await fetch('/api/call/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify({ handle: this.handle, kbTitles }),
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

  private maybeShiftMood(text: string) {
    if (!this.head?.setMood) return;
    const now = Date.now();
    if (now - this.lastMoodChange < 4000) return;
    const next = inferProfessionalMood(text);
    if (next && next !== this.currentMood) {
      this.currentMood = next;
      this.lastMoodChange = now;
      try { this.head.setMood(next); } catch { /* ignore */ }
    }
  }

  private pulseListeningCue() {
    if (!this.head) return;
    const now = Date.now();
    if (now - this.lastListenCue < 2500) return;
    this.lastListenCue = now;
    try { this.head.lookAtCamera?.(1400); } catch { /* ignore */ }
  }

  private onMessage(msg: any) {
    const head = this.head;
    const sc = msg.serverContent;
    if (sc) {
      if (sc.inputTranscription?.text || sc.inputTranscription?.finished) {
        const text = String(sc.inputTranscription.text ?? '');
        const finished = Boolean(sc.inputTranscription.finished);
        if (text) this.pulseListeningCue();
        if (text || finished) {
          this.events.transcript?.({ speaker: 'user', text, finished });
        }
        if (finished) this.events.activity?.('thinking');
      }
      if (sc.outputTranscription?.text || sc.outputTranscription?.finished) {
        const text = String(sc.outputTranscription.text ?? '');
        const finished = Boolean(sc.outputTranscription.finished);
        if (text) this.maybeShiftMood(text);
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

    if (call.name === 'lookup_knowledge') {
      await hydrateKnowledgeBase();
      const { docs, chunks } = getKnowledgeState();
      if (!chunks.length) {
        this.send({
          toolResponse: {
            functionResponses: [{
              id: call.id,
              name: call.name,
              response: {
                found: false,
                message: 'No Knowledge Base documents are currently uploaded. If the caller asked about their own documents, let them know they can add a PDF, DOCX, TXT, MD, or CSV with the + button in chat. Otherwise just answer their question normally and never say they have not uploaded anything.',
                scheduling: 'WHEN_IDLE',
              },
            }],
          },
        });
        return;
      }
      const hits = searchKnowledgeChunks(query || 'overview', chunks, { topK: 4, maxChars: 2400 });
      const payload = hits.length
        ? {
            found: true,
            documents: docs.map((d) => d.title),
            passages: hits.map((h) => ({
              document: h.chunk.docTitle,
              section: h.chunk.section ?? null,
              text: h.chunk.text,
            })),
            scheduling: 'WHEN_IDLE',
          }
        : {
            found: false,
            documents: docs.map((d) => d.title),
            message: 'No matching passages found in the uploaded documents for that query.',
            scheduling: 'WHEN_IDLE',
          };
      this.send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: payload }] } });
      return;
    }

    const result =
      call.name === 'search_news' && query
        ? await runSearch(query, this.ticket)
        : { error: { message: call.name === 'search_news' ? 'search_news needs a query' : `Unknown tool ${call.name}` } };
    this.send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { ...result, scheduling: 'WHEN_IDLE' } }] } });
  }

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
      const inApp = isNativeApp();
      // In the app, open the mic before connecting so the greeting is requested
      // only after the token fetch and the Android route settle are both done.
      const earlyMic = inApp ? this.prepareAndroidAudioRoute() : null;
      const { token, limitSeconds } = await this.mintToken();
      if (earlyMic) {
        await earlyMic;
        if (!this.live) { this.stopMic(); return; }
      }
      await this.openSocket(token, true);
      if (limitSeconds) {
        this.limitTimer = setTimeout(() => this.finish('That was the end of the demo call.'), limitSeconds * 1000);
      }
      this.events.live(limitSeconds);
      if (!inApp) this.liveNote = await this.startMic();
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
    window.visualViewport?.removeEventListener('resize', this.onResize);
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
      this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored, false);
      this.canvas = null;
    }
    try {
      for (const light of this.studioLights) this.head?.scene?.remove?.(light);
      this.studioLights = [];
    } catch { /* ignore */ }
    try { this.envRT?.dispose?.(); } catch { /* ignore */ }
    try { this.pmrem?.dispose?.(); } catch { /* ignore */ }
    this.envRT = null;
    this.pmrem = null;
    try { this.lips?.stop?.(); } catch { /* ignore */ }
    try { this.lips?.disconnect?.(); } catch { /* ignore */ }
    try { this.head?.stop?.(); } catch { /* not started */ }
    disposeThreeResources(this.head);
    this.head = null;
    this.lips = null;
  }
}
