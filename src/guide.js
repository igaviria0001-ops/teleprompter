// Audio de guía: importar cualquier archivo con sonido, escucharlo sin grabarlo y sacar los tiempos de la letra.
import { Input, Output, Conversion, BlobSource, ALL_FORMATS, Mp4OutputFormat, BufferTarget, AudioBufferSink } from 'mediabunny';
import { speechSegments, vocalOnset, syllableNuclei } from './audio.js';
import { karaokeTimes } from './karaoke.js';
import { alignOffline, alignChars, mergeAlignments, buildTimeMap } from './align.js';
import { grammarFor } from './script.js';
import { getModel, recognizeOffline, modelAvailable } from './voice.js';
import { ensureAac } from './recorder.js';

// Mono 16 kHz para el análisis, decodificando por partes (sin cargar el video entero).
export async function decodeTo16k(file, onProgress = () => {}) {
  try {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('El archivo no tiene sonido.');
    const dur = await input.computeDuration();
    const sink = new AudioBufferSink(track);
    const parts = []; let total = 0; let carry = 0; let t0 = null;
    for await (const wb of sink.buffers()) {
      if (t0 == null) t0 = wb.timestamp; // el primer bloque puede empezar antes de 0 (relleno del códec) o después
      const b = wb.buffer; const sr = b.sampleRate; const ch = b.numberOfChannels; const len = b.length;
      const ratio = sr / 16000;
      const outLen = Math.floor((len - carry) / ratio);
      const out = new Float32Array(Math.max(0, outLen));
      const data = []; for (let c = 0; c < ch; c++) data.push(b.getChannelData(c));
      for (let i = 0; i < outLen; i++) {
        const x = carry + i * ratio; const i0 = Math.floor(x); const span = Math.max(1, Math.floor(ratio));
        let a = 0, n = 0;
        for (let k = 0; k < span && i0 + k < len; k++) { for (let c = 0; c < ch; c++) a += data[c][i0 + k]; n += ch; }
        out[i] = n ? a / n : 0;
      }
      carry = carry + outLen * ratio - len; if (carry < 0) carry = 0;
      parts.push(out); total += out.length;
      onProgress(Math.min(0.99, (wb.timestamp + wb.duration) / (dur || 1)));
    }
    const all = new Float32Array(total); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    // alinear con el reloj del reproductor: el segundo 0 del archivo es el segundo 0 del análisis
    const shift = Math.round((t0 || 0) * 16000);
    if (shift < 0) return all.subarray(Math.min(all.length, -shift));
    if (shift > 0) { const pcm = new Float32Array(all.length + shift); pcm.set(all, shift); return pcm; }
    return all;
  } catch (e) {
    if (/no tiene sonido/.test(e.message)) throw e;
    // Respaldo: decodificador del navegador
    const ctx = new OfflineAudioContext(1, 16000, 16000);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const len = Math.ceil(buf.duration * 16000);
    const off = new OfflineAudioContext(1, len, 16000);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
    const r = await off.startRendering();
    return r.getChannelData(0);
  }
}

// Guardar solo el sonido (más liviano que el video completo). Copia el audio sin recodificar si puede.
export async function audioOnlyBlob(file) {
  if (/^audio\//.test(file.type) && file.size < 60e6) return file;
  await ensureAac();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const conv = await Conversion.init({ input, output, video: { discard: true }, showWarnings: false });
  if (!conv.isValid) return file;
  await conv.execute();
  return new File([output.target.buffer], file.name.replace(/\.[^.]+$/, '') + '.m4a', { type: 'audio/mp4' });
}

// Analiza la guía contra el guion. onStatus(texto, progreso)
export async function analyzeGuide(file, parsed, onStatus = () => {}) {
  onStatus('Leyendo el sonido del archivo…', 0.02);
  const pcm = await decodeTo16k(file, (p) => onStatus('Leyendo el sonido del archivo…', 0.02 + p * 0.18));
  const duration = pcm.length / 16000;
  onStatus('Buscando pausas y partes habladas…', 0.21);
  const segments = speechSegments(pcm, 16000);
  let unitTimes = parsed.units.map(() => ({ matched: false }));
  let recognized = [];
  let method = 'silabas';
  if (await modelAvailable(parsed.speak)) {
    try {
      const model = await getModel(parsed.speak, (s) => onStatus(s, 0.24));
      const msg = parsed.phonetic ? 'Escuchando la guía y comparando sus sonidos con tu letra fonética…' : 'Escuchando la guía y comparándola con tu letra…';
      onStatus(msg, 0.26);
      recognized = await recognizeOffline(model, pcm, grammarFor(parsed), (p) => onStatus(msg, 0.26 + p * 0.66));
      // por palabras y por sonidos: la segunda encuentra palabras que se cantan unidas, partidas o escritas como suenan
      const bySound = alignChars(recognized, parsed.units, parsed.heardKey);
      unitTimes = parsed.phonetic ? bySound : mergeAlignments(alignOffline(recognized, parsed.units, parsed.heardKey), bySound);
      method = 'voz';
    } catch (e) { console.warn('reconocimiento falló', e); }
  }
  onStatus('Calculando los tiempos de cada palabra…', 0.95);
  // dónde empieza la letra: con el reconocedor, la primera palabra reconocida; si no, donde empieza la voz
  let detectedStart = null;
  if (method === 'voz') {
    const first = parsed.units.findIndex((u, k) => unitTimes[k] && unitTimes[k].matched);
    if (first < 0) method = 'silabas';
  }
  const vocal = vocalOnset(pcm, 16000, segments); // donde empieza a sonar una voz (cualquier idioma)
  const map0 = buildTimeMap(parsed, unitTimes, segments, duration, method === 'voz' ? {} : { lyricStart: vocal });
  onStatus('Midiendo cada sílaba del audio…', 0.97);
  const nuclei = syllableNuclei(pcm, 16000);
  // inicio de la letra: con el reconocedor, lo que da su primera palabra oída (hacia atrás a tu ritmo); sin él, la voz.
  // Después lo afino al comienzo de sílaba más cercano que venga tras un silencio.
  detectedStart = method === 'voz' ? map0.start[0] : vocal;
  if (method === 'voz' && Math.abs(vocal - detectedStart) < 0.6) detectedStart = Math.min(detectedStart, vocal);
  const snap = nuclei.filter((x) => x.gap >= 0.25 && Math.abs(x.on - detectedStart) <= 0.4).sort((a, b) => Math.abs(a.on - detectedStart) - Math.abs(b.on - detectedStart))[0];
  if (snap) detectedStart = snap.on;
  // karaoke: cada sílaba con una vocal real del audio (rápido donde se canta rápido, lento donde se alarga)
  const kar = karaokeFrom(parsed, unitTimes, nuclei, { lyricStart: detectedStart, duration, forceStart: true });
  const map = kar || { start: map0.start };
  const matchedWords = new Set(); parsed.units.forEach((u, k) => { if (unitTimes[k] && unitTimes[k].matched) matchedWords.add(u.wi); });
  const coverage = parsed.words.length ? matchedWords.size / parsed.words.length : 0;
  onStatus('Listo', 1);
  return {
    start: Array.from(map.start, r3), end: map.end ? Array.from(map.end, r3) : null, confidence: Array.from(map0.confidence), duration, method, coverage,
    nuclei: nuclei.map((x) => [r2(x.t), r2(x.on), r2(Math.min(9, x.gap)), r2(x.end)]), karaoke: !!kar, sylMatch: kar ? +kar.matched.toFixed(2) : 0,
    segments, recognizedCount: recognized.length,
    unitTimes: unitTimes.map((u) => (u && u.matched ? { t: +u.t.toFixed(3), matched: true, sim: u.sim } : { matched: false })),
    lyricStart: +detectedStart.toFixed(3), autoStart: +detectedStart.toFixed(3), detectedStart, speak: parsed.speak, phonetic: parsed.phonetic,
  };
}

// Vuelve a calcular los tiempos con un inicio de la letra elegido a mano (sin volver a escuchar el audio).
export function rebuildGuideMap(parsed, gm, lyricStart) {
  const map0 = buildTimeMap(parsed, gm.unitTimes || [], gm.segments || [], gm.duration, { lyricStart });
  const nuclei = (gm.nuclei || []).map(([t, on, gap, end]) => ({ t, on, gap, end }));
  const kar = nuclei.length ? karaokeFrom(parsed, gm.unitTimes || [], nuclei, { lyricStart, duration: gm.duration, forceStart: true }) : null;
  const map = kar || map0;
  return { ...gm, start: Array.from(map.start, r3), end: kar ? Array.from(kar.end, r3) : null, confidence: Array.from(map0.confidence), lyricStart, karaoke: !!kar };
}

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

// Anclas seguras del reconocedor + emparejamiento de sílabas con las vocales del audio.
function karaokeFrom(parsed, unitTimes, nuclei, { lyricStart, duration, forceStart = false }) {
  const anchors = new Map();
  parsed.units.forEach((u, k) => { const r = unitTimes[k]; if (r && r.matched && (r.sim ?? 1) >= 0.75 && !anchors.has(u.wi) && (lyricStart == null || r.t >= lyricStart - 0.05)) anchors.set(u.wi, r.t); });
  try { return karaokeTimes(parsed.words, nuclei, { anchors, lyricStart, duration, forceStart }); } catch (e) { console.warn('karaoke', e); return null; }
}

// Reproductor de la guía: suena por la salida del equipo; solo entra al video si se pide.
export class GuidePlayer {
  constructor(ctx) {
    this.ctx = ctx; this.el = new Audio(); this.el.preload = 'auto'; this.el.preservesPitch = true;
    this.gain = ctx.createGain(); this.gain.gain.value = 0.9;
    this.mixGain = ctx.createGain(); this.mixGain.gain.value = 0;
    this.srcNode = null; this.url = null;
  }
  async load(blob) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob); this.el.src = this.url;
    await new Promise((res, rej) => { this.el.onloadedmetadata = res; this.el.onerror = () => rej(new Error('No se pudo reproducir el archivo.')); });
    if (!this.srcNode) {
      this.srcNode = this.ctx.createMediaElementSource(this.el);
      this.srcNode.connect(this.gain).connect(this.ctx.destination);
      this.srcNode.connect(this.mixGain);
    }
  }
  connectMix(dest) { this.mixGain.connect(dest); }
  setMixed(on) { this.mixGain.gain.value = on ? 0.6 : 0; }
  setVolume(v) { this.gain.gain.value = v; }
  get time() { return this.el.currentTime; }
  get duration() { return this.el.duration || 0; }
  seek(t) { this.el.currentTime = Math.max(0, t); }
  play() { return this.el.play(); }
  pause() { this.el.pause(); }
  get paused() { return this.el.paused; }
  set rate(r) { this.el.playbackRate = r; }
  get rate() { return this.el.playbackRate; }
}
