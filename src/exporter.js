// Exportación: MP4 normal con duración correcta, compresión a un peso, partes, solo audio, compartir.
import { onCancel, checkCancel, isCancelled } from './cancel.js';
import { Input, Output, Conversion, BlobSource, ALL_FORMATS, Mp4OutputFormat, StreamTarget, BufferTarget, AudioSampleSink, EncodedPacketSink, CanvasSink } from 'mediabunny';
import { newFile, getFile, removeFile, canWritable } from './storage.js';
import { ensureAac } from './recorder.js';

async function makeTarget(name) {
  if (await canWritable()) {
    const h = await newFile(name);
    const w = await h.createWritable();
    return { target: new StreamTarget(w, { chunked: true, chunkSize: 4 * 1024 * 1024 }), name, opfs: true };
  }
  return { target: new BufferTarget(), name, opfs: false };
}
async function readTarget(t, type = 'video/mp4') {
  if (t.opfs) return getFile(t.name);
  return new File([t.target.buffer], t.name, { type });
}

// Ejecuta una conversión con progreso. Devuelve el File resultante.
// shift: segundos que se mueve el audio (negativo = antes). Sirve para poner la voz en su sitio frente a la boca.
export function audioShiftProcess(shift) {
  return (sample) => {
    const t = sample.timestamp + shift;
    if (t < 0) { sample.close(); return null; }
    sample.setTimestamp(t);
    return sample;
  };
}

async function run(inputFile, outName, opts, onProgress, { audioOnly = false } = {}) {
  try { return await runOnce(inputFile, outName, opts, onProgress, { audioOnly }); }
  catch (e) {
    // el decodificador o codificador del teléfono se cayó (pasa al salir de la app): repito por software
    if (isCancelled(e) || audioOnly || (opts.video && opts.video.discard)) throw e;
    console.warn('conversión falló, repito por software', e);
    return runOnce(inputFile, outName, { ...opts, video: { ...(opts.video || {}), hardwareAcceleration: 'prefer-software' } }, onProgress, { audioOnly });
  }
}

async function runOnce(inputFile, outName, opts, onProgress, { audioOnly = false } = {}) {
  await ensureAac();
  const input = new Input({ source: new BlobSource(inputFile), formats: ALL_FORMATS });
  const t = await makeTarget(outName);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: t.opfs ? 'reserve' : 'in-memory' }), target: t.target });
  const conv = await Conversion.init({ input, output, showWarnings: false, ...opts });
  if (!conv.isValid) throw new Error('No se pudo convertir: ' + conv.discardedTracks.map((d) => d.reason).join(', '));
  if (onProgress) conv.onProgress = (p) => onProgress(p);
  const off = onCancel(() => conv.cancel());
  try { await conv.execute(); }
  catch (e) { if (t.opfs) removeFile(t.name).catch(() => {}); throw e; }
  finally { off(); }
  return readTarget(t, audioOnly ? 'audio/mp4' : 'video/mp4');
}

export async function probe(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const duration = await input.computeDuration();
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  const out = { duration, size: file.size, video: null, audio: null };
  if (v) out.video = { codec: v.codec, width: v.displayWidth, height: v.displayHeight };
  if (a) out.audio = { codec: a.codec, sampleRate: a.sampleRate, channels: a.numberOfChannels };
  return out;
}

// De la grabación cruda (fragmentada o WebM) a un MP4 normal con la cabecera al principio.
export async function finalizeTake(raw, finalName, { trim, onProgress, avShift = 0 } = {}) {
  const file = raw.blob || await getFile(raw.rawName);
  const opts = { video: { codec: 'avc' }, audio: { codec: 'aac', bitrate: 128000 } };
  if (Math.abs(avShift) >= 0.01) Object.assign(opts.audio, { process: audioShiftProcess(avShift), forceTranscode: true });
  // Al empezar a grabar, el codificador del teléfono tarda en arrancar y se pierden cuadros: queda un hueco
  // y la imagen se ve congelada al inicio. Empiezo el video después de ese hueco.
  const clean = await cleanStart(file, { freeze: true }).catch(() => 0);
  if (clean > 0) {
    const info = await probe(file);
    if (!trim) trim = { start: 0, end: info.duration };
    trim = { start: Math.max(trim.start, clean), end: trim.end };
  }
  if (trim && trim.end > trim.start + 0.5) opts.trim = trim;
  const out = await run(file, finalName, opts, onProgress);
  const info = await probe(out);
  if (raw.rawName) await removeFile(raw.rawName);
  return { file: out, info };
}

// Reparar un video ya existente (p. ej. los que muestran 0:04): reordenar sin recodificar si se puede.
export async function repairVideo(file, onProgress) {
  const base = file.name.replace(/\.[^.]+$/, '');
  const out = await run(file, `${base} (reparado).mp4`, { video: { codec: 'avc' }, audio: { codec: 'aac', bitrate: 128000 } }, onProgress);
  return { file: out, info: await probe(out) };
}

function pickHeight(vbr, srcW, srcH, fps) {
  const ladder = [srcH, 1080, 720, 540, 480, 360].filter((h, i, a) => h <= srcH && a.indexOf(h) === i).sort((a, b) => b - a);
  for (const h of ladder) {
    const w = Math.round((srcW * h) / srcH);
    const bpp = vbr / (w * h * fps);
    if (bpp >= 0.055) return h;
  }
  return ladder[ladder.length - 1] || 360;
}

// Comprimir para que pese como máximo `mb` megabytes.
export async function compressToSize(file, mb, onProgress, onNote = () => {}) {
  const info = await probe(file);
  const dur = info.duration;
  const targetBits = mb * 1e6 * 8 * 0.955; // margen para el contenedor
  let abr = targetBits / dur > 900e3 ? 128000 : targetBits / dur > 400e3 ? 96000 : 64000;
  let vbr = targetBits / dur - abr;
  if (vbr < 120e3) throw new Error(`Con ${mb} MB este video quedaría ilegible. Prueba con más peso o divídelo en partes.`);
  const srcW = info.video?.width || 1280, srcH = info.video?.height || 720;
  for (let attempt = 0; attempt < 3; attempt++) {
    const h = pickHeight(vbr, srcW, srcH, 30);
    onNote(`Probando ${h}p a ${(vbr / 1e6).toFixed(2)} Mbps…`);
    const name = `${file.name.replace(/(\s\(\d+ MB\))?\.[^.]+$/, '')} (${mb} MB).mp4`;
    const out = await run(file, name, {
      video: { codec: 'avc', height: h < srcH ? h : undefined, bitrate: Math.round(vbr), bitrateMode: 'constant', forceTranscode: true, keyFrameInterval: 4 },
      audio: { codec: 'aac', bitrate: abr, forceTranscode: abr < 128000 },
    }, (p) => onProgress && onProgress((attempt + p) / (attempt + 1)));
    if (out.size <= mb * 1e6) return { file: out, info: await probe(out) };
    const ratio = (mb * 1e6) / out.size;
    vbr = vbr * ratio * 0.95;
    if (attempt === 1) abr = Math.min(abr, 64000);
  }
  throw new Error('No logré bajarlo a ese peso sin dañar la imagen. Prueba dividirlo en partes.');
}

// Calidad por nombre: alta / equilibrada / ligera
export async function exportPreset(file, preset, onProgress) {
  const P = { alta: { h: 1080, vbr: 8e6 }, equilibrada: { h: 1080, vbr: 5e6 }, ligera: { h: 720, vbr: 2.5e6 } }[preset];
  const info = await probe(file);
  const srcH = info.video?.height || 1080;
  const name = `${file.name.replace(/\.[^.]+$/, '')} (${preset}).mp4`;
  const out = await run(file, name, { video: { codec: 'avc', height: P.h < srcH ? P.h : undefined, bitrate: P.vbr, forceTranscode: true }, audio: { codec: 'aac', bitrate: 128000 } }, onProgress);
  return { file: out, info: await probe(out) };
}

// Dividir en partes que no pasen `mb` megabytes (o `maxSeconds`), sin recodificar. Si una parte se pasa, divide más fino.
export async function splitParts(file, { mb, maxSeconds }, onProgress) {
  const info = await probe(file);
  let n = 1;
  if (mb) n = Math.max(n, Math.ceil((file.size * 1.06) / (mb * 1e6)));
  if (maxSeconds) n = Math.max(n, Math.ceil(info.duration / maxSeconds));
  for (let round = 0; round < 4; round++) {
    const seg = info.duration / n;
    const parts = [];
    let tooBig = false;
    for (let k = 0; k < n; k++) {
      const start = k * seg, end = Math.min(info.duration, (k + 1) * seg);
      const name = `${file.name.replace(/\.[^.]+$/, '')} (parte ${k + 1} de ${n}).mp4`;
      const out = await run(file, name, { trim: { start, end } }, (p) => onProgress && onProgress(Math.min(0.99, (k + p) / n)));
      parts.push(out);
      if (mb && out.size > mb * 1e6) { tooBig = true; break; }
    }
    if (!tooBig) return parts;
    n = Math.ceil(n * 1.35) + 1;
  }
  throw new Error('No logré partes de ese peso. Prueba con más MB por parte o comprime primero.');
}

export async function audioOnly(file, onProgress) {
  const name = `${file.name.replace(/\.[^.]+$/, '')} (audio).m4a`;
  return run(file, name, { video: { discard: true }, audio: { codec: 'aac', bitrate: 160000 } }, onProgress, { audioOnly: true });
}

// Guardar o compartir. En el celular abre el menú del sistema (WhatsApp, Galería, Drive…).
export async function shareOrDownload(file, { preferShare = true } = {}) {
  const f = file instanceof File ? file : new File([file], 'video.mp4', { type: 'video/mp4' });
  if (preferShare && navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title: f.name }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'cancelled'; }
  }
  if (window.showSaveFilePicker && !/Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: f.name, types: [{ description: 'Video', accept: { [f.type || 'video/mp4']: ['.' + (f.name.split('.').pop() || 'mp4')] } }] });
      const w = await h.createWritable(); await w.write(f); await w.close(); return 'saved';
    } catch (e) { if (e.name === 'AbortError') return 'cancelled'; }
  }
  const url = URL.createObjectURL(f);
  const a = document.createElement('a'); a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'downloaded';
}

export function fmtSize(b) {
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}

// Energía del audio cada 10 ms en el tiempo de presentación del archivo (para medir la sincronía con la boca).
export async function audioEnvelope(file, hop = 0.01) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const at = await input.getPrimaryAudioTrack();
  if (!at) return null;
  const sink = new AudioSampleSink(at);
  const env = []; let t0 = null;
  for await (const s of sink.samples()) {
    checkCancel();
    const sr = s.sampleRate, n = s.numberOfFrames;
    const buf = new Float32Array(n); s.copyTo(buf, { planeIndex: 0, format: 'f32-planar' });
    if (t0 === null) t0 = s.timestamp;
    for (let i = 0; i < n; i++) {
      const k = Math.floor((s.timestamp + i / sr) / hop);
      if (k < 0) continue;
      env[k] = (env[k] || 0) + buf[i] * buf[i];
    }
    s.close();
  }
  for (let k = 0; k < env.length; k++) env[k] = Math.sqrt((env[k] || 0) / (hop * 48000));
  return { hop, env, start: t0 };
}

// Primer instante desde el que la imagen avanza bien.
// · Huecos: el codificador del teléfono tarda en arrancar y se pierden cuadros.
// · Saltos: la cámara arranca a pocos cuadros por segundo y la imagen queda quieta y salta (se ve "cortado").
// Solo mira los primeros segundos y nunca recorta más de 4 s.
export async function cleanStart(file, { freeze = false } = {}) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt) return 0;
  const sink = new EncodedPacketSink(vt);
  const ts = [];
  for await (const p of sink.packets(undefined, undefined, { metadataOnly: true })) { ts.push(p.timestamp); if (p.timestamp > 9) break; }
  ts.sort((a, b) => a - b);
  const first = ts[0] ?? 0;
  let start = first;
  // un hueco solo cuenta al arrancar (primeros 1,5 s): uno suelto más adelante es un tropiezo y no vale cortar todo lo anterior
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] > 0.25 && ts[i - 1] - first < 1.5) start = ts[i];
  if (freeze) {
    // grabación con cuadros reales (sin repetir): al arrancar, la cámara da menos cuadros por segundo que después.
    // Solo cuenta si el arranque es claramente más lento que lo normal de ese mismo video (con poca luz todo va más lento).
    const late = []; for (let i = 1; i < ts.length; i++) if (ts[i] - first > 4.5) late.push(ts[i] - ts[i - 1]);
    late.sort((a, b) => a - b);
    const steady = late.length > 20 ? late[Math.floor(late.length / 2)] : null;
    if (steady) {
      const lim = Math.max(0.05, steady * 1.8);
      let iEnd = ts.findIndex((t) => t - first > 4.5); if (iEnd < 0) iEnd = ts.length;
      for (let i = Math.min(ts.length - 11, iEnd); i >= 0; i--) {
        if ((ts[i + 10] - ts[i]) / 10 > lim) { start = Math.max(start, ts[i + 10]); break; }
      }
    }
  }
  if (freeze) {
    try {
      const cs = new CanvasSink(vt, { width: 48, height: Math.max(2, Math.round((48 * vt.displayHeight) / vt.displayWidth / 2) * 2), fit: 'fill', poolSize: 2 });
      let prev = null; const dup = [], tt = [];
      for await (const wc of cs.canvases(first, first + 9)) {
        const ctx = wc.canvas.getContext('2d'); const d = ctx.getImageData(0, 0, wc.canvas.width, wc.canvas.height).data;
        const g = new Float32Array(d.length / 4); for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
        if (prev) { let s2 = 0; for (let i = 0; i < g.length; i++) s2 += Math.abs(g[i] - prev[i]); s2 /= g.length; dup.push(s2 < 0.35 ? 1 : 0); tt.push(wc.timestamp); }
        prev = g;
      }
      // la imagen va fluida desde el primer cuadro a partir del cual, en cada medio segundo, no hay muchos más
      // cuadros repetidos que lo normal de este video (después de los primeros segundos)
      const win = 15; let lastFreezeEnd = null;
      const lateIdx = tt.findIndex((t) => t - first > 4.5);
      let base = 0.15;
      if (lateIdx > 0 && dup.length - lateIdx > 20) { let c = 0; for (let k = lateIdx; k < dup.length; k++) c += dup[k]; base = c / (dup.length - lateIdx); }
      const thrDup = Math.max(0.34, base + 0.25);
      const lastI = lateIdx > 0 ? Math.min(dup.length - win, lateIdx) : dup.length - win;
      for (let i = lastI; i >= 0; i--) {
        let c = 0; for (let k = i; k < i + win; k++) c += dup[k];
        if (c / win > thrDup) { lastFreezeEnd = tt[Math.min(tt.length - 1, i + win)]; break; }
      }
      if (lastFreezeEnd != null && lastFreezeEnd - first < 4.5) start = Math.max(start, lastFreezeEnd);
    } catch (e) { /* si no se puede mirar, sigo solo con los huecos */ }
  }
  // nunca cortar tu voz: el inicio limpio queda antes de que empieces a hablar
  try {
    const on = await speechOnset(input, first + 6);
    if (on != null) start = Math.min(start, Math.max(first, on - 0.15));
  } catch (e) { /* sin audio: no hay voz que proteger */ }
  return start > first + 0.02 ? start : 0;
}

// Cuándo empieza a sonar la voz (primer momento claramente por encima del ruido), en los primeros segundos.
async function speechOnset(input, until) {
  const at = await input.getPrimaryAudioTrack(); if (!at) return null;
  const sink = new AudioSampleSink(at); const blocks = []; const hop = 0.05;
  for await (const smp of sink.samples(undefined, until)) {
    const n = smp.numberOfFrames, sr = smp.sampleRate; const buf = new Float32Array(n);
    smp.copyTo(buf, { planeIndex: 0, format: 'f32-planar' });
    for (let i = 0; i < n; i++) { const k = Math.floor((smp.timestamp + i / sr) / hop); if (k < 0) continue; blocks[k] = (blocks[k] || 0) + buf[i] * buf[i]; }
    smp.close();
  }
  const rms = Array.from(blocks, (v) => Math.sqrt((v || 0) / (hop * 48000)));
  if (!rms.length) return null;
  const sorted = rms.slice().sort((a, b) => a - b); const noise = sorted[Math.floor(sorted.length * 0.2)] || 0.001;
  const thr = Math.max(0.015, noise * 5);
  for (let k = 0; k + 2 < rms.length; k++) if (rms[k] > thr && rms[k + 1] > thr * 0.7 && rms[k + 2] > thr * 0.7) return k * hop;
  return null;
}

// Mueve el audio frente a la imagen (sin tocar la imagen) y crea un archivo nuevo.
export async function shiftAudio(file, shift, outName, onProgress, { fixStart = false } = {}) {
  const cs = await cleanStart(file, { freeze: fixStart }).catch(() => 0);
  const out = await run(file, outName, { ...(cs > 0 ? { trim: { start: cs } } : {}), video: { codec: 'avc' }, audio: { codec: 'aac', bitrate: 128000, process: audioShiftProcess(shift), forceTranscode: true } }, onProgress);
  return { file: out, info: await probe(out) };
}
