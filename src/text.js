// Texto: normalización, números en palabras, sílabas y claves fonéticas.
// Todo es puro (sin DOM) para poder probarlo en Node.

const ACC = { 'á': 'a', 'é': 'e', 'í': 'i', 'ó': 'o', 'ú': 'u', 'ü': 'u', 'à': 'a', 'è': 'e', 'ì': 'i', 'ò': 'o', 'ù': 'u', 'â': 'a', 'ê': 'e', 'î': 'i', 'ô': 'o', 'û': 'u', 'ç': 'c' };

export function stripAccents(s) {
  return s.replace(/[áéíóúüàèìòùâêîôûç]/g, (c) => ACC[c] || c);
}

// Minúsculas, sin signos; conserva tildes (útil para el vocabulario de Vosk).
export function cleanWord(w) {
  return w.toLowerCase().replace(/[^0-9a-záéíóúüñàèìòùâêîôûç'’-]/g, '').replace(/[’]/g, "'").replace(/^[-']+|[-']+$/g, '');
}

// Clave para comparar: sin tildes ni signos.
export function normWord(w) {
  return stripAccents(cleanWord(w)).replace(/['-]/g, '');
}

// ---------- números en palabras ----------
const ES_U = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const ES_D = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const ES_C = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function es999(n) {
  if (n === 100) return ['cien'];
  const out = [];
  const c = Math.floor(n / 100), r = n % 100;
  if (c) out.push(ES_C[c]);
  if (r < 30) { if (r || !c) out.push(ES_U[r]); }
  else { out.push(ES_D[Math.floor(r / 10)]); if (r % 10) out.push('y', ES_U[r % 10]); }
  return out;
}

export function numToWordsEs(n) {
  if (!Number.isFinite(n) || n < 0 || n > 999999999) return null;
  if (n < 1000) return es999(n);
  const out = [];
  const mill = Math.floor(n / 1e6), th = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  if (mill) out.push(...(mill === 1 ? ['un', 'millón'] : [...es999(mill).map((w) => (w === 'uno' ? 'un' : w)), 'millones']));
  if (th) out.push(...(th === 1 ? ['mil'] : [...es999(th).map((w) => (w === 'uno' ? 'un' : w)), 'mil']));
  if (rest) out.push(...es999(rest));
  return out;
}

const EN_U = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_D = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function en999(n) {
  const out = [];
  const c = Math.floor(n / 100), r = n % 100;
  if (c) out.push(EN_U[c], 'hundred');
  if (r < 20) { if (r || !c) out.push(EN_U[r]); }
  else { out.push(EN_D[Math.floor(r / 10)]); if (r % 10) out.push(EN_U[r % 10]); }
  return out;
}
export function numToWordsEn(n) {
  if (!Number.isFinite(n) || n < 0 || n > 999999999) return null;
  if (n < 1000) return en999(n);
  const out = [];
  const mill = Math.floor(n / 1e6), th = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  if (mill) out.push(...en999(mill), 'million');
  if (th) out.push(...en999(th), 'thousand');
  if (rest) out.push(...en999(rest));
  return out;
}

// Palabras "habladas" de un token escrito (para comparar con lo que se oye).
export function spokenForms(token, lang) {
  const raw = token.replace(/[.,](?=\d{3}\b)/g, ''); // 1.000 -> 1000
  const m = raw.match(/^[^0-9]*(\d+)[^0-9]*$/);
  if (m) {
    const n = parseInt(m[1], 10);
    const ws = lang === 'en' ? numToWordsEn(n) : numToWordsEs(n);
    if (ws) return ws;
  }
  const c = cleanWord(token);
  if (!c) return [];
  return c.split('-').filter(Boolean);
}

// ---------- sílabas ----------
const STRONG = 'aeoáéó';
const VOW = 'aeiouáéíóúü';
export function syllablesEs(word) {
  const w = word.toLowerCase().replace(/[^a-záéíóúüñ]/g, '');
  if (!w) return 1;
  let n = 0, prev = '';
  for (let i = 0; i < w.length; i++) {
    const ch = w[i];
    if (VOW.includes(ch)) {
      if (!VOW.includes(prev)) n++;
      else {
        // hiato: dos fuertes, o débil con tilde
        const hiato = (STRONG.includes(prev) && STRONG.includes(ch)) || 'íú'.includes(ch) || 'íú'.includes(prev);
        if (hiato) n++;
      }
    }
    prev = ch;
  }
  return Math.max(1, n);
}
export function syllablesEn(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 1;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const m = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, m ? m.length : 1);
}

// ---------- clave fonética (español, tolerante) ----------
export function phoneticEs(norm) {
  let s = norm;
  s = s.replace(/ch/g, '§').replace(/h/g, '').replace(/§/g, 'ch');
  s = s.replace(/qu([ei])/g, 'k$1').replace(/q/g, 'k');
  s = s.replace(/c([ei])/g, 's$1').replace(/c/g, 'k').replace(/kh/g, 'ch');
  s = s.replace(/g([ei])/g, 'j$1').replace(/gu([ei])/g, 'g$1');
  s = s.replace(/z/g, 's').replace(/v/g, 'b').replace(/w/g, 'u').replace(/ll/g, 'y').replace(/x/g, 'ks').replace(/ñ/g, 'n');
  s = s.replace(/y$/, 'i');
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}
export function phoneticEn(norm) {
  return norm.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/c([eiy])/g, 's$1').replace(/c/g, 'k').replace(/[aeiou]+/g, 'a').replace(/(.)\1+/g, '$1');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

// Parecido 0..1 entre dos claves fonéticas.
export function similarity(ka, kb) {
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const d = levenshtein(ka, kb);
  return Math.max(0, 1 - d / Math.max(ka.length, kb.length));
}
