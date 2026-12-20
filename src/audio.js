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

// Núcleos de sílaba (vocales) en un audio completo, en cualquier idioma: picos de energía en la banda de la voz
// que además suenan "afinados" (periódicos), como las vocales, y no como golpes de batería o ruido.
// Devuelve [{t, on, gap}]: t = centro de la vocal, on = dónde empieza esa sílaba, gap = silencio antes (s).
export function syllableNuclei(pcm, sampleRate = 16000) {
  const hop = Math.round(sampleRate * 0.01);
  const n = Math.floor(pcm.length / hop);
  if (n < 20) return [];
  const aLo = Math.exp(-2 * Math.PI * 300 / sampleRate), aHi = Math.exp(-2 * Math.PI * 3000 / sampleRate);
  let lo = 0, hi = 0; const E = new Float32Array(n); const band = new Float32Array(pcm.length);
  for (let f = 0; f < n; f++) {
    let acc = 0; const o = f * hop;
    for (let i = 0; i < hop; i++) { const x = pcm[o + i]; hi = aHi * hi + (1 - aHi) * x; lo = aLo * lo + (1 - aLo) * x; const b = hi - lo; band[o + i] = b; acc += b * b; }
    E[f] = 10 * Math.log10(acc / hop + 1e-10);
  }
  // suavizado de ~30 ms (las sílabas rápidas duran unos 70 ms)
  const S = new Float32Array(n);
  for (let f = 0; f < n; f++) { let a = 0, c = 0; for (let k = Math.max(0, f - 1); k <= Math.min(n - 1, f + 1); k++) { a += E[k]; c++; } S[f] = a / c; }
  const sorted = Float32Array.from(S).sort();
  const floor = sorted[Math.floor(n * 0.1)], top = sorted[Math.floor(n * 0.98)];
  const thr = floor + (top - floor) * 0.3; // por encima del ruido de fondo
  // periodicidad (voz cantada o hablada): autocorrelación normalizada entre 70 y 500 Hz, en 40 ms
  const periodic = (f) => {
    const c = f * hop, L = Math.round(sampleRate * 0.04); const a0 = Math.max(0, c - (L >> 1));
    if (a0 + L + Math.round(sampleRate / 70) >= pcm.length) return 0;
    let e0 = 0; for (let i = 0; i < L; i++) e0 += pcm[a0 + i] ** 2;
    if (e0 <= 1e-9) return 0;
    let best = 0;
    for (let lag = Math.round(sampleRate / 500); lag <= Math.round(sampleRate / 70); lag += 1) {
      let x = 0, e1 = 0; for (let i = 0; i < L; i += 2) { x += pcm[a0 + i] * pcm[a0 + i + lag]; e1 += pcm[a0 + i + lag] ** 2; }
      const r = x / Math.sqrt((e0 / 2) * e1 + 1e-12); if (r > best) best = r;
    }
    return best;
  };
  // picos con al menos 2 dB de bajada a cada lado (antes del siguiente pico) y 80 ms de separación
  const peaks = [];
  for (let f = 1; f < n - 1; f++) {
    if (!(S[f] >= S[f - 1] && S[f] > S[f + 1] && S[f] > thr)) continue;
    let l = f, minL = S[f]; while (l > 0 && f - l < 30 && S[l - 1] <= S[f]) { l--; if (S[l] < minL) minL = S[l]; }
    let r = f, minR = S[f]; while (r < n - 1 && r - f < 30 && S[r + 1] <= S[f]) { r++; if (S[r] < minR) minR = S[r]; }
    if (S[f] - Math.max(minL, minR) < 2 && S[f] - minL < 4) continue;
    if (peaks.length && f - peaks[peaks.length - 1] < 8) { if (S[f] > S[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = f; continue; }
    peaks.push(f);
  }
  // dos picos sin un valle claro entre ellos (vibrato, vocal larga) son la misma sílaba: me quedo con el más alto
  // con un valle chico (1 a 3 dB) puede ser una sílaba rápida o un vibrato: la dejo marcada como "débil",
  // y el emparejamiento la usa solo si a la letra le faltan vocales en ese tramo
  const merged = [], weakSet = new Set();
  for (const f of peaks) {
    const p = merged[merged.length - 1];
    if (p != null) {
      let v = Infinity; for (let g = p; g <= f; g++) if (S[g] < v) v = S[g];
      const dip = Math.min(S[p], S[f]) - v;
      if (dip < 1) { if (S[f] > S[p]) { weakSet.delete(p); merged[merged.length - 1] = f; } continue; }
      if (dip < 3) weakSet.add(f);
    }
    merged.push(f);
  }
  peaks.length = 0; peaks.push(...merged);
  const out = [];
  let prevEnd = 0;
  for (let k = 0; k < peaks.length; k++) {
    const f = peaks[k];
    if (periodic(f) < 0.45) continue; // golpe, consonante o ruido
    // comienzo de la sílaba: el valle antes del pico (o donde el sonido sube del ruido)
    let on = f; const back = out.length ? Math.round(out[out.length - 1].t * 100) : 0;
    let vmin = S[f], vAt = f;
    for (let g = f; g > Math.max(back, f - 25); g--) { if (S[g] < vmin) { vmin = S[g]; vAt = g; } if (S[g] < thr - 3) { vAt = g; break; } }
    on = vAt;
    // silencio antes: tiempo bajo el umbral entre la sílaba anterior y esta
    let quiet = 0; for (let g = Math.max(back, f - 300); g < f; g++) if (S[g] < thr) quiet++;
    out.push({ t: f * 0.01, on: on * 0.01, gap: out.length ? quiet * 0.01 : 9, weak: weakSet.has(f) });
    prevEnd = f;
  }
  void prevEnd;
  // "color" de cada vocal (qué vocal suena): una misma vocal en dos notas seguidas es una sola sílaba cantada (melisma)
  const desc = (t) => {
    const c = Math.round(t * sampleRate), L = 512, a0 = Math.max(0, Math.min(pcm.length - L, c - L / 2)); const v = [];
    for (let fq = 250; fq <= 3500; fq += 250) {
      let re = 0, im = 0; const w = (2 * Math.PI * fq) / sampleRate;
      for (let i = 0; i < L; i++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (L - 1)); const x = pcm[a0 + i] * h; re += x * Math.cos(w * i); im -= x * Math.sin(w * i); }
      v.push(Math.log(re * re + im * im + 1e-9));
    }
    const m = v.reduce((a, b) => a + b, 0) / v.length; return v.map((x) => x - m);
  };
  let pd = null;
  for (const x of out) {
    const d = desc(x.t);
    if (pd && x.gap < 0.3) { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < d.length; i++) { ab += d[i] * pd[i]; aa += d[i] * d[i]; bb += pd[i] * pd[i]; } x.sim = Math.max(0, ab / Math.sqrt(aa * bb + 1e-9)); } else x.sim = 0;
    pd = d;
  }
  // final de cada sílaba (para saber cuándo termina una palabra antes de un silencio)
  for (let k = 0; k < out.length; k++) {
    let f = Math.round(out[k].t * 100); const lim = k + 1 < out.length ? Math.round(out[k + 1].on * 100) : n - 1;
    while (f < lim && S[f] > thr - 2) f++;
    out[k].end = f * 0.01;
  }
  return out;
}
