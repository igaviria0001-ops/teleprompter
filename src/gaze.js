// Corrección de mirada: MediaPipe ubica iris y párpados; WebGL mueve solo el iris (y un poco el párpado) hacia la cámara.
import { onCancel, checkCancel, isCancelled } from './cancel.js';
import { Input, Output, Conversion, BlobSource, ALL_FORMATS, Mp4OutputFormat, StreamTarget, BufferTarget, CanvasSink, VideoSample, VideoSampleSource, AudioSampleSource, AudioSampleSink, EncodedAudioPacketSource, EncodedPacketSink } from 'mediabunny';
import { newFile, getFile, canWritable, removeFile } from './storage.js';
import { ensureAac } from './recorder.js';
import { cleanStart } from './exporter.js';

const GOOGLE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const lmCache = {};
// delegate: 'GPU' (rápido) o 'CPU' (más lento pero funciona en todos los equipos)
export async function loadLandmarker(onStatus = () => {}, delegate = 'GPU') {
  if (typeof onStatus === 'string') { delegate = onStatus; onStatus = () => {}; }
  if (lmCache[delegate]) return lmCache[delegate];
  lmCache[delegate] = (async () => {
    onStatus('Cargando el detector de rostro…');
    const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/', location.href).href);
    let modelAssetPath = 'models/face_landmarker.task';
    try { const r = await fetch(modelAssetPath, { method: 'HEAD' }); if (!r.ok) modelAssetPath = GOOGLE_MODEL; } catch { modelAssetPath = GOOGLE_MODEL; }
    const opts = (d) => ({ baseOptions: { modelAssetPath, delegate: d }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false, minFaceDetectionConfidence: 0.4, minTrackingConfidence: 0.4 });
    if (delegate === 'CPU') return FaceLandmarker.createFromOptions(fileset, opts('CPU'));
    try { return await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch (e) { console.warn('GPU no disponible, uso CPU', e); return FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
  })();
  try { return await lmCache[delegate]; } catch (e) { delete lmCache[delegate]; throw e; }
}
// marca de tiempo siempre creciente por detector (MediaPipe la exige en modo video)
const tsState = new WeakMap();
function nextTs(lm, t) { const last = tsState.get(lm) ?? -1; const ts = Math.max(last + 1, Math.round(t * 1000)); tsState.set(lm, ts); return ts; }

// Busca la cara cuadro por cuadro con el método que funcione en este equipo.
// En algunos celulares el detector con GPU no lee bien los cuadros del video y no encuentra nada:
// entonces pruebo pasándole la imagen como píxeles y, si tampoco, con el procesador (CPU).
export const ANALYSIS_VERSION = 3; // 3: reloj del detector corregido (antes los ojos iban 1-2 cuadros tarde al mover la cabeza)
export async function detectFrames(file, { longSide = 720, maxSec = Infinity, onProgress = () => {}, timestamps = null, onFrame = null, onReset = null, shouldStop = null } = {}) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const dur = await input.computeDuration();
  const W = track.displayWidth, H = track.displayHeight;
  const sc = Math.min(1, longSide / Math.max(W, H));
  const aw = Math.max(2, Math.round((W * sc) / 2) * 2), ah = Math.max(2, Math.round((H * sc) / 2) * 2);
  const end = Math.min(dur, maxSec);
  const modes = [{ d: 'GPU', px: false }, { d: 'GPU', px: false, fresh: true }, { d: 'GPU', px: true, fresh: true }, { d: 'CPU', px: false }];
  for (let mi = 0; mi < modes.length; mi++) {
    const mode = modes[mi];
    if (mode.fresh) { try { (await lmCache.GPU)?.close?.(); } catch (e) { /* nada */ } delete lmCache.GPU; } // detector nuevo, por si el anterior quedó trabado
    let lm; try { lm = await loadLandmarker(mode.d); } catch (e) { continue; }
    const frames = []; let found = 0, tried = 0, retry = false;
    if (onReset && mi > 0) onReset();
    let lastT = -Infinity, fails = 0, decHw = 'no-preference';
    // cada pasada lleva su propio reloj para el detector (siempre 1 ms por ms de video), aunque el detector se haya usado antes
    const tBase = ((tsState.get(lm) ?? -1) + 1000) / 1000;
    for (;;) {
    const sink = new CanvasSink(track, { width: aw, height: ah, fit: 'fill', poolSize: 2, decoderOptions: { hardwareAcceleration: decHw } });
    try {
    const iter = timestamps ? sink.canvasesAtTimestamps(timestamps.filter((t) => t > lastT + 1e-4 && t <= end)) : sink.canvases(Number.isFinite(lastT) ? lastT : undefined, end);
    for await (const wc of iter) {
      if (!wc) continue;
      checkCancel();
      if (shouldStop && shouldStop()) { const e = new Error('Cancelado (análisis de fondo)'); e.name = 'Cancelled'; throw e; }
      if (wc.timestamp <= lastT + 1e-4) continue;
      lastT = wc.timestamp;
      let m = null;
      try {
        let src = wc.canvas;
        if (mode.px) src = wc.canvas.getContext('2d').getImageData(0, 0, aw, ah);
        let r;
        try { r = lm.detectForVideo(src, nextTs(lm, tBase + wc.timestamp)); }
        catch (e) { // la marca de tiempo quedó por detrás de un uso anterior del detector: la adelanto y reintento
          tsState.set(lm, Math.max(tsState.get(lm) ?? 0, Date.now())); r = lm.detectForVideo(src, nextTs(lm, 0)); }
        m = measure(r, aw, ah);
      } catch (e) { m = null; }
      const fr = { t: wc.timestamp, m }; frames.push(fr); tried++; if (m) found++;
      if (onFrame) onFrame(fr);
      onProgress(Math.min(0.99, wc.timestamp / (end || 1)));
      // a los 45 cuadros sin una sola cara, este método no sirve en este equipo
      if (tried === 45 && found === 0 && mi < modes.length - 1) { retry = true; break; }
    }
    break;
    } catch (e) {
      // se cayó el decodificador (pasa al salir de la app): sigo desde el último cuadro, por software si hace falta
      if (isCancelled(e)) throw e;
      fails++; if (fails > 8) throw e;
      console.warn('decodificador caído, reanudo', e);
      if (fails >= 2 || document.visibilityState === 'hidden') decHw = 'prefer-software';
      await new Promise((r) => setTimeout(r, 250 * fails));
    }
    }
    if (retry) continue;
    if (found / Math.max(1, tried) < 0.3 && mi < modes.length - 1) continue;
    return { v: ANALYSIS_VERSION, frames, W, H, aw, ah, duration: dur, method: mode.d + (mode.px ? '-px' : '') };
  }
  throw new Error('No pude encontrar tu cara en el video. Revisa que se vea de frente y con luz.');
}

import { measure } from './face.js';
export { measure };

// Combina los dos ojos en una sola mirada (promedio de desplazamientos normalizados).
function gazeOf(m) { return { x: (m.eyes[0].iris.x + m.eyes[1].iris.x) / 2, y: (m.eyes[0].iris.y + m.eyes[1].iris.y) / 2 }; }

// ---------- Calibración en vivo (durante la cuenta regresiva) ----------
export class LiveCalibrator {
  constructor(lm, video) { this.lm = lm; this.video = video; this.samples = { cam: [], text: [] }; this.phase = null; this.raf = 0; this.lastT = -1; }
  start() {
    const tick = () => {
      if (this.phase && this.video.readyState >= 2) {
        const t = performance.now();
        if (t - this.lastT > 50) {
          this.lastT = t;
          try {
            const r = this.lm.detectForVideo(this.video, nextTs(this.lm, t / 1000));
            const m = measure(r, this.video.videoWidth, this.video.videoHeight);
            if (m && Math.max(m.eyes[0].blink, m.eyes[1].blink) < 0.35) {
              this.samples[this.phase].push({ g: gazeOf(m), head: m.head });
              // candidatos a "ojos de referencia" (modo HD): unos cuantos cuadros mirando al lente
              if (this.phase === 'cam' && this.samples.cam.length > 3 && (!this.lastDonorT || t - this.lastDonorT > 180) && (this.donors || (this.donors = [])).length < 8) {
                this.lastDonorT = t;
                createImageBitmap(this.video).then((image) => this.donors.push({ image, m })).catch(() => {});
              }
            }
          } catch (e) { /* cuadro no listo */ }
        }
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  setPhase(p) { this.phase = p; }
  stop() {
    cancelAnimationFrame(this.raf); this.phase = null;
    const med = (arr, f) => { const v = arr.map(f).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
    const { cam, text } = this.samples;
    if (cam.length < 5) return null;
    const camG = { x: med(cam, (s) => s.g.x), y: med(cam, (s) => s.g.y) };
    const ds = (this.donors || []).slice().sort((a, b) => donorScore(b.m, camG) - donorScore(a.m, camG));
    this.donor = ds[0] || null;
    ds.slice(1).forEach((d) => d.image.close && d.image.close());
    return {
      cam: { x: med(cam, (s) => s.g.x), y: med(cam, (s) => s.g.y) },
      text: text.length >= 3 ? { x: med(text, (s) => s.g.x), y: med(text, (s) => s.g.y) } : null,
      head: { x: med(cam, (s) => s.head.x), y: med(cam, (s) => s.head.y) },
      n: cam.length + text.length,
    };
  }
}

// ---------- Análisis del video ----------
export async function __lmForTest() { return loadLandmarker(); }
export async function analyzeVideo(file, onProgress = () => {}, { shouldStop = null } = {}) {
  return detectFrames(file, { longSide: 720, onProgress, shouldStop });
}

// Filtro de fase cero (adelante y atrás): quita el temblor sin retraso.
function zeroPhase(arr, alpha) {
  const n = arr.length; const f = new Float64Array(n), b = new Float64Array(n);
  let v = arr[0]; for (let i = 0; i < n; i++) { v = v + alpha * (arr[i] - v); f[i] = v; }
  v = f[n - 1]; for (let i = n - 1; i >= 0; i--) { v = v + alpha * (f[i] - v); b[i] = v; }
  return b;
}

// Plan de corrección por cuadro. opts: {strength 0..1, naturalness 0..0.4, calib, heightOffset}
// Naturalidad automática: cuánto movimiento real de los ojos se conserva, medido en grados de giro del ojo.
// La gente nota que alguien desvía la mirada a partir de ~1° (y lo nota menos si la desviación es hacia abajo);
// los micromovimientos naturales de un ojo que mira fijo son de menos de 0,5°. Busco que lo que quede de la lectura
// no pase de 0,6° (el 99% del tiempo): por debajo de lo que se nota (~1°), y con movimiento real de sobra para que nunca se vea falso.
const EYE_DEG = (30 / 12) * 57.3; // 1 ancho de ojo (≈30 mm) de corrimiento del iris ≈ 143° sobre un globo de 12 mm de radio (para ángulos chicos)
const AUTO_TARGET_DEG = 0.6;
export function planCorrection(an, opts = {}) {
  if (opts.naturalness != null && opts.naturalness !== 'auto') return { ...planOnce(an, opts), naturalness: opts.naturalness };
  const probe = 0.2;
  const P0 = planOnce(an, { ...opts, naturalness: probe });
  const res = [];
  an.frames.forEach((f, i) => {
    const p = P0.plan[i]; if (!f.m || !p || p.w < 0.95) return;
    const g = gazeOf(f.m);
    res.push(Math.hypot(g.x + p.dx - P0.camC.x, (g.y + p.dy - P0.camC.y) * 0.8) * EYE_DEG);
  });
  if (res.length < 30) return { ...P0, naturalness: probe };
  res.sort((a, b) => a - b);
  const p99 = res[Math.floor((res.length - 1) * 0.99)] || AUTO_TARGET_DEG;
  const k = Math.max(0.06, Math.min(0.28, probe * (AUTO_TARGET_DEG / Math.max(0.05, p99))));
  return { ...planOnce(an, { ...opts, naturalness: k }), naturalness: k, residualDeg: +(p99 * k / probe).toFixed(2) };
}

function planOnce(an, opts) {
  const F = an.frames; const n = F.length;
  const valid = F.map((f) => !!f.m);
  const fill = (get) => {
    const out = new Float64Array(n); let last = null, firstVal = null;
    for (let i = 0; i < n; i++) { if (valid[i]) { last = get(F[i].m); if (firstVal == null) firstVal = last; } out[i] = last ?? NaN; }
    for (let i = 0; i < n && Number.isNaN(out[i]); i++) out[i] = firstVal ?? 0;
    return out;
  };
  const gx = fill((m) => gazeOf(m).x), gy = fill((m) => gazeOf(m).y);
  const blink = fill((m) => Math.max(m.eyes[0].blink, m.eyes[1].blink));
  const open = fill((m) => (m.eyes[0].down - m.eyes[0].up + m.eyes[1].down - m.eyes[1].up) / 2);
  const hx = fill((m) => m.head.x), hy = fill((m) => m.head.y);
  // mirada suave (para los barridos de lectura) y residuo rápido (micromovimientos)
  const sx = zeroPhase(gx, 0.35), sy = zeroPhase(gy, 0.35);
  const lx = zeroPhase(gx, 0.04), ly = zeroPhase(gy, 0.04);
  // al leer hacia abajo los párpados bajan y el modelo lo confunde con medio parpadeo: comparo con lo normal de esta persona
  const medAll = (a) => { const v = Array.from(a).filter((_, i) => valid[i]).sort((p, q) => p - q); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const ST = opts.stats || null; // estadísticas de todo el video (sacadas de un vistazo rápido) cuando se planea por tramos
  const blinkBase = ST ? ST.blinkBase : medAll(blink), openBase = ST ? ST.openBase : Math.max(0.05, medAll(open));
  const closed = (i) => Math.max(clamp01((blink[i] - blinkBase - 0.06) / 0.12), clamp01((0.88 - open[i] / openBase) / 0.18));
  const med = (a) => { const v = Array.from(a).filter((_, i) => valid[i] && closed(i) < 0.5).sort((p, q) => p - q); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const textC = ST ? ST.textC : opts.calib && opts.calib.text ? opts.calib.text : { x: med(gx), y: med(gy) };
  let camC = ST ? ST.camC : opts.calib && opts.calib.cam ? opts.calib.cam : { x: textC.x, y: textC.y - 0.07 };
  if (!ST) camC = { x: camC.x, y: camC.y + (opts.heightOffset || 0) };
  const headBase = ST ? ST.headBase : opts.calib && opts.calib.head ? opts.calib.head : { x: med(hx), y: med(hy) };
  // dispersión normal de lectura (para reconocer miradas a propósito)
  const spreadX = ST ? ST.spreadX : Math.max(0.03, quant(Array.from(gx).map((v) => Math.abs(v - textC.x)), 0.9));
  const spreadY = ST ? ST.spreadY : Math.max(0.025, quant(Array.from(gy).map((v) => Math.abs(v - textC.y)), 0.9));
  const k = opts.naturalness ?? 0.12, S = opts.strength ?? 1;
  // rapidez del ojo en la imagen (anchos de ojo por segundo); miro un poco antes y después para bajar la corrección
  // antes de que empiece el movimiento y no subirla hasta que termine
  const cxs = fill((m) => (m.eyes[0].cx + m.eyes[1].cx) / 2), cys = fill((m) => (m.eyes[0].cy + m.eyes[1].cy) / 2);
  const ews = fill((m) => Math.max(1, (m.eyes[0].width + m.eyes[1].width) / 2));
  const spd = new Float64Array(n);
  for (let i = 1; i < n; i++) spd[i] = Math.hypot(cxs[i] - cxs[i - 1], cys[i] - cys[i - 1]) / ews[i] / Math.max(0.01, F[i].t - F[i - 1].t);
  const MV_LO = 2.5, MV_HI = 7, MV_FLOOR = 0.4;
  const motion = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let mx = 0; for (let j = Math.max(1, i - 3); j <= Math.min(n - 1, i + 4); j++) mx = Math.max(mx, spd[j]);
    motion[i] = MV_FLOOR + (1 - MV_FLOOR) * clamp01((MV_HI - mx) / (MV_HI - MV_LO));
  }
  const out = new Array(n);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const dt = i ? Math.max(0.01, F[i].t - F[i - 1].t) : 0.033;
    let want = valid[i] ? 1 : 0;
    // parpadeo: no tocar el párpado cerrado
    want *= 1 - closed(i);
    // cabeza girada: apagar suave entre 0.12 y 0.22 (aprox. 15° a 27°)
    const hd = Math.max(Math.abs(hx[i] - headBase.x) / 1.0, Math.abs(hy[i] - headBase.y) / 0.8);
    want *= clamp01((0.22 - hd) / 0.1);
    // mirada lejos del texto (a propósito): apagar
    const off = Math.max(Math.abs(sx[i] - textC.x) / (spreadX * 2.2), Math.abs(sy[i] - textC.y) / (spreadY * 2.2));
    want *= clamp01((1.6 - off) / 0.6);
    want *= motion[i];
    // velocidad parecida al ojo: ~200 ms para encender o apagar
    const rate = dt / (want < w ? 0.06 : 0.2); w += Math.max(-rate, Math.min(rate, want - w)); // se apaga rápido (parpadeo), vuelve suave
    if (!valid[i]) { out[i] = null; continue; }
    // objetivo: la cámara + una fracción de la lectura lenta + micromovimientos reales atenuados
    // los saltitos de lectura son justo lo que delata que lees: solo dejo una pizca, según la naturalidad elegida
    const mic = 0.5 * k;
    const tx = camC.x + k * (lx[i] - textC.x) + mic * (gx[i] - sx[i]);
    const ty = camC.y + k * (ly[i] - textC.y) + mic * (gy[i] - sy[i]);
    let dx = (tx - gx[i]) * S * w, dy = (ty - gy[i]) * S * w;
    const m = F[i].m;
    const irisR = (m.eyes[0].irisR + m.eyes[1].irisR) / 2;
    const lim = irisR * 0.85; const mag = Math.hypot(dx, dy);
    if (mag > lim) { dx *= lim / mag; dy *= lim / mag; }
    const cl = (v) => Math.max(-0.01, Math.min(0.01, v));
    out[i] = { t: F[i].t, dx, dy, w, hd: opts.hd ? 1 : 0, mx: cl(mic * (gx[i] - sx[i])), my: cl(mic * (gy[i] - sy[i])) };
  }
  return { plan: out, camC, textC, coverage: valid.filter(Boolean).length / Math.max(1, n), stats: { blinkBase, openBase, textC, camC, headBase, spreadX, spreadY } };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function quant(arr, q) { const v = arr.slice().sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) * q)] : 0; }

// ---------- Render con WebGL ----------
// Dos modos que se combinan por ojo:
//  · Iris: mueve el iris dentro de la abertura del ojo (sirve sin referencia).
//  · HD: pone tus propios ojos mirando a la cámara (de la calibración o de un cuadro donde mirabas al lente),
//    alineados con las esquinas del ojo de cada cuadro, con el color y la luz igualados al cuadro.
const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x*0.5+0.5, 0.5-p.y*0.5); gl_Position = vec4(p,0.,1.); }`;
const FS = `precision highp float; varying vec2 uv; uniform sampler2D tex; uniform sampler2D don; uniform vec2 res; uniform vec2 dres;
uniform vec4 eA[2]; // cx, cy, ax, ay (centro y eje en píxeles)
uniform vec4 eB[2]; // width, up, down, irisR (normalizados por ancho)
uniform vec4 eC[2]; // irisX, irisY (normalizado), dx, dy (normalizado)
uniform vec4 dA[2]; // ojo de referencia: cx, cy, ax, ay
uniform vec4 dB[2]; // ojo de referencia: width, up, down, peso HD (0..1)
uniform vec4 dC[2]; // desplazamiento fino (micromovimientos), en anchos de ojo
uniform vec4 dI[2]; // iris de la referencia: x, y, radio (normalizados por ancho)
vec2 toEye(vec2 p, vec4 A, float W){ vec2 ax = A.zw; vec2 ny = vec2(-ax.y, ax.x); return vec2(dot(p - A.xy, ax), dot(p - A.xy, ny)) / W; }
vec2 fromEye(vec2 q, vec4 A, float W){ vec2 ax = A.zw; vec2 ny = vec2(-ax.y, ax.x); return A.xy + (q.x * ax + q.y * ny) * W; }
vec3 T(vec2 q, vec4 A, float W){ return texture2D(tex, fromEye(q, A, W) / res).rgb; }
vec3 Dn(vec2 q, vec4 A, float W){ return texture2D(don, fromEye(q, A, W) / dres).rgb; }
float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
void main(){
  vec2 p = uv * res; vec2 off = vec2(0.);
  float ew = 0.; vec3 ec = vec3(0.);
  float hdw = 0.; vec3 hdc = vec3(0.);
  for (int k = 0; k < 2; k++) {
    float W = eB[k].x;
    if (W < 1.) continue;
    vec2 ax = eA[k].zw; vec2 ny = vec2(-ax.y, ax.x);
    vec2 q = toEye(p, eA[k], W);
    float up = eB[k].y, dn = eB[k].z, R = max(0.08, eB[k].w);
    vec2 src = eC[k].xy, d = eC[k].zw;
    // ---- modo iris: muevo el iris entero, relleno con blanco del ojo lo que deja libre y lo recorto con los párpados ----
    if (length(d) > 0.0005) {
      float px = clamp(1. - 4. * q.x * q.x, 0., 1.);
      float yU = up * px, yD = dn * px;
      float L = 0.;                                  // el párpado no se deforma (deformarlo dejaba manchas); el modo HD sí trae párpados abiertos
      float yU2 = yU - L * px;
      float lb = max(0.035, 0.22 * (dn - up)) * px;  // grosor de la línea de pestañas de arriba
      // párpado de arriba (con sus pestañas) y la piel de encima: suben juntos; la ceja no se toca
      if (abs(q.x) < 0.7 && q.y > yU2 - 0.45 && q.y < yU2 + lb + 0.05) {
        float f = smoothstep(yU2 - 0.45, yU2 - 0.05, q.y) * (1. - smoothstep(yU2 + lb, yU2 + lb + 0.05, q.y)) * smoothstep(0.7, 0.45, abs(q.x));
        off -= ny * (L * px * f) * W;
      }
      if (abs(q.x) < 0.5 && q.y > yU2 + 0.03 && q.y < yD + 0.01) {
        vec2 dst = src + d;
        // blanco del ojo en esta fila: entre los dos lados del iris original, sin salirse de la abertura
        float yr = clamp(q.y, yU + lb * 1.2, yD - 0.03);
        float hw = 0.5 * sqrt(clamp(1. - (yr > 0. ? yr / max(0.02, dn) : yr / min(-0.02, up)), 0., 1.)) - 0.04;
        float xl = max(-hw, src.x - R * 1.38), xr = min(hw, src.x + R * 1.38);
        vec3 cl = T(vec2(xl, yr), eA[k], W), cr = T(vec2(xr, yr), eA[k], W);
        vec3 sclera = mix(cl, cr, clamp((q.x - xl) / max(0.01, xr - xl), 0., 1.));
        // textura: el detalle fino (grano del video, venitas, brillo) del blanco real que queda al otro lado del borde
        float mx = q.x < src.x ? clamp(2. * xl - q.x, -hw, hw) : clamp(2. * xr - q.x, -hw, hw);
        float st = 0.012;
        vec2 qs = vec2(mx, yr);
        vec3 tc = T(qs, eA[k], W);
        vec3 tb = (T(qs + vec2(st, 0.), eA[k], W) + T(qs - vec2(st, 0.), eA[k], W) + T(qs + vec2(0., st), eA[k], W) + T(qs - vec2(0., st), eA[k], W)) * 0.25;
        sclera += (tc - tb) * 0.9;
        float oldIris = 1. - smoothstep(R * 1.12, R * 1.32, length(q - src)); // incluye el anillo oscuro del borde del iris
        vec3 base = mix(T(q, eA[k], W), sclera, oldIris);
        float ai = 1. - smoothstep(R * 0.86, R * 1.06, length(q - dst));
        // el iris se toma de donde estaba, pero nunca de debajo del párpado de abajo ni de encima del de arriba
        vec2 s0 = q - d; float spx = clamp(1. - 4. * s0.x * s0.x, 0., 1.);
        s0.y = clamp(s0.y, up * spx + lb * 1.2, dn * spx - 0.03);
        vec3 iris = T(s0, eA[k], W);
        vec3 col = mix(base, iris, ai);
        float am = smoothstep(yU2 + lb * 0.9, yU2 + lb * 1.55, q.y) * smoothstep(yD + 0.01, yD - 0.025, q.y) * smoothstep(0.5, 0.42, abs(q.x));
        ec += col * am; ew += am;
      }
    }
    // ---- HD: ojo de referencia, solo dentro de la abertura del ojo de este cuadro ----
    // Los párpados, pestañas y piel siempre son los de este cuadro (si vinieran de otro momento se ve "pegado").
    float wd = dB[k].w; float WD = dB[k].x;
    if (wd > 0.001 && WD > 1.) {
      float px = clamp(1. - 4. * q.x * q.x, 0., 1.);
      float yU = up * px, yD = dn * px;
      float lb = max(0.035, 0.22 * (dn - up)) * px;
      float mH = smoothstep(yU + lb * 0.7, yU + lb * 1.45, q.y) * smoothstep(yD + 0.012, yD - 0.022, q.y) * smoothstep(0.5, 0.41, abs(q.x)) * wd;
      if (mH > 0.001) {
        vec2 qd = q - dC[k].xy;
        float st = 0.014;
        vec3 dc = Dn(qd, dA[k], WD);
        vec3 db = (Dn(qd + vec2(st, 0.), dA[k], WD) + Dn(qd - vec2(st, 0.), dA[k], WD) + Dn(qd + vec2(0., st), dA[k], WD) + Dn(qd - vec2(0., st), dA[k], WD)) * 0.25;
        vec3 fc = T(q, eA[k], W);
        vec3 fb = (T(q + vec2(st, 0.), eA[k], W) + T(q - vec2(st, 0.), eA[k], W) + T(q + vec2(0., st), eA[k], W) + T(q - vec2(0., st), eA[k], W)) * 0.25;
        // luz y nitidez de este cuadro, medidas alrededor del ojo en los dos (si este cuadro está movido, la referencia se suaviza igual)
        vec3 sT = vec3(0.), sD = vec3(0.); float hT = 0., hD = 0.;
        for (int r = 0; r < 8; r++) {
          float ang = float(r) * 0.7853982;
          vec2 rq = vec2(cos(ang) * 0.36, (up + dn) * 0.5 + sin(ang) * max(0.06, (dn - up) * 0.45));
          vec3 a1 = T(rq, eA[k], W), b1 = Dn(rq, dA[k], WD);
          sT += a1; sD += b1;
          hT += abs(lum(a1) - lum(T(rq + vec2(st, 0.), eA[k], W)));
          hD += abs(lum(b1) - lum(Dn(rq + vec2(st, 0.), dA[k], WD)));
        }
        vec3 gc = clamp((sT + 0.02) / (sD + 0.02), 0.7, 1.45);
        float gl = clamp((lum(sT) + 0.02) / (lum(sD) + 0.02), 0.6, 1.6);
        vec3 gain = mix(vec3(gl), gc, 0.45);
        float sharp = clamp((hT + 0.004) / (hD + 0.004), 0.35, 1.15);
        // detalle fino: en el blanco del ojo uso el de este cuadro (grano y textura reales); en el iris, el de la referencia
        float inD = 1. - smoothstep(dI[k].z * 1.0, dI[k].z * 1.3, length(q - dC[k].xy - dI[k].xy));
        float inO = 1. - smoothstep(R * 1.05, R * 1.35, length(q - src));
        float useF = (1. - inD) * (1. - inO);
        vec3 det = mix((dc - db) * sharp, fc - fb, useF);
        vec3 col = db * gain + det;
        hdc += col * mH; hdw += mH;
      }
    }
  }
  vec3 base = texture2D(tex, (p - off) / res).rgb;
  if (ew > 0.) base = mix(base, ec / ew, min(1., ew));
  if (hdw > 0.) base = mix(base, hdc / hdw, min(1., hdw));
  gl_FragColor = vec4(base, 1.);
}`;

export class GazeRenderer {
  constructor(W, H) {
    this.W = W; this.H = H;
    this.canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const gl = this.gl = this.canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('Este equipo no tiene WebGL');
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const mkTex = (unit) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
    this.dtex = mkTex(1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.tex = mkTex(0);
    const U = (n) => gl.getUniformLocation(pr, n);
    this.u = { res: U('res'), dres: U('dres'), eA: U('eA'), eB: U('eB'), eC: U('eC'), dA: U('dA'), dB: U('dB'), dC: U('dC'), dI: U('dI') };
    gl.uniform1i(U('tex'), 0); gl.uniform1i(U('don'), 1);
    gl.uniform2f(this.u.res, W, H); gl.uniform2f(this.u.dres, 1, 1); gl.viewport(0, 0, W, H);
    this.donor = null;
  }
  // donor: { image (ImageBitmap/canvas), m (medidas en píxeles de esa imagen) }
  setDonor(donor) {
    const gl = this.gl;
    this.donor = donor && donor.m ? donor : null;
    if (!this.donor) return;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.dtex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, donor.image);
    gl.uniform2f(this.u.dres, donor.image.width, donor.image.height);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
  }
  // source: VideoFrame o canvas; m: medidas (en píxeles del análisis); scale: análisis → video
  render(source, m, step, scale) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const A = new Float32Array(8), B = new Float32Array(8), C = new Float32Array(8), DA = new Float32Array(8), DB = new Float32Array(8), DC = new Float32Array(8), DI = new Float32Array(8);
    if (m && step && step.w > 0.001) {
      let hd = this.donor && step.hd ? step.hd : 0;
      // si la cabeza está en otra postura que la de la referencia, uso menos la referencia (y más el modo iris)
      if (hd && this.donor.m.head && m.head) {
        const dh = Math.max(Math.abs(m.head.x - this.donor.m.head.x), Math.abs(m.head.y - this.donor.m.head.y));
        hd *= Math.max(0, Math.min(1, (0.14 - dh) / 0.07));
      }
      m.eyes.forEach((e, k) => {
        A.set([e.cx * scale, e.cy * scale, e.ax, e.ay], k * 4);
        B.set([e.width * scale, e.up, e.down, e.irisR], k * 4);
        // en HD el iris lo pone la referencia: solo queda un empujón suave por si la referencia no basta
        const f = hd ? 1 - hd : 1;
        C.set([e.iris.x, e.iris.y, step.dx * f, step.dy * f], k * 4);
        if (hd) {
          const d = this.donor.m.eyes[k];
          DA.set([d.cx, d.cy, d.ax, d.ay], k * 4);
          DB.set([d.width, d.up, d.down, hd * step.w], k * 4);
          DC.set([step.mx || 0, step.my || 0, 0, 0], k * 4);
          DI.set([d.iris ? d.iris.x : 0, d.iris ? d.iris.y : 0, d.irisR || e.irisR, 0], k * 4);
        }
      });
    }
    gl.uniform4fv(this.u.eA, A); gl.uniform4fv(this.u.eB, B); gl.uniform4fv(this.u.eC, C);
    gl.uniform4fv(this.u.dA, DA); gl.uniform4fv(this.u.dB, DB); gl.uniform4fv(this.u.dC, DC); gl.uniform4fv(this.u.dI, DI);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

// ---------- Ojos de referencia (modo HD) ----------
// Qué tan buena es una imagen como referencia: ojos abiertos, sin parpadeo, mirando a la cámara.
function donorScore(m, cam) {
  const open = (m.eyes[0].down - m.eyes[0].up + m.eyes[1].down - m.eyes[1].up) / 2;
  const blink = Math.max(m.eyes[0].blink, m.eyes[1].blink);
  const g = gazeOf(m);
  const dist = cam ? Math.hypot(g.x - cam.x, g.y - cam.y) : 0;
  return open * 2 - blink - dist * 4;
}
// Guarda la referencia como JPEG (para la base de datos). Devuelve {blob, m, w, h}.
export async function donorToStore(d) {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(d.image.width, d.image.height) : Object.assign(document.createElement('canvas'), { width: d.image.width, height: d.image.height });
  c.getContext('2d').drawImage(d.image, 0, 0);
  const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/jpeg', quality: 0.93 }) : await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.93));
  return { blob, m: d.m, w: d.image.width, h: d.image.height };
}
export async function donorFromStore(s) {
  if (!s || !s.blob) return null;
  return { image: await createImageBitmap(s.blob), m: s.m };
}

// Busca dentro del mismo video el cuadro donde mejor miras a la cámara (si existe).
export async function pickDonorFromVideo(file, an, planRes, { requireUp = true } = {}) {
  const F = an.frames; const cam = planRes.camC, text = planRes.textC;
  const valid = F.filter((f) => f.m);
  const medOf = (fn) => { const v = valid.map(fn).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] ?? 0; };
  const hx0 = medOf((f) => f.m.head.x), hy0 = medOf((f) => f.m.head.y), sz0 = medOf((f) => f.m.eyes[0].width + f.m.eyes[1].width);
  const cy0 = medOf((f) => f.m.eyes[0].cy);
  const tEnd = F.length ? F[F.length - 1].t : 0;
  let best = null;
  for (const f of F) {
    if (!f.m) continue;
    // misma postura y distancia que el resto del video (no un momento en que movías el teléfono)
    if (f.t < F[0].t + 1 || f.t > tEnd - 1) continue;
    if (Math.abs(f.m.head.x - hx0) > 0.06 || Math.abs(f.m.head.y - hy0) > 0.06) continue;
    const sz = f.m.eyes[0].width + f.m.eyes[1].width; if (Math.abs(sz / sz0 - 1) > 0.12) continue;
    if (Math.abs(f.m.eyes[0].cy - cy0) > sz0 * 0.6) continue;
    const g = gazeOf(f.m);
    if (Math.max(f.m.eyes[0].blink, f.m.eyes[1].blink) > 0.25) continue;
    // tiene que mirar claramente más arriba que la lectura (hacia el lente)
    if (requireUp && !(g.y < text.y - 0.015)) continue;
    const sc = requireUp ? donorScore(f.m, cam) : donorScore(f.m, null) - g.y * 6;
    if (!best || sc > best.sc) best = { f, sc };
  }
  if (!best) return null;
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  const sink = new CanvasSink(vt, { poolSize: 1 });
  const wc = await sink.getCanvas(best.f.t);
  if (!wc) return null;
  const sc = vt.displayWidth / an.aw;
  const m = scaleMeasure(best.f.m, sc);
  const img = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(wc.canvas.width, wc.canvas.height) : Object.assign(document.createElement('canvas'), { width: wc.canvas.width, height: wc.canvas.height });
  img.getContext('2d').drawImage(wc.canvas, 0, 0);
  return { image: img, m, t: best.f.t };
}
// medidas en píxeles de otra resolución
export function scaleMeasure(m, sc) {
  return { ...m, eyes: m.eyes.map((e) => ({ ...e, cx: e.cx * sc, cy: e.cy * sc, width: e.width * sc })) };
}

// Toma la referencia con la cámara en vivo: la persona mira el lente unos segundos.
export async function captureReference(video, { seconds = 3, onTick = () => {} } = {}) {
  const lm = await loadLandmarker();
  const cands = []; const t0 = performance.now(); let last = -1;
  while (performance.now() - t0 < seconds * 1000) {
    await new Promise((r) => requestAnimationFrame(r));
    const t = performance.now(); if (t - last < 120 || video.readyState < 2) continue; last = t;
    onTick((t - t0) / (seconds * 1000));
    let m = null; try { m = measure(lm.detectForVideo(video, nextTs(lm, t / 1000)), video.videoWidth, video.videoHeight); } catch (e) { m = null; }
    if (!m || Math.max(m.eyes[0].blink, m.eyes[1].blink) > 0.3) continue;
    const bmp = await createImageBitmap(video);
    cands.push({ image: bmp, m });
  }
  if (cands.length < 3) return null;
  // la mirada típica de esos segundos es "a la cámara"; elijo el cuadro más abierto y cercano a ella
  const med = (f) => { const v = cands.map(f).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  const cam = { x: med((c) => gazeOf(c.m).x), y: med((c) => gazeOf(c.m).y) };
  cands.sort((a, b) => donorScore(b.m, cam) - donorScore(a.m, cam));
  cands.slice(1).forEach((c) => c.image.close && c.image.close());
  return { ...cands[0], cam };
}

// Crea el video corregido (audio copiado tal cual).
// El decodificador del teléfono a veces se cae (sobre todo si sales de la app): se reanuda desde el último cuadro
// listo, con el decodificador por software si hace falta. Si el que se cae es el codificador, se empieza de nuevo
// con el codificador por software (soft: true).
export class EncoderFailed extends Error { constructor(e) { super((e && e.message) || 'El codificador de video se detuvo'); this.name = 'EncoderFailed'; this.cause = e; } }

export async function renderCorrected(file, an, planRes, outName, onProgress = () => {}, { donor = null, avShift = 0, fixStart = false, soft = false } = {}) {
  await ensureAac();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  const at = await input.getPrimaryAudioTrack();
  const W = vt.displayWidth, H = vt.displayHeight;
  const R = new GazeRenderer(W, H);
  if (donor) R.setDonor(donor);
  const scale = W / an.aw;
  const F = an.frames, plan = planRes.plan;
  let idx = 0;
  const find = (t) => { while (idx < F.length - 1 && Math.abs(F[idx + 1].t - t) <= Math.abs(F[idx].t - t)) idx++; while (idx > 0 && Math.abs(F[idx - 1].t - t) < Math.abs(F[idx].t - t)) idx--; return idx; };
  const dur = an.duration || await input.computeDuration();
  // si el video empieza con la imagen congelada (cuadros perdidos al arrancar), empiezo después
  const cs = await cleanStart(file, { freeze: fixStart }).catch(() => 0);
  const t0 = cs > 0 ? cs : Math.max(0, await input.getFirstTimestamp().catch(() => 0));
  const vStats = await vt.computePacketStats().catch(() => null);
  const aStats = at ? await at.computePacketStats().catch(() => null) : null;
  let opfs = await canWritable(), target;
  if (opfs) { const h = await newFile(outName); target = new StreamTarget(await h.createWritable(), { chunked: true, chunkSize: 4 * 1024 * 1024 }); } else target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: opfs ? 'reserve' : 'in-memory' }), target });
  const bitrate = Math.round(Math.min(10e6, Math.max(3e6, (file.size * 8) / (dur || 30) * 1.05)));
  const vsrc = new VideoSampleSource({ codec: 'avc', bitrate, hardwareAcceleration: soft ? 'prefer-software' : 'no-preference' });
  output.addVideoTrack(vsrc, vStats ? { maximumPacketCount: Math.ceil(vStats.packetCount * 1.1) + 30 } : {});
  // audio: tal cual si no hay que moverlo (sin perder calidad); si hay que moverlo, se vuelve a codificar
  let asrc = null, aIter = null, aCfg = null, passthrough = false;
  if (at) {
    passthrough = Math.abs(avShift) < 0.01 && at.codec === 'aac';
    if (passthrough) { asrc = new EncodedAudioPacketSource('aac'); aIter = new EncodedPacketSink(at).packets(); aCfg = await at.getDecoderConfig(); }
    else { asrc = new AudioSampleSource({ codec: 'aac', bitrate: 128000 }); aIter = new AudioSampleSink(at).samples(); }
    output.addAudioTrack(asrc, aStats ? { maximumPacketCount: Math.ceil(aStats.packetCount * 1.1) + 60 } : {});
  }
  await output.start();
  let aPend = null, aDone = !at, aFirst = true;
  const pumpAudio = async (until) => {
    while (!aDone) {
      if (!aPend) { const r = await aIter.next(); if (r.done) { aDone = true; break; } aPend = r.value; }
      const ts = aPend.timestamp - t0 + avShift;
      if (ts > until) break;
      if (ts >= 0) {
        if (passthrough) { await asrc.add(aPend.clone({ timestamp: ts }), aFirst ? { decoderConfig: aCfg } : undefined); aFirst = false; }
        else { aPend.setTimestamp(ts); await asrc.add(aPend); aPend.close(); }
      } else if (!passthrough) aPend.close();
      aPend = null;
    }
  };
  let stopped = false;
  const off = onCancel(() => { stopped = true; });
  try {
    let lastTs = -Infinity, fails = 0, decHw = soft ? 'prefer-software' : 'no-preference';
    for (;;) {
      const sink = new CanvasSink(vt, { width: W, height: H, fit: 'fill', poolSize: 2, decoderOptions: { hardwareAcceleration: decHw } });
      try {
        for await (const wc of sink.canvases(Number.isFinite(lastTs) ? lastTs : t0)) {
          if (stopped) checkCancel();
          if (wc.timestamp <= lastTs + 1e-4 || wc.timestamp < t0 - 1e-4) continue;
          if (globalThis.__testFailAt && wc.timestamp > globalThis.__testFailAt) { globalThis.__testFailAt = 0; throw new Error('Decoding error.'); } // solo para pruebas
          const i = find(wc.timestamp);
          const c = R.render(wc.canvas, F[i].m, plan[i], scale);
          const smp = new VideoSample(c, { timestamp: wc.timestamp - t0, duration: wc.duration || 1 / 30 });
          try { await vsrc.add(smp); } catch (e) { throw new EncoderFailed(e); } finally { smp.close(); }
          lastTs = wc.timestamp;
          await pumpAudio(wc.timestamp - t0 + 0.5);
          onProgress(Math.min(0.99, (wc.timestamp - t0) / Math.max(0.1, dur - t0)));
        }
        break;
      } catch (e) {
        if (isCancelled(e) || e instanceof EncoderFailed) throw e;
        // se cayó el decodificador: sigo desde el último cuadro listo (por software si estás fuera de la app o ya falló)
        fails++; if (fails > 8) throw e;
        console.warn('decodificador caído, reanudo', e);
        if (fails >= 2 || document.visibilityState === 'hidden') decHw = 'prefer-software';
        await new Promise((r) => setTimeout(r, 250 * fails));
      }
    }
    await pumpAudio(Infinity);
    vsrc.close(); if (asrc) asrc.close();
    await output.finalize();
  } catch (e) {
    try { await output.cancel(); } catch (e2) { /* nada */ }
    if (opfs) removeFile(outName).catch(() => {});
    throw e;
  } finally { off(); }
  onProgress(1);
  return opfs ? getFile(outName) : new File([target.buffer], outName, { type: 'video/mp4' });
}

// Para pruebas: corrige solo algunos cuadros y devuelve recortes de los ojos antes y después (data URLs).
export async function previewFrames(file, an, planRes, idxs, { donor = null } = {}) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  const W = vt.displayWidth, H = vt.displayHeight; const sc = W / an.aw;
  const R = new GazeRenderer(W, H); if (donor) R.setDonor(donor);
  const sink = new CanvasSink(vt, { poolSize: 1 });
  const out = [];
  for (const i of idxs) {
    const f = an.frames[i]; if (!f || !f.m) continue;
    const wc = await sink.getCanvas(f.t); if (!wc) continue;
    const e = f.m.eyes; const cx = (e[0].cx + e[1].cx) / 2 * sc, cy = (e[0].cy + e[1].cy) / 2 * sc, w = Math.abs(e[0].cx - e[1].cx) * sc;
    const crop = (src) => { const c = document.createElement('canvas'); c.width = Math.round(w * 2); c.height = Math.round(w * 0.6); c.getContext('2d').drawImage(src, cx - w, cy - w * 0.3, w * 2, w * 0.6, 0, 0, c.width, c.height); return c; };
    const before = crop(wc.canvas);
    const after = crop(R.render(wc.canvas, f.m, planRes.plan[i], sc));
    const both = document.createElement('canvas'); both.width = before.width; both.height = before.height * 2;
    const g = both.getContext('2d'); g.drawImage(before, 0, 0); g.drawImage(after, 0, before.height);
    out.push({ i, t: f.t, step: planRes.plan[i], png: both.toDataURL('image/png') });
  }
  return out;
}


// Para pruebas: serie de posiciones de los ojos con un detector nuevo en el modo pedido (IMAGE o VIDEO, y separación del reloj).
export async function landmarkSeries(file, { mode = 'VIDEO', spacing = null, maxSec = 20, delegate = 'GPU' } = {}) {
  const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/', location.href).href);
  const lm = await FaceLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: 'models/face_landmarker.task', delegate }, runningMode: mode, numFaces: 1, outputFaceBlendshapes: true, minFaceDetectionConfidence: 0.4, minTrackingConfidence: 0.4 });
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const W = track.displayWidth, H = track.displayHeight; const sc = Math.min(1, 720 / Math.max(W, H));
  const aw = Math.round((W * sc) / 2) * 2, ah = Math.round((H * sc) / 2) * 2;
  const sink = new CanvasSink(track, { width: aw, height: ah, fit: 'fill', poolSize: 2 });
  const out = []; let n = 0; const t0 = performance.now();
  for await (const wc of sink.canvases(undefined, maxSec)) {
    const r = mode === 'IMAGE' ? lm.detect(wc.canvas) : lm.detectForVideo(wc.canvas, spacing ? 1000 + n * spacing : 1000 + Math.round(wc.timestamp * 1000));
    n++;
    const m = measure(r, aw, ah);
    out.push(m ? [wc.timestamp, m.eyes[0].cx, m.eyes[0].cy, m.eyes[1].cx, m.eyes[1].cy, m.eyes[0].up, m.eyes[0].down] : [wc.timestamp, null]);
  }
  lm.close();
  return { ms: Math.round(performance.now() - t0), series: out };
}
