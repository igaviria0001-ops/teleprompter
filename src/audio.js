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

// Dónde empieza la voz (habla o canto) aunque antes haya música, ruido o una intro. No depende del idioma:
// la voz sube y baja muchas veces por segundo (sílabas) en la banda de la voz; la música de fondo es más pareja.
export function vocalOnset(pcm, sampleRate = 16000, segments = null) {
  const hop = Math.round(sampleRate * 0.01);
  const n = Math.floor(pcm.length / hop);
  if (n < 100) return segments && segments[0] ? segments[0].start : 0;
  // banda de la voz (aprox. 250–3800 Hz) con dos filtros simples
  const aLo = Math.exp(-2 * Math.PI * 250 / sampleRate), aHi = Math.exp(-2 * Math.PI * 3800 / sampleRate);
  let lo = 0, hi = 0; const E = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let acc = 0; const o = f * hop;
    for (let i = 0; i < hop; i++) { const x = pcm[o + i]; hi = aHi * hi + (1 - aHi) * x; lo = aLo * lo + (1 - aLo) * x; const b = hi - lo; acc += b * b; }
    E[f] = 10 * Math.log10(acc / hop + 1e-10);
  }
  const sorted = Float32Array.from(E).sort(); const floor = sorted[Math.floor(n * 0.1)], top = sorted[Math.floor(n * 0.97)];
  const loud = floor + (top - floor) * 0.35;
  // en ventanas de 0,6 s: cuánto varía la energía (sílabas) y si hay sonido de verdad
  const W = 60; const score = new Float32Array(n);
  for (let f = 0; f + W < n; f += 5) {
    let m = 0, c = 0; for (let k = f; k < f + W; k++) { m += E[k]; if (E[k] > loud) c++; } m /= W;
    let v = 0; let cross = 0; for (let k = f; k < f + W; k++) { v += (E[k] - m) ** 2; if (k > f && (E[k] - m) * (E[k - 1] - m) < 0) cross++; } v = Math.sqrt(v / W);
    // voz: varía de 5 a 15 dB y cruza su media unas 4 a 12 veces en 0,6 s
    const syl = cross >= 4 && cross <= 16 ? 1 : 0.4;
    score[f] = (c / W > 0.35 ? 1 : 0) * Math.min(1, Math.max(0, (v - 3.5) / 4)) * syl;
  }
  // el primer tramo de 1 s donde casi todo parece voz
  for (let f = 0; f + 100 < n; f += 5) {
    let s = 0, k = 0; for (let g = f; g < f + 100; g += 5) { s += score[g]; k++; }
    if (s / k > 0.55) {
      // retrocedo hasta el comienzo del sonido
      let st = f; while (st > 0 && E[st - 1] > loud - 6 && f - st < 15) st--;
      let t = st * 0.01;
      // si hay un tramo hablado que empieza justo ahí cerca, me pego a su comienzo (más preciso)
      if (segments) { const g = segments.find((x) => x.start >= t - 0.3 && x.start <= t + 1.0); if (g) t = g.start; }
      return t;
    }
  }
  return segments && segments[0] ? segments[0].start : 0;
}
