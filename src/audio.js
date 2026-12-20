// Micrófono: medidor de nivel, detector de voz (VAD) y salida de audio para el reconocedor.

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.acc = 0; this.n = 0; this.buf = new Float32Array(4096); this.bi = 0; this.sendPcm = false;
    this.port.onmessage = (e) => { if ('pcm' in e.data) this.sendPcm = e.data.pcm; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) { const v = ch[i]; this.acc += v * v; }
    this.n += ch.length;
    if (this.n >= sampleRate / 50) { this.port.postMessage({ rms: Math.sqrt(this.acc / this.n) }); this.acc = 0; this.n = 0; }
    if (this.sendPcm) {
      for (let i = 0; i < ch.length; i++) { this.buf[this.bi++] = ch[i]; if (this.bi === this.buf.length) { this.port.postMessage({ pcm: this.buf }, [this.buf.buffer]); this.buf = new Float32Array(4096); this.bi = 0; } }
    }
    return true;
  }
}
registerProcessor('tp-tap', Tap);`;

// Detector de voz con piso de ruido adaptativo: rápido, sirve en cualquier idioma.
export class Vad {
  constructor({ sensitivity = 1 } = {}) {
    this.floor = 0.004; this.speaking = false; this.since = 0; this.lastVoice = 0;
    this.sensitivity = sensitivity; this.hangMs = 380; this.attackFrames = 2; this.above = 0; this.level = 0;
  }
  push(rms, now) {
    // piso de ruido: baja rápido, sube muy despacio
    if (rms < this.floor) this.floor = this.floor * 0.9 + rms * 0.1;
    else this.floor = this.floor * 0.9995 + rms * 0.0005;
    this.floor = Math.max(0.0008, Math.min(this.floor, 0.05));
    this.level = rms;
    const thr = Math.max(this.floor * (3.2 / this.sensitivity), 0.006 / this.sensitivity);
    const voiced = rms > thr;
    if (voiced) { this.above++; this.lastVoice = now; } else this.above = 0;
    const was = this.speaking;
    if (!this.speaking && this.above >= this.attackFrames) { this.speaking = true; this.since = now; }
    else if (this.speaking && now - this.lastVoice > this.hangMs) { this.speaking = false; this.since = now; }
    return was !== this.speaking;
  }
  silentFor(now) { return this.speaking ? 0 : now - this.lastVoice; }
}

export class MicGraph {
  constructor() { this.ctx = null; this.node = null; this.onLevel = null; this.onPcm = null; this.vad = new Vad(); this.onVadChange = null; }
  async attach(stream, ctx) {
    this.ctx = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    this.src = ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(ctx, 'tp-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
    this.src.connect(this.node);
    this.node.port.onmessage = (e) => {
      const d = e.data;
      if (d.rms !== undefined) {
        const now = performance.now();
        const changed = this.vad.push(d.rms, now);
        this.onLevel && this.onLevel(d.rms, this.vad);
        if (changed && this.onVadChange) this.onVadChange(this.vad.speaking, now);
      } else if (d.pcm && this.onPcm) this.onPcm(d.pcm, ctx.sampleRate);
    };
  }
  setPcm(on) { this.node && this.node.port.postMessage({ pcm: on }); }
  detach() { try { this.src && this.src.disconnect(); this.node && this.node.disconnect(); } catch (e) { /* nada */ } this.node = null; }
}

// Detector de voz fuera de línea sobre un audio completo (mono). Devuelve segmentos hablados.
export function speechSegments(pcm, sampleRate, { minSpeech = 0.12, minGap = 0.28 } = {}) {
  const hop = Math.round(sampleRate * 0.02);
  const frames = Math.floor(pcm.length / hop);
  const e = new Float32Array(frames);
  for (let f = 0; f < frames; f++) { let a = 0; const o = f * hop; for (let i = 0; i < hop; i++) { const v = pcm[o + i]; a += v * v; } e[f] = Math.sqrt(a / hop); }
  const sorted = Float32Array.from(e).sort();
  const noise = sorted[Math.floor(frames * 0.1)] || 0.001;
  const loud = sorted[Math.floor(frames * 0.95)] || 0.1;
  const thr = Math.max(noise * 2.5, noise + (loud - noise) * 0.12);
  const segs = []; let st = -1;
  for (let f = 0; f < frames; f++) {
    const v = e[f] > thr;
    if (v && st < 0) st = f;
    if (!v && st >= 0) { segs.push({ start: st * 0.02, end: f * 0.02 }); st = -1; }
  }
  if (st >= 0) segs.push({ start: st * 0.02, end: frames * 0.02 });
  // unir huecos cortos y quitar ruiditos
  const out = [];
  for (const s of segs) {
    const l = out[out.length - 1];
    if (l && s.start - l.end < minGap) l.end = s.end; else out.push({ ...s });
  }
  return out.filter((s) => s.end - s.start >= minSpeech);
}

// Pasa a mono y remuestrea (lineal, suficiente para voz) a la frecuencia pedida.
export function toMono16k(channels, sr, target = 16000) {
  const len = channels[0].length;
  const mono = new Float32Array(len);
  for (const ch of channels) for (let i = 0; i < len; i++) mono[i] += ch[i] / channels.length;
  if (sr === target) return mono;
  const ratio = sr / target, outLen = Math.floor(len / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const x = i * ratio, i0 = Math.floor(x), fr = x - i0;
    // promedio simple para evitar aliasing grueso
    let a = 0, c = 0; const span = Math.max(1, Math.floor(ratio));
    for (let k = 0; k < span && i0 + k < len; k++) { a += mono[i0 + k]; c++; }
    out[i] = c ? a / c : mono[i0] * (1 - fr) + (mono[i0 + 1] || 0) * fr;
  }
  return out;
}
