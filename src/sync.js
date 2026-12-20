// Sincronía voz–boca: mide cuánto va la voz por delante o por detrás de los labios.
// Usa el detector de rostro (apertura de los labios en cada cuadro) y la energía del audio.
import { Input, BlobSource, ALL_FORMATS, CanvasSink } from 'mediabunny';
import { loadLandmarker, measure } from './gaze.js';
import { audioEnvelope } from './exporter.js';

// Desfase natural: los labios se abren un poco antes de que suene la voz.
const NATURAL_LEAD = 0.04;

// A partir de una serie de la boca [{t, gap}] y la energía del audio, devuelve el retraso de la voz en segundos.
export function lagFromSeries(mouth, env, hop = 0.01) {
  const pts = mouth.filter((x) => x.gap != null && x.t >= 0);
  if (pts.length < 60 || !env || env.length < 300) return null;
  const T = pts[pts.length - 1].t; const n = Math.min(env.length, Math.floor(T / hop));
  const M = new Float64Array(n), A = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = i * hop; while (j < pts.length - 2 && pts[j + 1].t < t) j++;
    const a = pts[j], b = pts[j + 1] || a; const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    M[i] = a.gap + (b.gap - a.gap) * f;
    A[i] = Math.log((env[i] || 0) + 1e-4);
  }
  const prep = (x) => {
    // quitar la tendencia lenta (media móvil centrada de 1 s) y normalizar
    const N = x.length, half = 50, cs = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) cs[i + 1] = cs[i] + x[i];
    const out = new Float64Array(N);
    for (let i = 0; i < N; i++) { const lo = Math.max(0, i - half), hi = Math.min(N, i + half); out[i] = x[i] - (cs[hi] - cs[lo]) / (hi - lo); }
    let m = 0; for (const v of out) m += v; m /= N; let s = 0; for (let i = 0; i < N; i++) { out[i] -= m; s += out[i] * out[i]; }
    s = Math.sqrt(s / N) || 1; for (let i = 0; i < N; i++) out[i] /= s; return out;
  };
  // suavizar el audio 50 ms
  const As = new Float64Array(n); for (let i = 0; i < n; i++) { let a = 0, c = 0; for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < n) { a += A[i + k]; c++; } As[i] = a / c; }
  const m = prep(M), a = prep(As);
  // en ventanas de 4 s, el retraso que mejor alinea; luego la mediana ponderada (más robusta que una sola cuenta)
  const wins = [];
  for (let s0 = 0; s0 + 400 <= n; s0 += 200) {
    let best = -9, bl = 0;
    for (let l = -45; l <= 45; l++) {
      if (s0 + l < 0 || s0 + 400 + l > n) continue;
      let c = 0; for (let i = s0; i < s0 + 400; i++) c += m[i] * a[i + l]; c /= 400;
      if (c > best) { best = c; bl = l; }
    }
    if (best > 0.25 && Math.abs(bl) < 44) wins.push({ lag: bl * hop, c: best }); // en el borde de la búsqueda: no es fiable
  }
  if (wins.length < 2) return null;
  wins.sort((x, y) => x.lag - y.lag);
  const tot = wins.reduce((s, w) => s + w.c, 0); let acc = 0, med = wins[0].lag;
  for (const w of wins) { acc += w.c; if (acc >= tot / 2) { med = w.lag; break; } }
  const agree = wins.filter((w) => Math.abs(w.lag - med) <= 0.04).reduce((s, w) => s + w.c, 0) / tot;
  return { lag: med, confidence: agree, windows: wins.length };
}

// Mide la sincronía de un video (analiza hasta `maxSec` segundos). Devuelve {lag, shift, confidence} o null.
// lag > 0: la voz llega tarde. shift: cuánto mover el audio para corregir (negativo = adelantarlo).
export async function measureSync(file, { maxSec = 45, frames = null, onProgress = () => {} } = {}) {
  let mouth = frames ? frames.map((f) => ({ t: f.t, gap: f.m && f.m.mouth ? f.m.mouth.gap : null })) : null;
  if (!mouth) {
    const lm = await loadLandmarker();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    const W = vt.displayWidth, H = vt.displayHeight; const sc = Math.min(1, 480 / Math.max(W, H));
    const aw = Math.max(2, Math.round((W * sc) / 2) * 2), ah = Math.max(2, Math.round((H * sc) / 2) * 2);
    const sink = new CanvasSink(vt, { width: aw, height: ah, fit: 'fill', poolSize: 2 });
    mouth = []; let last = -1;
    for await (const wc of sink.canvases(0, maxSec)) {
      let ts = Math.round(wc.timestamp * 1000); if (ts <= last) ts = last + 1; last = ts;
      let m = null; try { m = measure(lm.detectForVideo(wc.canvas, ts), aw, ah); } catch (e) { m = null; }
      mouth.push({ t: wc.timestamp, gap: m ? m.mouth.gap : null });
      onProgress(Math.min(0.95, wc.timestamp / maxSec));
    }
  }
  const ae = await audioEnvelope(file);
  const r = lagFromSeries(mouth, ae && ae.env, ae ? ae.hop : 0.01);
  onProgress(1);
  if (!r) return null;
  return { ...r, shift: -(r.lag - NATURAL_LEAD) };
}
