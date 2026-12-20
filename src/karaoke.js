// Tiempos de karaoke: cada sílaba de la letra se empareja con una vocal real del audio de guía.
// No depende del idioma: usa cuántas sílabas tiene cada palabra, dónde están las vocales en el audio,
// los silencios (donde suelen empezar los versos) y, si las hay, las palabras que el reconocedor oyó con seguridad.
const PUNCT = /[,.;:!?…»”)\]]$/;

// Lista de sílabas de la letra con lo que sabemos de cada una.
function syllableList(words) {
  const L = [];
  words.forEach((w, i) => {
    const prev = words[i - 1];
    const lineStart = i === 0 || !!(prev && (prev.lineBreak || prev.para !== w.para));
    const punctBefore = !!(prev && PUNCT.test(prev.text));
    const sentence = !!(prev && /[.!?…]["»”')\]]*$/.test(prev.text)); // empieza frase: casi siempre después de una pausa
    const n = Math.max(1, w.syl || 1);
    const next = words[i + 1];
    const lineEnd = !next || !!(w.lineBreak || next.para !== w.para);
    // sinalefa: vocal final + vocal inicial de la siguiente palabra se cantan en una sola sílaba
    const vEnd = /[aeiouáéíóúy]$/i.test(w.text.replace(/[^\p{L}]+$/u, '')), vStartNext = next && /^[aeiouáéíóúh]/i.test(next.text.replace(/^[^\p{L}]+/u, ''));
    const vStart = prev && !lineStart && /^[aeiouáéíóúh]/i.test(w.text.replace(/^[^\p{L}]+/u, '')) && /[aeiouáéíóúy]$/i.test(prev.text.replace(/[^\p{L}]+$/u, ''));
    for (let k = 0; k < n; k++) L.push({ wi: i, first: k === 0, last: k === n - 1, lineStart: k === 0 && (lineStart || sentence), punct: k === 0 && punctBefore, lineEnd: k === n - 1 && lineEnd, sina: (k === 0 && vStart) || (k === n - 1 && vEnd && vStartNext && !lineEnd) });
  });
  return L;
}

// nuclei: [{t,on,gap,end}] ordenados. anchors: Map(palabra -> segundo). Devuelve {start, end} o null si no alcanza.
export function karaokeTimes(words, nuclei, { anchors = new Map(), lyricStart = null, duration = 0, forceStart = false } = {}) {
  const W = words.length;
  if (!W) return null;
  let nu = nuclei.filter((x) => lyricStart == null || x.t >= lyricStart - 0.12);
  const syl = syllableList(words);
  const S = syl.length, N = nu.length;
  if (N < Math.max(3, S * 0.3)) return null;
  // primera sílaba de cada palabra con ancla
  const anchorOf = new Float64Array(S).fill(NaN);
  syl.forEach((s, i) => { if (s.first && anchors.has(s.wi)) anchorOf[i] = anchors.get(s.wi); });
  const mc = (i, j) => {
    const s = syl[i], x = nu[j]; const g = x.gap;
    let c = 0;
    if (s.lineStart) c += g >= 0.4 ? -1.2 - Math.min(1, g * 0.3) : g < 0.15 ? 0.4 : 0;
    else if (s.first && s.punct) c += g >= 0.4 ? -0.6 : 0;
    else if (s.first) c += g >= 0.7 ? 0.8 : 0;
    else c += g >= 0.5 ? 1.5 : 0;
    const a = anchorOf[i];
    if (!Number.isNaN(a)) { const d = Math.abs(x.on - a); c += d > 0.35 ? 8 : d * 3; }
    return c;
  };
  const CLEAD = forceStart ? 2 : 0.25, CTAIL = 0.7;
  // vocal que sobra: más barata si es la misma vocal sostenida en otra nota, o un sonido suelto entre silencios ("oh", "yeah")
  const cxOf = nu.map((x, j) => { const after = nu[j + 1] ? nu[j + 1].gap : 9; if (x.weak) return 0.3; if (x.gap >= 0.6 && after >= 0.6) return 0.3; return 0.8 - 0.45 * Math.max(0, ((x.sim || 0) - 0.6) / 0.4); });
  const ck = (i) => (!Number.isNaN(anchorOf[i]) ? 8 : syl[i].lineStart ? 1.5 : syl[i].sina ? 0.3 : 0.55);
  const cols = N + 1;
  const D = new Float32Array((S + 1) * cols);
  const B = new Uint8Array((S + 1) * cols); // 1 empareja, 2 vocal de más, 3 sílaba sin vocal propia
  for (let j = 0; j <= N; j++) { D[j] = j * CLEAD; B[j] = 2; }
  for (let i = 1; i <= S; i++) {
    const row = i * cols, up = (i - 1) * cols;
    D[row] = D[up] + ck(i - 1); B[row] = 3;
    for (let j = 1; j <= N; j++) {
      let best = D[up + j - 1] + mc(i - 1, j - 1), b = 1;
      const x = D[row + j - 1] + cxOf[j - 1]; if (x < best) { best = x; b = 2; }
      const k = D[up + j] + ck(i - 1); if (k < best) { best = k; b = 3; }
      D[row + j] = best; B[row + j] = b;
    }
  }
  let bj = 0, bv = Infinity;
  for (let j = 0; j <= N; j++) { const v = D[S * cols + j] + (N - j) * CTAIL; if (v < bv) { bv = v; bj = j; } }
  // recorrido hacia atrás
  const pick = new Int32Array(S).fill(-1);
  let i = S, j = bj;
  while (i > 0) {
    const b = B[i * cols + j];
    if (b === 1) { pick[i - 1] = j - 1; i--; j--; } else if (b === 2) j--; else i--;
    if (j < 0) break;
  }
  // tiempo de cada sílaba: la de su vocal, o repartida entre las vecinas que sí tienen
  const st = new Float64Array(S).fill(NaN), en = new Float64Array(S).fill(NaN);
  for (let k = 0; k < S; k++) if (pick[k] >= 0) { st[k] = nu[pick[k]].on; en[k] = nu[pick[k]].end ?? nu[pick[k]].t + 0.15; }
  const t0 = lyricStart != null ? lyricStart : (nu[0] ? nu[0].on : 0);
  let prevK = -1;
  for (let k = 0; k <= S; k++) {
    if (k < S && Number.isNaN(st[k])) continue;
    const tb = k < S ? st[k] : Math.max(prevK >= 0 ? en[prevK] : t0, duration || t0 + 0.5);
    const gapN = k - prevK - 1;
    for (let m = 1; m <= gapN; m++) {
      const q = prevK + m;
      // sílaba unida a la anterior (sinalefa o canto ligado): dentro del tramo, repartida en partes iguales
      const a = prevK >= 0 ? st[prevK] : t0; const b2 = tb;
      st[q] = a + ((b2 - a) * m) / (gapN + 1); en[q] = Math.min(b2, st[q] + 0.15);
    }
    prevK = k;
  }
  const start = new Float64Array(W + 1), end = new Float64Array(W);
  syl.forEach((s, k) => { if (s.first) start[s.wi] = st[k]; if (s.last) end[s.wi] = en[k]; });
  // las anclas del reconocedor mandan (oyó esa palabra justo ahí)
  for (const [w, t] of anchors) if (w < W && Math.abs(start[w] - t) < 0.5) start[w] = t;
  start[W] = Math.max(end[W - 1] || 0, start[W - 1] + 0.3);
  for (let w = 1; w <= W; w++) if (start[w] < start[w - 1] + 0.02) start[w] = start[w - 1] + 0.02;
  for (let w = 0; w < W; w++) end[w] = Math.max(start[w] + 0.08, Math.min(end[w], start[w + 1]));
  return { start, end, matched: pick.reduce((a, v) => a + (v >= 0 ? 1 : 0), 0) / S };
}

// Velocidad de cada verso (sílabas por segundo cantado) comparada con la normal de la canción.
export function lineTempos(words, start, end) {
  const lines = []; let cur = null;
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (!cur || (prev && (prev.lineBreak || prev.para !== w.para))) { cur = { first: i, last: i, syl: 0, dur: 0 }; lines.push(cur); }
    cur.last = i; cur.syl += Math.max(1, w.syl || 1);
    const e = end ? end[i] : start[i + 1]; cur.dur += Math.max(0.05, Math.min(3, e - start[i]));
  });
  const rates = lines.map((l) => l.syl / Math.max(0.2, l.dur));
  const med = rates.slice().sort((a, b) => a - b)[Math.floor(rates.length / 2)] || 1;
  return lines.map((l, k) => ({ ...l, rate: rates[k], rel: rates[k] / med, tag: lines.length >= 3 && l.syl >= 4 ? (rates[k] / med >= 1.25 ? 'rápido' : rates[k] / med <= 0.78 ? 'lento' : '') : '' }));
}
