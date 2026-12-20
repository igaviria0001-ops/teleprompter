// Audio de guía: importar cualquier archivo con sonido, escucharlo sin grabarlo y sacar los tiempos de la letra.
import { Input, Output, Conversion, BlobSource, ALL_FORMATS, Mp4OutputFormat, BufferTarget, AudioBufferSink } from 'mediabunny';
import { speechSegments } from './audio.js';
import { alignOffline, buildTimeMap } from './align.js';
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
    const parts = []; let total = 0; let carry = 0;
    for await (const wb of sink.buffers()) {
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
    const pcm = new Float32Array(total); let o = 0; for (const p of parts) { pcm.set(p, o); o += p.length; }
    return pcm;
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
  if (await modelAvailable(parsed.lang)) {
    try {
      const model = await getModel(parsed.lang, (s) => onStatus(s, 0.24));
      onStatus('Escuchando la guía y comparándola con tu letra…', 0.26);
      recognized = await recognizeOffline(model, pcm, grammarFor(parsed), (p) => onStatus('Escuchando la guía y comparándola con tu letra…', 0.26 + p * 0.66));
      unitTimes = alignOffline(recognized, parsed.units, parsed.lang);
      method = 'voz';
    } catch (e) { console.warn('reconocimiento falló', e); }
  }
  onStatus('Calculando los tiempos de cada palabra…', 0.95);
  const map = buildTimeMap(parsed, unitTimes, segments, duration);
  const matchedWords = new Set(); parsed.units.forEach((u, k) => { if (unitTimes[k] && unitTimes[k].matched) matchedWords.add(u.wi); });
  const coverage = parsed.words.length ? matchedWords.size / parsed.words.length : 0;
  onStatus('Listo', 1);
  return {
    start: Array.from(map.start), confidence: Array.from(map.confidence), duration, method, coverage,
    segments, recognizedCount: recognized.length,
  };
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
