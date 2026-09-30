// Rozmowa na żywo z Jarvisem (Gemini Live) – telefon łączy się z Google bezpośrednio (WebSocket),
// z jednorazowym tokenem od /api/app?a=live. Narzędzia (przypomnienia, plan, pogoda) wykonuje /api/app?a=tool.

const IN_RATE = 16000;   // Gemini Live: wejście PCM 16 kHz
const OUT_RATE = 24000;  // wyjście PCM 24 kHz
const CHUNK_MS = 100;

function b64FromInt16(int16) {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function int16FromB64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}
/** Float32 (dowolna częstotliwość) → Int16 16 kHz (uśrednianie – prosty filtr przed zmniejszeniem). */
function downsample(input, fromRate) {
  const ratio = fromRate / IN_RATE;
  const out = new Int16Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio), end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0; for (let j = start; j < end; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

/**
 * Jedna sesja rozmowy. `ui`: { onStatus(text), onCaption(who, text, final), onEnd(reason), onActivity(level), tool(name,args) → Promise<result> }
 */
export class LiveSession {
  /** `ctx` = AudioContext utworzony synchronicznie w geście dotknięcia (wymóg Safari). */
  constructor(ctx, ui) {
    this.ctx = ctx; this.ui = ui; this.config = null;
    this.ws = null; this.stream = null; this.node = null;
    this.pending = []; this.pendingLen = 0;
    this.playing = new Set(); this.nextTime = 0;
    this.lastActivity = Date.now(); this.started = Date.now();
    this.captions = { me: "", jarvis: "" };
    this.ended = false;
  }

  async start(config) {
    this.config = config;
    await this.ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    await this.ctx.audioWorklet.addModule("capture-worklet.js");
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "jarvis-capture");
    this.node.port.onmessage = (e) => this.onMic(e.data);
    src.connect(this.node);
    // węzeł musi być podłączony do wyjścia, żeby Safari go wywoływał – przez wyciszony gain
    const mute = this.ctx.createGain(); mute.gain.value = 0; this.node.connect(mute).connect(this.ctx.destination);

    this.ui.onStatus("Łączę…");
    this.ws = new WebSocket(this.config.wsUrl);
    this.ws.onopen = () => this.ws.send(JSON.stringify(this.config.setup));
    this.ws.onmessage = (e) => this.onMessage(e.data);
    this.ws.onerror = () => this.end("Połączenie z Gemini Live nie powiodło się.");
    this.ws.onclose = (e) => this.end(e.code === 1000 ? "" : `Rozmowa przerwana (${e.code}${e.reason ? `: ${e.reason}` : ""}).`);
    this.timer = setInterval(() => this.tick(), 1000);
  }

  tick() {
    const secs = Math.floor((Date.now() - this.started) / 1000);
    if (this.ready) this.ui.onStatus(`Połączono · ${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`);
    if (Date.now() - this.lastActivity > this.config.silenceMs) this.end("Koniec rozmowy po ciszy.");
  }

  onMic(float32) {
    if (!this.ready || this.ended) return;
    let sum = 0; for (let i = 0; i < float32.length; i += 8) sum += float32[i] * float32[i];
    const level = Math.sqrt(sum / (float32.length / 8));
    this.ui.onActivity?.(level);
    if (level > 0.02) this.lastActivity = Date.now();
    this.pending.push(float32); this.pendingLen += float32.length;
    if (this.pendingLen < this.ctx.sampleRate * CHUNK_MS / 1000) return;
    const all = new Float32Array(this.pendingLen);
    let o = 0; for (const p of this.pending) { all.set(p, o); o += p.length; }
    this.pending = []; this.pendingLen = 0;
    this.send({ realtimeInput: { audio: { data: b64FromInt16(downsample(all, this.ctx.sampleRate)), mimeType: `audio/pcm;rate=${IN_RATE}` } } });
  }

  send(obj) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  async onMessage(raw) {
    const text = typeof raw === "string" ? raw : await raw.text();
    let m; try { m = JSON.parse(text); } catch { return; }
    if (m.setupComplete) { this.ready = true; this.started = Date.now(); this.lastActivity = Date.now(); this.ui.onStatus("Połączono · mów śmiało"); }
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) this.stopPlayback(); // przerwałeś Jarvisowi – milknie od razu
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data && /audio/.test(part.inlineData.mimeType || "audio/pcm")) this.play(part.inlineData.data, part.inlineData.mimeType);
      }
      if (sc.inputTranscription?.text) { this.captions.me += sc.inputTranscription.text; this.ui.onCaption("me", this.captions.me.trim(), false); this.lastActivity = Date.now(); }
      if (sc.outputTranscription?.text) { this.captions.jarvis += sc.outputTranscription.text; this.ui.onCaption("jarvis", this.captions.jarvis.trim(), false); }
      if (sc.turnComplete || sc.interrupted) {
        if (this.captions.me.trim()) this.ui.onCaption("me", this.captions.me.trim(), true);
        if (this.captions.jarvis.trim()) this.ui.onCaption("jarvis", this.captions.jarvis.trim(), true);
        this.captions = { me: "", jarvis: "" };
      }
    }
    if (m.toolCall?.functionCalls?.length) {
      this.lastActivity = Date.now();
      const responses = [];
      for (const call of m.toolCall.functionCalls) {
        let result;
        try { result = await this.ui.tool(call.name, call.args || {}); } catch (err) { result = { ok: false, reason: String(err.message || err) }; }
        responses.push({ id: call.id, name: call.name, response: { result } });
      }
      this.send({ toolResponse: { functionResponses: responses } });
    }
    if (m.goAway) this.ui.onStatus("Google kończy sesję za chwilę…");
  }

  play(b64, mime) {
    this.lastActivity = Date.now();
    const rate = Number((mime || "").match(/rate=(\d+)/)?.[1]) || OUT_RATE;
    const pcm = int16FromB64(b64);
    const buf = this.ctx.createBuffer(1, pcm.length, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buf; src.connect(this.ctx.destination);
    this.nextTime = Math.max(this.nextTime, this.ctx.currentTime + 0.05);
    src.start(this.nextTime);
    this.nextTime += buf.duration;
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);
    this.ui.onSpeaking?.(true);
    clearTimeout(this.speakTimer);
    this.speakTimer = setTimeout(() => this.ui.onSpeaking?.(false), (this.nextTime - this.ctx.currentTime) * 1000 + 100);
  }

  stopPlayback() {
    for (const s of this.playing) { try { s.stop(); } catch {} }
    this.playing.clear(); this.nextTime = 0;
    this.ui.onSpeaking?.(false);
  }

  end(reason = "") {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer); clearTimeout(this.speakTimer);
    try { this.ws?.close(1000); } catch {}
    this.stopPlayback();
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.node?.disconnect(); } catch {}
    this.ctx?.close().catch(() => {});
    this.ui.onEnd(reason);
  }
}
