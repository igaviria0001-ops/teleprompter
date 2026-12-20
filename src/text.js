// Texto: normalización, números en palabras, sílabas y claves fonéticas.
// Todo es puro (sin DOM) para poder probarlo en Node.

const ACC = { 'ë': 'e', 'ï': 'i', 'ÿ': 'y', 'œ': 'oe', 'æ': 'ae', 'á': 'a', 'é': 'e', 'í': 'i', 'ó': 'o', 'ú': 'u', 'ü': 'u', 'à': 'a', 'è': 'e', 'ì': 'i', 'ò': 'o', 'ù': 'u', 'â': 'a', 'ê': 'e', 'î': 'i', 'ô': 'o', 'û': 'u', 'ç': 'c' };

export function stripAccents(s) {
  return s.replace(/[áéíóúüàèìòùâêîôûçëïÿœæ]/g, (c) => ACC[c] || c);
}

// Minúsculas, sin signos; conserva tildes (útil para el vocabulario de Vosk).
export function cleanWord(w) {
  return w.toLowerCase().replace(/[^0-9a-záéíóúüñàèìòùâêîôûçëïÿœæ'’-]/g, '').replace(/[’]/g, "'").replace(/^[-']+|[-']+$/g, '');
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
    const ws = lang === 'en' ? numToWordsEn(n) : lang === 'fr' ? numToWordsFr(n) : numToWordsEs(n);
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

// ---------- francés ----------
const FR_U = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
const FR_D = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];
function fr99(n) {
  if (n < 20) return FR_U[n];
  const d = Math.floor(n / 10), u = n % 10;
  if (d === 7 || d === 9) return FR_D[d] + (u === 1 && d === 7 ? '-et-' : '-') + FR_U[10 + u];
  if (u === 0) return FR_D[d] + (d === 8 ? 's' : '');
  return FR_D[d] + (u === 1 && d < 8 ? '-et-' : '-') + FR_U[u];
}
function fr999(n) {
  const c = Math.floor(n / 100), r = n % 100; const out = [];
  if (c) out.push(c === 1 ? 'cent' : FR_U[c] + '-cent' + (r ? '' : 's'));
  if (r || !c) out.push(fr99(r));
  return out.join('-');
}
export function numToWordsFr(n) {
  if (!Number.isFinite(n) || n < 0 || n > 999999) return null;
  const th = Math.floor(n / 1000), r = n % 1000; const out = [];
  if (th) out.push(th === 1 ? 'mille' : fr999(th) + '-mille');
  if (r || !th) out.push(fr999(r));
  return out.join('-').split('-').filter(Boolean);
}

// Sílabas en francés (habladas): grupos de vocales, sin la "e" muda final.
export function syllablesFr(word) {
  let w = word.toLowerCase().replace(/[^a-zàâäéèêëîïôöûùüÿœæç]/g, '');
  if (!w) return 1;
  w = w.replace(/(?<=[^aeiouyàâéèêëîïôûùü])(e|es|ent)$/, '');
  const m = w.match(/[aeiouyàâäéèêëîïôöûùüÿœæ]+/g);
  return Math.max(1, m ? m.length : 1);
}

// Cómo se escribiría en español lo que suena en francés (aproximado). Sirve para comparar con letras fonéticas.
// Marcas temporales en mayúscula: Y (sonido "y"), S (sonido "sh"), E (e cerrada), N (nasal).
export function translitFr(w) {
  let s = ' ' + w.toLowerCase().replace(/['’]/g, '') + ' ';
  const V = 'aeiouyàâéèêëîïôûùüœ';
  const R = [
    // finales mudos (sobre la escritura original); "·" deja la marca para que la vocal no se vuelva nasal
    [/(?<=[^ ][^ ]*)(er|ez|et)(?= )/g, 'E'],
    [new RegExp(`(?<=[${V}][^ ]*[^${V}h ])(es|ent|e)(?= )`, 'g'), '·'], [/(?<=[iuéy])e(?= )/g, ''],
    [new RegExp(`(?<=[${V}])(s|t|d|x|z|p)(?= )`, 'g'), ''], [/(?<=[nr])(s|t|d)(?= )/g, ''],
    [/qu/g, 'k'], [/gu(?=[eiéèê])/g, 'g'], [/c(?=[eiyéèêë])/g, 's'], [/ç/g, 's'], [/ch/g, 'S'], [/c/g, 'k'], [/g(?=[eiyéèêë])/g, 'Y'], [/j/g, 'Y'],
    [/ph/g, 'f'], [/th/g, 't'], [/gn/g, 'ñ'], [/tion/g, 'sion'],
    [/oeu|œu|œ/g, 'E'], [/ill(?=[aeiouéèêE· ])/g, 'iY'], [/eau/g, 'o'], [/au/g, 'o'], [/oin/g, 'uaN'], [/oi/g, 'ua'], [/où|ou/g, 'u'],
    [/ien(?=[^aeiouyéèêE·hnm]| )/g, 'ieN'],
    [/(ain|ein|aim|in|im|yn)(?=[^aeiouyéèêE·hnm]| )/g, 'aN'], [/(an|am|en|em)(?=[^aeiouyéèêE·hnm]| )/g, 'aN'], [/(on|om)(?=[^aeiouyéèêE·hnm]| )/g, 'oN'], [/un(?=[^aeiouyE·]| )/g, 'aN'],
    [/(ai|ei|ê|è|ë|é)/g, 'E'], [/eu/g, 'E'], [/[âà]/g, 'a'], [/[îï]/g, 'i'], [/[ôö]/g, 'o'], [/[ûùü]/g, 'u'], [/y/g, 'i'],
    [/h/g, ''], [/w/g, 'u'], [/z/g, 's'], [/x/g, 'ks'], [/mm/g, 'm'], [/nn/g, 'n'], [/·/g, ''],
  ];
  for (const [re, to] of R) s = s.replace(re, to);
  return s.trim().replace(/Y/g, 'y').replace(/S/g, 'sh').replace(/E/g, 'e').replace(/N/g, 'n');
}

// Inglés → cómo se escribiría en español (muy aproximado, solo para comparar sonidos).
export function translitEn(w) {
  let s = ' ' + w.toLowerCase().replace(/['’]/g, '') + ' ';
  const R = [
    [/igh/g, 'ai'], [/ough/g, 'o'], [/augh/g, 'o'], [/tion|sion/g, 'Son'], [/ph/g, 'f'], [/th/g, 'd'], [/sh/g, 'S'], [/ch/g, 'ch'],
    [/ck/g, 'k'], [/qu/g, 'kw'], [/wh/g, 'u'], [/ear/g, 'ir'], [/ee|ea|ie/g, 'i'], [/oo/g, 'u'], [/ou|ow(?= )/g, 'au'], [/ai|ay|ey(?= )/g, 'ei'], [/oa|ow/g, 'o'],
    [/(?<=[^aeiou ])a(?=[bcdfgklmnpstvz]e )/g, 'ei'], [/(?<=[^aeiou ])i(?=[bcdfgklmnpstvz]e )/g, 'ai'], [/(?<=[^aeiou ])u(?=[bcdfgklmnpstvz]e )/g, 'iu'], [/(?<= [^aeiou ]*)y(?= )/g, 'ai'],
    [/(?<=[a-zS][a-zS])e(?= )/g, ''], [/c(?=[eiy])/g, 's'], [/c/g, 'k'], [/g(?=[ei])/g, 'Y'], [/j/g, 'Y'], [/y(?= )/g, 'i'], [/ y/g, ' Y'], [/w/g, 'u'], [/x/g, 'ks'], [/z/g, 's'], [/ h/g, ' J'], [/h/g, ''],
  ];
  for (const [re, to] of R) s = s.replace(re, to);
  return s.trim().replace(/Y/g, 'y').replace(/S/g, 'sh').replace(/J/g, 'j');
}

// Clave fonética común: todo termina en "cómo sonaría escrito en español", para poder comparar idiomas y letras fonéticas.
// lang: 'es', 'en', 'fr', o 'en>es' (palabra inglesa comparada con una letra fonética en español).
export function keyFor(word, lang) {
  const c = cleanWord(word); if (!c) return '';
  if (lang === 'fr') return phoneticEs(normWord(translitFr(c)));
  if (lang === 'en>es') return phoneticEs(normWord(translitEn(c)));
  if (lang === 'en') return phoneticEn(normWord(c));
  return phoneticEs(normWord(c));
}
