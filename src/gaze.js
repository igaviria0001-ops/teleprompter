// Corrección de mirada: MediaPipe ubica iris y párpados; WebGL mueve solo el iris (y un poco el párpado) hacia la cámara.
import { Input, Output, Conversion, BlobSource, ALL_FORMATS, Mp4OutputFormat, StreamTarget, BufferTarget, CanvasSink } from 'mediabunny';
import { newFile, getFile, canWritable } from './storage.js';
import { ensureAac } from './recorder.js';

const GOOGLE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
let lmP = null;

export async function loadLandmarker(onStatus = () => {}) {
  if (lmP) return lmP;
  lmP = (async () => {
    onStatus('Cargando el detector de rostro…');
    const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/', location.href).href);
    let modelAssetPath = 'models/face_landmarker.task';
    try { const r = await fetch(modelAssetPath, { method: 'HEAD' }); if (!r.ok) modelAssetPath = GOOGLE_MODEL; } catch { modelAssetPath = GOOGLE_MODEL; }
    const opts = (delegate) => ({ baseOptions: { modelAssetPath, delegate }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false, minFaceDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { return await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch (e) { console.warn('GPU no disponible, uso CPU', e); return FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
  })();
  try { return await lmP; } catch (e) { lmP = null; throw e; }
}

// Índices de MediaPipe Face Mesh (478 puntos, con iris).
const EYES = [
  { name: 'R', outer: 33, inner: 133, up: 159, down: 145, iris: 468, ring: [469, 470, 471, 472], blink: 'eyeBlinkRight' },
  { name: 'L', outer: 263, inner: 362, up: 386, down: 374, iris: 473, ring: [474, 475, 476, 477], blink: 'eyeBlinkLeft' },
];

// Medidas de un cuadro en píxeles de la imagen analizada (w × h).
export function measure(result, w, h) {
  const lm = result.faceLandmarks && result.faceLandmarks[0];
  if (!lm) return null;
  const P = (i) => ({ x: lm[i].x * w, y: lm[i].y * h });
  const bs = {};
  const cats = result.faceBlendshapes && result.faceBlendshapes[0] && result.faceBlendshapes[0].categories;
  if (cats) for (const c of cats) bs[c.categoryName] = c.score;
  const eyes = EYES.map((E) => {
    const o = P(E.outer), n = P(E.inner), u = P(E.up), d = P(E.down), c = P(E.iris);
    const cx = (o.x + n.x) / 2, cy = (o.y + n.y) / 2;
    let ax = n.x - o.x, ay = n.y - o.y; const width = Math.hypot(ax, ay) || 1; ax /= width; ay /= width;
    if (E.name === 'L') { ax = -ax; ay = -ay; } // eje x siempre hacia la derecha de la imagen
    const nx = -ay, ny = ax; // eje y hacia abajo en la imagen
    const rel = (p) => ({ x: ((p.x - cx) * ax + (p.y - cy) * ay) / width, y: ((p.x - cx) * nx + (p.y - cy) * ny) / width });
    const iris = rel(c);
    const ringR = E.ring.reduce((a, i) => a + Math.hypot(P(i).x - c.x, P(i).y - c.y), 0) / E.ring.length;
    const up = rel(u), down = rel(d);
    return { cx, cy, ax, ay, width, iris, irisR: ringR / width, up: up.y, down: down.y, blink: bs[E.blink] ?? 0 };
  });
  // posición de la cabeza aproximada: nariz respecto al centro de los ojos, en anchos de cara
  const nose = P(1), le = P(33), re = P(263);
  const faceW = Math.hypot(re.x - le.x, re.y - le.y) || 1;
  const head = { x: (nose.x - (le.x + re.x) / 2) / faceW, y: (nose.y - (le.y + re.y) / 2) / faceW };
  return { eyes, head };
}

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
            const r = this.lm.detectForVideo(this.video, Math.round(t));
            const m = measure(r, this.video.videoWidth, this.video.videoHeight);
            if (m && Math.max(m.eyes[0].blink, m.eyes[1].blink) < 0.35) this.samples[this.phase].push({ g: gazeOf(m), head: m.head });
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
    return {
      cam: { x: med(cam, (s) => s.g.x), y: med(cam, (s) => s.g.y) },
      text: text.length >= 3 ? { x: med(text, (s) => s.g.x), y: med(text, (s) => s.g.y) } : null,
      head: { x: med(cam, (s) => s.head.x), y: med(cam, (s) => s.head.y) },
      n: cam.length + text.length,
    };
  }
}

// ---------- Análisis del video ----------
export async function analyzeVideo(file, onProgress = () => {}) {
  const lm = await loadLandmarker();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const dur = await input.computeDuration();
  const W = track.displayWidth, H = track.displayHeight;
  // Tamaño de análisis: el lado largo a 720 px como máximo, en números pares, sin deformar.
  const sc = Math.min(1, 720 / Math.max(W, H));
  const aw = Math.max(2, Math.round((W * sc) / 2) * 2), ah = Math.max(2, Math.round((H * sc) / 2) * 2);
  const sink = new CanvasSink(track, { width: aw, height: ah, fit: 'fill', poolSize: 2 });
  const frames = [];
  let lastTs = -1;
  for await (const wc of sink.canvases()) {
    let ts = Math.round(wc.timestamp * 1000); if (ts <= lastTs) ts = lastTs + 1; lastTs = ts;
    let m = null;
    try { m = measure(lm.detectForVideo(wc.canvas, ts), aw, ah); } catch (e) { m = null; }
    frames.push({ t: wc.timestamp, m });
    onProgress(Math.min(0.99, wc.timestamp / (dur || 1)));
  }
  return { frames, W, H, aw, ah, duration: dur };
}

// Filtro de fase cero (adelante y atrás): quita el temblor sin retraso.
function zeroPhase(arr, alpha) {
  const n = arr.length; const f = new Float64Array(n), b = new Float64Array(n);
  let v = arr[0]; for (let i = 0; i < n; i++) { v = v + alpha * (arr[i] - v); f[i] = v; }
  v = f[n - 1]; for (let i = n - 1; i >= 0; i--) { v = v + alpha * (f[i] - v); b[i] = v; }
  return b;
}

// Plan de corrección por cuadro. opts: {strength 0..1, naturalness 0..0.4, calib, heightOffset}
export function planCorrection(an, opts) {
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
  const hx = fill((m) => m.head.x), hy = fill((m) => m.head.y);
  // mirada suave (para los barridos de lectura) y residuo rápido (micromovimientos)
  const sx = zeroPhase(gx, 0.35), sy = zeroPhase(gy, 0.35);
  const lx = zeroPhase(gx, 0.04), ly = zeroPhase(gy, 0.04);
  const med = (a) => { const v = Array.from(a).filter((_, i) => valid[i] && blink[i] < 0.35).sort((p, q) => p - q); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const textC = opts.calib && opts.calib.text ? opts.calib.text : { x: med(gx), y: med(gy) };
  let camC = opts.calib ? opts.calib.cam : { x: textC.x, y: textC.y - 0.045 };
  camC = { x: camC.x, y: camC.y + (opts.heightOffset || 0) };
  const headBase = opts.calib && opts.calib.head ? opts.calib.head : { x: med(hx), y: med(hy) };
  // dispersión normal de lectura (para reconocer miradas a propósito)
  const spreadX = Math.max(0.03, quant(Array.from(gx).map((v) => Math.abs(v - textC.x)), 0.9));
  const spreadY = Math.max(0.025, quant(Array.from(gy).map((v) => Math.abs(v - textC.y)), 0.9));
  const k = opts.naturalness ?? 0.12, S = opts.strength ?? 1;
  const out = new Array(n);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const dt = i ? Math.max(0.01, F[i].t - F[i - 1].t) : 0.033;
    let want = valid[i] ? 1 : 0;
    // parpadeo: no tocar el párpado cerrado
    want *= clamp01((0.5 - blink[i]) / 0.25);
    // cabeza girada: apagar suave entre 0.12 y 0.22 (aprox. 15° a 27°)
    const hd = Math.max(Math.abs(hx[i] - headBase.x) / 1.0, Math.abs(hy[i] - headBase.y) / 0.8);
    want *= clamp01((0.22 - hd) / 0.1);
    // mirada lejos del texto (a propósito): apagar
    const off = Math.max(Math.abs(sx[i] - textC.x) / (spreadX * 2.2), Math.abs(sy[i] - textC.y) / (spreadY * 2.2));
    want *= clamp01((1.6 - off) / 0.6);
    // velocidad parecida al ojo: ~200 ms para encender o apagar
    const rate = dt / 0.2; w += Math.max(-rate, Math.min(rate, want - w));
    if (!valid[i]) { out[i] = null; continue; }
    // objetivo: la cámara + una fracción de la lectura lenta + micromovimientos reales atenuados
    const tx = camC.x + k * (lx[i] - textC.x) + 0.35 * (gx[i] - sx[i]);
    const ty = camC.y + k * (ly[i] - textC.y) + 0.35 * (gy[i] - sy[i]);
    let dx = (tx - gx[i]) * S * w, dy = (ty - gy[i]) * S * w;
    const m = F[i].m;
    const irisR = (m.eyes[0].irisR + m.eyes[1].irisR) / 2;
    const lim = irisR * 0.6; const mag = Math.hypot(dx, dy);
    if (mag > lim) { dx *= lim / mag; dy *= lim / mag; }
    out[i] = { t: F[i].t, dx, dy, w };
  }
  return { plan: out, camC, textC, coverage: valid.filter(Boolean).length / Math.max(1, n) };
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function quant(arr, q) { const v = arr.slice().sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) * q)] : 0; }

// ---------- Render con WebGL ----------
const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x*0.5+0.5, 0.5-p.y*0.5); gl_Position = vec4(p,0.,1.); }`;
const FS = `precision highp float; varying vec2 uv; uniform sampler2D tex; uniform vec2 res;
uniform vec4 eA[2]; // cx, cy, ax, ay (centro y eje en píxeles)
uniform vec4 eB[2]; // width, up, down, irisR (normalizados por ancho)
uniform vec4 eC[2]; // irisX, irisY (normalizado), dx, dy (normalizado)
void main(){
  vec2 p = uv * res; vec2 off = vec2(0.);
  for (int k = 0; k < 2; k++) {
    vec2 c = eA[k].xy; vec2 ax = eA[k].zw; vec2 ny = vec2(-ax.y, ax.x); float W = eB[k].x;
    if (W < 1.) continue;
    vec2 q = vec2(dot(p - c, ax), dot(p - c, ny)) / W;           // coordenadas del ojo
    float a = 0.54; float b = max(0.06, (eB[k].z - eB[k].y) * 0.56); // abertura visible del ojo, con un pequeño margen
    float yc = (eB[k].y + eB[k].z) * 0.5;
    float e = pow(q.x / a, 2.) + pow((q.y - yc) / b, 2.);
    float mask = 1. - smoothstep(0.6, 1.0, e);
    vec2 d = eC[k].zw;                                             // desplazamiento deseado del iris
    vec2 dest = eC[k].xy + d;
    float ir = eB[k].w;
    float g = 1. - smoothstep(ir * 1.08, ir * 2.3, length(q - dest)); // el iris se mueve entero; el blanco absorbe el cambio
    // párpado superior: acompaña el movimiento vertical del iris (sube un poco si el iris sube)
    float lid = exp(-pow((q.y - eB[k].y) / (b * 0.55), 2.)) * exp(-pow(q.x / (a * 0.7), 2.));
    vec2 dq = d * g + vec2(0., d.y * 0.45) * lid;
    vec2 dpx = (dq.x * ax + dq.y * ny) * W * mask;
    off += dpx;
  }
  gl_FragColor = texture2D(tex, (p - off) / res);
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
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.u = { res: gl.getUniformLocation(pr, 'res'), eA: gl.getUniformLocation(pr, 'eA'), eB: gl.getUniformLocation(pr, 'eB'), eC: gl.getUniformLocation(pr, 'eC') };
    gl.uniform2f(this.u.res, W, H); gl.viewport(0, 0, W, H);
  }
  // source: VideoFrame o canvas; m: medidas (en píxeles del análisis); scale: análisis → video
  render(source, m, step, scale) {
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const A = new Float32Array(8), B = new Float32Array(8), C = new Float32Array(8);
    if (m && step && step.w > 0.001) {
      m.eyes.forEach((e, k) => {
        A.set([e.cx * scale, e.cy * scale, e.ax, e.ay], k * 4);
        B.set([e.width * scale, e.up, e.down, e.irisR], k * 4);
        C.set([e.iris.x, e.iris.y, step.dx, step.dy], k * 4);
      });
    }
    gl.uniform4fv(this.u.eA, A); gl.uniform4fv(this.u.eB, B); gl.uniform4fv(this.u.eC, C);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

// Crea el video corregido (audio copiado tal cual).
export async function renderCorrected(file, an, planRes, outName, onProgress = () => {}) {
  await ensureAac();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  const W = vt.displayWidth, H = vt.displayHeight;
  const R = new GazeRenderer(W, H);
  const scale = W / an.aw;
  const F = an.frames, plan = planRes.plan;
  let idx = 0;
  const find = (t) => { while (idx < F.length - 1 && Math.abs(F[idx + 1].t - t) <= Math.abs(F[idx].t - t)) idx++; while (idx > 0 && Math.abs(F[idx - 1].t - t) < Math.abs(F[idx].t - t)) idx--; return idx; };
  let target, opfs = await canWritable();
  if (opfs) { const h = await newFile(outName); target = new StreamTarget(await h.createWritable(), { chunked: true, chunkSize: 4 * 1024 * 1024 }); } else target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: opfs ? 'reserve' : 'in-memory' }), target });
  const conv = await Conversion.init({
    input, output, showWarnings: false,
    video: {
      codec: 'avc', bitrate: Math.round(Math.min(10e6, Math.max(3e6, (file.size * 8) / an.duration * 1.05))), forceTranscode: true,
      process: (sample) => {
        const i = find(sample.timestamp);
        const frame = sample.toVideoFrame();
        const c = R.render(frame, F[i].m, plan[i], scale);
        frame.close();
        return c;
      },
      processedWidth: W, processedHeight: H,
    },
    audio: { codec: 'aac' },
  });
  conv.onProgress = (p) => onProgress(p);
  await conv.execute();
  return opfs ? getFile(outName) : new File([target.buffer], outName, { type: 'video/mp4' });
}
