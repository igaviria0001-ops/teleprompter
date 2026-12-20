// Alineación de voz con el guion: en vivo (seguir la lectura) y fuera de línea (audio de guía).
import { similarity, keyFor } from './text.js';

export function keyOf(word, lang) { return keyFor(word, lang); }

// ---------------- En vivo ----------------
// Recibe el texto reconocido (parcial o final) y decide en qué unidad del guion vas.
export class LiveMatcher {
  constructor(units, lang, { loose = false } = {}) {
    this.units = units; this.lang = lang; this.th = loose ? 0.62 : 0.72;
    this.pos = 0;            // siguiente unidad esperada
    this.lastMatchAt = 0;    // performance.now() de la última coincidencia
    this.history = [];       // [{t, unit}] para estimar velocidad
    this.offScriptSince = 0; // cuándo dejó de coincidir (improvisación)
  }
  reset(pos = 0) { this.pos = pos; this.history = []; this.offScriptSince = 0; }

  // heard: array de palabras (las últimas reconocidas). Devuelve {moved, pos, confidence}
  feed(heardWords, now = performance.now()) {
    const keys = heardWords.map((w) => keyOf(w, this.lang)).filter(Boolean);
    if (!keys.length) return null;
    const tail = keys.slice(-6);
    const U = this.units;
    const lo = Math.max(0, this.pos - 12), hi = Math.min(U.length, this.pos + 50);
    let best = null;
    // Busca, para cada posible final j en la ventana, cuántas de las últimas palabras oídas coinciden hacia atrás.
    for (let j = lo; j < hi; j++) {
      let score = 0, run = 0, k = tail.length - 1, u = j, misses = 0, letters = 0;
      while (k >= 0 && u >= Math.max(0, lo - 6) && misses <= 1) {
        const s = similarity(tail[k], U[u].key);
        if (s >= this.th) { score += s; run++; letters += U[u].key.length; k--; u--; }
        else {
          // tolera una palabra de más o de menos
          const sSkipHeard = k > 0 ? similarity(tail[k - 1], U[u].key) : 0;
          const sSkipUnit = u > 0 ? similarity(tail[k], U[u - 1].key) : 0;
          misses++;
          if (sSkipHeard >= sSkipUnit && sSkipHeard >= this.th) k--; else if (sSkipUnit >= this.th) u--; else break;
        }
      }
      if (!run) continue;
      const dist = j + 1 - this.pos;
      // preferir avanzar poco; castigar retrocesos
      const penalty = dist < 0 ? 0.5 + 0.15 * -dist : 0.015 * Math.max(0, dist - 3);
      const total = score - penalty;
      if (!best || total > best.total) best = { j, run, total, letters };
    }
    if (!best) { if (!this.offScriptSince) this.offScriptSince = now; return { moved: false, pos: this.pos, offScript: true }; }
    const newPos = best.j + 1;
    const backward = newPos < this.pos;
    const strong = best.run >= 3 || (best.run >= 2 && best.letters >= 7) || (best.run === 1 && best.letters >= 7 && Math.abs(newPos - this.pos) <= 2);
    const d = newPos - this.pos;
    const okForward = !backward && (best.run >= 2 || (best.run === 1 && ((d <= 2 && best.letters >= 4) || (d <= 4 && best.letters >= 6))));
    // retroceder solo si de verdad repetiste: 4 palabras seguidas (o 3 largas)
    const okBack = backward && (best.run >= 4 || (best.run >= 3 && best.letters >= 14));
    if (okBack || (!backward && (okForward || strong))) {
      const moved = newPos !== this.pos;
      this.pos = newPos;
      this.lastMatchAt = now; this.offScriptSince = 0;
      if (moved) { this.history.push({ t: now, unit: newPos }); if (this.history.length > 12) this.history.shift(); }
      return { moved, backward, pos: this.pos, confidence: Math.min(1, best.total / 3) };
    }
    return { moved: false, pos: this.pos };
  }

  // Unidades por segundo según las últimas coincidencias.
  rate() {
    const h = this.history;
    if (h.length < 2) return 0;
    const a = h[0], b = h[h.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0.4 ? (b.unit - a.unit) / dt : 0;
  }
}

// ---------------- Fuera de línea (audio de guía) ----------------
// recognized: [{word, start, end, conf}], units: unidades del guion. Devuelve por unidad {t, end, matched}.
export function alignOffline(recognized, units, lang) {
  const R = recognized.map((r) => ({ ...r, key: keyOf(r.word, lang) })).filter((r) => r.key);
  const n = units.length, m = R.length;
  if (!n) return [];
  const res = units.map(() => ({ t: null, end: null, matched: false }));
  if (!m) return res;
  // Needleman–Wunsch con banda adaptativa para no gastar memoria en textos largos.
  const band = Math.max(80, Math.abs(n - m) + 80);
  const GAP_U = -0.45, GAP_R = -0.35;
  const W = 2 * band + 1;
  const score = new Float32Array((n + 1) * W).fill(-1e9);
  const dir = new Uint8Array((n + 1) * W); // 1 diag, 2 arriba (salta unidad), 3 izq (salta palabra oída)
  const center = (i) => Math.round((i * m) / n);
  const idx = (i, j) => { const o = j - center(i) + band; return o < 0 || o >= W ? -1 : i * W + o; };
  score[idx(0, 0)] = 0;
  for (let i = 0; i <= n; i++) {
    const c = center(i);
    for (let j = Math.max(0, c - band); j <= Math.min(m, c + band); j++) {
      const id = idx(i, j); if (id < 0 || (i === 0 && j === 0)) continue;
      let best = -1e9, d = 0;
      if (i > 0 && j > 0) { const p = idx(i - 1, j - 1); if (p >= 0) { const s = similarity(units[i - 1].key, R[j - 1].key); const v = score[p] + (s >= 0.6 ? 2 * s - 0.6 : -0.9); if (v > best) { best = v; d = 1; } } }
      if (i > 0) { const p = idx(i - 1, j); if (p >= 0) { const v = score[p] + GAP_U; if (v > best) { best = v; d = 2; } } }
      if (j > 0) { const p = idx(i, j - 1); if (p >= 0) { const v = score[p] + GAP_R; if (v > best) { best = v; d = 3; } } }
      score[id] = best; dir[id] = d;
    }
  }
  // retroceso
  let i = n, j = m;
  if (idx(i, j) < 0) j = Math.min(m, center(n) + band);
  while (i > 0 || j > 0) {
    const id = idx(i, j); if (id < 0) break;
    const d = dir[id];
    if (d === 1) {
      const s = similarity(units[i - 1].key, R[j - 1].key);
      if (s >= 0.6) res[i - 1] = { t: R[j - 1].start, end: R[j - 1].end, matched: true, sim: s };
      i--; j--;
    } else if (d === 2) i--; else if (d === 3) j--; else break;
  }
  // Quitar anclas fuera de orden (tiempos que retroceden).
  let lastT = -1;
  for (const r of res) { if (r.matched) { if (r.t < lastT) { r.matched = false; r.t = null; } else lastT = r.t; } }
  return res;
}

// Eje de "tiempo hablado": ignora los silencios para repartir palabras sin anclar.
function speechAxis(segments) {
  const segs = [...segments].sort((a, b) => a.start - b.start);
  const cum = []; let acc = 0;
  for (const s of segs) { cum.push({ start: s.start, end: s.end, acc }); acc += s.end - s.start; }
  const toS = (t) => { let v = 0; for (const c of cum) { if (t <= c.start) return c.acc; if (t <= c.end) return c.acc + (t - c.start); v = c.acc + (c.end - c.start); } return v; };
  const fromS = (sv) => { for (const c of cum) { const len = c.end - c.start; if (sv <= c.acc + len) return c.start + Math.max(0, sv - c.acc); } const l = cum[cum.length - 1]; return l ? l.end : sv; };
  return { toS, fromS, total: acc };
}

// Completa el inicio de cada palabra del guion: anclas + reparto por sílabas en el tiempo hablado.
// Devuelve {start: Float64Array(words+1), confidence: Float32Array(words)}
// lyricStart (opcional): segundo en que empieza la letra (lo que haya antes es intro, ruido o música).
export function buildTimeMap(parsed, unitTimes, segments, duration, { lyricStart = null } = {}) {
  const { words, units } = parsed;
  const W = words.length;
  const anchorT = new Array(W).fill(null);
  const conf = new Float32Array(W);
  units.forEach((u, k) => { const r = unitTimes[k]; if (r && r.matched && anchorT[u.wi] == null && (lyricStart == null || r.t >= lyricStart - 0.05)) { anchorT[u.wi] = r.t; conf[u.wi] = r.sim || 1; } });
  let segs = segments && segments.length ? segments : [{ start: 0, end: duration }];
  if (lyricStart != null) {
    // la intro no cuenta como parte hablada
    segs = segs.filter((g) => g.end > lyricStart + 0.05).map((g) => ({ start: Math.max(g.start, lyricStart), end: g.end }));
    if (!segs.length || segs[0].start > lyricStart + 0.01) segs.unshift({ start: lyricStart, end: Math.min(lyricStart + 0.3, segs.length ? segs[0].start : duration) });
  }
  const ax = speechAxis(segs);
  const weight = words.map((w) => w.syl + 0.6);
  const sv = new Float64Array(W + 1);
  // anclas en eje hablado
  let s0 = ax.toS(segs[0].start);
  const firstA = anchorT.findIndex((x) => x != null);
  if (lyricStart == null && firstA > 0) {
    // las primeras palabras no se reconocieron: en vez de pegarlas al primer sonido (que puede ser una intro),
    // las pongo justo antes de la primera reconocida, a tu velocidad
    let lastA = -1; for (let i = W - 1; i >= 0; i--) if (anchorT[i] != null) { lastA = i; break; }
    let wSpan = 0; for (let i = firstA; i < lastA; i++) wSpan += weight[i];
    const spw = lastA > firstA && wSpan > 0 ? Math.max(0.08, Math.min(0.5, (ax.toS(anchorT[lastA]) - ax.toS(anchorT[firstA])) / wSpan)) : 0.22;
    let wBefore = 0; for (let i = 0; i < firstA; i++) wBefore += weight[i];
    s0 = Math.max(s0, ax.toS(anchorT[firstA]) - wBefore * spw);
  }
  const anchors = [{ i: 0, s: s0 }];
  for (let i = 0; i < W; i++) if (anchorT[i] != null) anchors.push({ i, s: ax.toS(anchorT[i]) });
  anchors.push({ i: W, s: ax.total });
  // ordenar y quitar duplicados/no crecientes
  const A = [];
  for (const a of anchors.sort((x, y) => x.i - y.i)) { if (!A.length || (a.i > A[A.length - 1].i && a.s >= A[A.length - 1].s)) A.push(a); }
  for (let k = 0; k < A.length - 1; k++) {
    const a = A[k], b = A[k + 1];
    let tot = 0; for (let i = a.i; i < b.i; i++) tot += weight[i];
    let acc = 0;
    for (let i = a.i; i < b.i; i++) { sv[i] = a.s + (b.s - a.s) * (acc / (tot || 1)); acc += weight[i]; }
  }
  sv[W] = ax.total;
  const start = new Float64Array(W + 1);
  for (let i = 0; i < W; i++) start[i] = anchorT[i] != null ? anchorT[i] : ax.fromS(sv[i]);
  start[W] = Math.max(start[W - 1] || 0, segs[segs.length - 1].end);
  for (let i = 1; i <= W; i++) if (start[i] < start[i - 1]) start[i] = start[i - 1];
  return { start, confidence: conf, total: start[W] };
}

// Mapa de tiempos a partir de una pasada en vivo (ensayo): tiempos en que cada palabra cruzó la línea.
export function mapFromRun(crossTimes, W) {
  const start = new Float64Array(W + 1);
  let last = 0, lastI = -1;
  const known = [];
  for (let i = 0; i < W; i++) if (crossTimes[i] != null) known.push(i);
  if (known.length < 2) return null;
  for (let k = 0; k < known.length; k++) {
    const i = known[k]; start[i] = crossTimes[i];
    if (lastI >= 0 && i - lastI > 1) for (let x = lastI + 1; x < i; x++) start[x] = last + (crossTimes[i] - last) * ((x - lastI) / (i - lastI));
    last = crossTimes[i]; lastI = i;
  }
  const rate = (start[lastI] - start[known[0]]) / Math.max(1, lastI - known[0]);
  for (let x = 0; x < known[0]; x++) start[x] = Math.max(0, start[known[0]] - rate * (known[0] - x));
  for (let x = lastI + 1; x <= W; x++) start[x] = start[x - 1] + rate;
  return { start, total: start[W] };
}

// Posición (palabra fraccionaria) a partir de un tiempo y un mapa.
export function posAtTime(start, t) {
  const W = start.length - 1;
  if (t <= start[0]) return 0;
  if (t >= start[W]) return W;
  let lo = 0, hi = W;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (start[mid] <= t) lo = mid; else hi = mid; }
  const d = start[lo + 1] - start[lo];
  return lo + (d > 0 ? (t - start[lo]) / d : 0);
}
export function timeAtPos(start, p) {
  const W = start.length - 1;
  if (p <= 0) return start[0];
  if (p >= W) return start[W];
  const i = Math.floor(p);
  return start[i] + (start[i + 1] - start[i]) * (p - i);
}

// Alineación por sonidos (letra a letra de la clave fonética), para cuando las palabras no se cortan igual:
// letras fonéticas ("bonyur" contra "bonjour"), palabras unidas o partidas al cantar, o reconocimiento con errores.
// Devuelve por unidad {t, end, matched, sim} como alignOffline. Solo marca las unidades con buena coincidencia alrededor.
export function alignChars(recognized, units, heardKey) {
  const res = units.map(() => ({ t: null, end: null, matched: false }));
  // cadena de la letra
  const S = [], Su = [];
  units.forEach((u, k) => { for (const ch of u.key) { S.push(ch); Su.push(k); } });
  // cadena de lo oído, con el tiempo de cada letra (repartido dentro de su palabra)
  const R = [], Rt = [];
  for (const r of recognized) {
    const key = keyFor(r.word, heardKey); if (!key) continue;
    const d = Math.max(0.02, (r.end - r.start) / key.length);
    for (let i = 0; i < key.length; i++) { R.push(key[i]); Rt.push(r.start + i * d); }
  }
  const n = S.length, m = R.length;
  if (!n || !m) return res;
  const VOW = new Set(['a', 'e', 'i', 'o', 'u']);
  const sub = (a, b) => (a === b ? 1 : VOW.has(a) && VOW.has(b) ? -0.3 : -0.8);
  // Needleman–Wunsch con banda alrededor de la diagonal; los extremos de lo oído son gratis (ruido, improvisación)
  const band = Math.max(300, Math.abs(n - m) + 300);
  const W = 2 * band + 1; const center = (i) => Math.round((i * m) / n);
  const dir = new Uint8Array((n + 1) * W);
  let prev = new Float32Array(W).fill(-1e9), cur = new Float32Array(W);
  const GS = -0.6, GR = -0.5;
  // fila 0: saltar lo oído al comienzo no cuesta
  { const c = center(0); for (let j = Math.max(0, c - band); j <= Math.min(m, c + band); j++) { prev[j - c + band] = 0; dir[j - c + band] = 3; } }
  for (let i = 1; i <= n; i++) {
    cur.fill(-1e9); const c = center(i), cp = center(i - 1);
    for (let j = Math.max(0, c - band); j <= Math.min(m, c + band); j++) {
      const o = j - c + band; let best = -1e9, d = 0;
      if (j > 0) { const po = j - 1 - cp + band; if (po >= 0 && po < W) { const v = prev[po] + sub(S[i - 1], R[j - 1]); if (v > best) { best = v; d = 1; } } }
      { const po = j - cp + band; if (po >= 0 && po < W) { const v = prev[po] + GS; if (v > best) { best = v; d = 2; } } }
      if (j > 0 && o > 0) { const v = cur[o - 1] + (i === n ? 0 : GR); if (v > best) { best = v; d = 3; } }
      cur[o] = best; dir[i * W + o] = d;
    }
    [prev, cur] = [cur, prev];
  }
  // final: el mejor punto de la última fila (lo que sobra de lo oído al final es gratis)
  let i = n, j = Math.min(m, center(n) + band), bv = -1e9;
  { const c = center(n); for (let jj = Math.max(0, c - band); jj <= Math.min(m, c + band); jj++) { const v = prev[jj - c + band]; if (v > bv) { bv = v; j = jj; } } }
  const pair = new Int32Array(n).fill(-1);
  while (i > 0) {
    const o = j - center(i) + band; if (o < 0 || o >= W) break;
    const d = dir[i * W + o];
    if (d === 1) { if (S[i - 1] === R[j - 1]) pair[i - 1] = j - 1; i--; j--; } else if (d === 2) i--; else if (d === 3) j--; else break;
  }
  // por unidad: proporción de letras que coinciden, y el tiempo de su primera letra coincidente
  const first = new Int32Array(units.length).fill(-1), cnt = new Int32Array(units.length), len = new Int32Array(units.length);
  for (let k = 0; k < n; k++) { const u = Su[k]; len[u]++; if (pair[k] >= 0) { cnt[u]++; if (first[u] < 0) first[u] = k; } }
  let off = 0;
  units.forEach((u, k) => {
    const ratio = len[k] ? cnt[k] / len[k] : 0;
    if (first[k] >= 0 && ratio >= 0.6 && len[k] >= 2) {
      const kk = first[k]; const lead = kk - off; // letras de la unidad antes de la primera que coincide
      const t = Rt[pair[kk]] - lead * 0.06;
      // y que los vecinos también coincidan (si no, puede ser casualidad)
      const nb = (k > 0 && len[k - 1] ? cnt[k - 1] / len[k - 1] : 1) + (k + 1 < units.length && len[k + 1] ? cnt[k + 1] / len[k + 1] : 1);
      if (nb >= 0.8 || ratio >= 0.85) res[k] = { t, end: null, matched: true, sim: ratio };
    }
    off += len[k];
  });
  let lastT = -1;
  for (const r of res) { if (r.matched) { if (r.t < lastT) { r.matched = false; r.t = null; } else lastT = r.t; } }
  return res;
}

// Une dos alineaciones: la de palabras manda; la de sonidos rellena huecos si cae en orden.
export function mergeAlignments(a, b) {
  const out = a.map((x) => ({ ...x }));
  for (let k = 0; k < out.length; k++) {
    if (out[k].matched || !b[k] || !b[k].matched) continue;
    let lo = -Infinity, hi = Infinity;
    for (let p = k - 1; p >= 0; p--) if (out[p].matched) { lo = out[p].t; break; }
    for (let q = k + 1; q < out.length; q++) if (out[q].matched) { hi = out[q].t; break; }
    if (b[k].t > lo && b[k].t < hi) out[k] = { ...b[k], sim: Math.min(0.8, b[k].sim) };
  }
  return out;
}
