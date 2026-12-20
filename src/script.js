// Guion: marcas de ritmo, palabras, unidades habladas y plan de tiempos.
import { cleanWord, normWord, spokenForms, syllablesEs, syllablesEn, syllablesFr, keyFor } from './text.js';

// Marcas que se pueden escribir (también se insertan con botones).
// [pausa] [pausa 3] [lento] [rápido] [normal] [espera] y // (respiro). Línea vacía = párrafo.
const MARK_RE = /\[(pausa|pause|lento|slow|r[aá]pido|fast|normal|espera|wait)(?:\s+(\d+(?:[.,]\d+)?))?\]|\/\//gi;

export const MARK_HELP = [
  { mark: '//', label: 'Respiro corto' },
  { mark: '[pausa]', label: 'Pausa de 2 s' },
  { mark: '[pausa 3]', label: 'Pausa de los segundos que digas' },
  { mark: '[lento]', label: 'Desde aquí, más despacio' },
  { mark: '[rápido]', label: 'Desde aquí, más rápido' },
  { mark: '[normal]', label: 'Vuelve a la velocidad normal' },
  { mark: '[espera]', label: 'Para hasta que toques o vuelvas a hablar' },
];

const SPEED = { lento: 0.8, slow: 0.8, rapido: 1.25, 'rápido': 1.25, fast: 1.25, normal: 1 };

// Limpieza automática de texto pegado (espacios, viñetas, numeración, guiones partidos).
export function cleanPastedText(t, { dropStageDirections = false } = {}) {
  let s = t.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\ufeff]/g, '');
  s = s.replace(/(\w)-\n(\w)/g, '$1$2'); // palabra partida al final de línea
  s = s.split('\n').map((l) => l.replace(/^\s*(?:[-•▪●◦*]+|\d+[.)])\s+/, '').replace(/[ \t]+/g, ' ').trim()).join('\n');
  if (dropStageDirections) s = s.replace(/\((?![^)]*\d)[^)]{1,80}\)/g, '').replace(/ {2,}/g, ' ');
  // líneas cortadas a mitad de frase (copiadas de PDF): unir si no terminan en signo
  s = s.replace(/([^\n.!?:;…"»)])\n(?=[a-záéíóúñ])/g, '$1 ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

export function detectLang(text) {
  const t = ' ' + text.toLowerCase().replace(/[’']/g, "' ").slice(0, 4000) + ' ';
  const es = (t.match(/ (el|la|los|las|que|de|y|en|un|una|por|para|con|es|se|del|como|pero|yo|mi) /g) || []).length;
  const en = (t.match(/ (the|and|of|to|in|is|that|it|for|on|with|as|this|are|be|you|i|my) /g) || []).length;
  const fr = (t.match(/ (le|les|des|est|et|une|du|pour|pas|qui|dans|avec|je|tu|nous|vous|ce|sur|mais|c'|j'|l'|d'|qu') /g) || []).length;
  if (fr > es * 1.1 && fr > en * 1.1) return 'fr';
  return en > es * 1.2 ? 'en' : 'es';
}

export const LANGS = { es: 'Español', en: 'Inglés', fr: 'Francés' };

// Convierte el texto en párrafos y palabras con sus atributos de ritmo.
// lang: idioma en que está ESCRITA la letra. speak: idioma en que se canta o se habla (si es otro, la letra es fonética:
// escrita como suena en español).
export function parseScript(text, lang = 'es', { speak = null } = {}) {
  const words = [];
  const paras = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  let speed = 1;
  const syl = lang === 'en' ? syllablesEn : lang === 'fr' ? syllablesFr : syllablesEs;
  paras.forEach((p, pi) => {
    const lines = p.split('\n');
    lines.forEach((line, li) => {
      // separar marcas y palabras conservando el orden
      let last = 0; const parts = [];
      line.replace(MARK_RE, (m, kind, num, off) => { parts.push({ t: line.slice(last, off) }); parts.push({ m: m, kind: (kind || '//').toLowerCase(), num }); last = off + m.length; return m; });
      parts.push({ t: line.slice(last) });
      for (const part of parts) {
        if (part.m) {
          const prev = words[words.length - 1];
          const k = part.kind;
          if (k === '//') { if (prev) prev.pauseAfter += 0.45; }
          else if (k === 'pausa' || k === 'pause') { const s = part.num ? parseFloat(part.num.replace(',', '.')) : 2; if (prev) prev.pauseAfter += s; else words.pendingLead = (words.pendingLead || 0) + s; }
          else if (k === 'espera' || k === 'wait') { if (prev) prev.wait = true; }
          else speed = SPEED[k] || 1;
          if (prev) prev.marks.push(part.m);
          continue;
        }
        for (const raw of part.t.split(/\s+/)) {
          if (!raw) continue;
          const spoken = spokenForms(raw, lang);
          const w = {
            i: words.length, text: raw, para: pi, line: li, speed,
            pauseAfter: 0, wait: false, marks: [],
            spoken, syl: Math.max(1, spoken.reduce((a, s) => a + syl(s), 0) || syl(raw)),
          };
          // pausas naturales por puntuación
          if (/[.!?…]["»”')\]]*$/.test(raw)) w.pauseAfter += 0.5;
          else if (/[;:]["»”')\]]*$/.test(raw)) w.pauseAfter += 0.32;
          else if (/[,]["»”')\]]*$/.test(raw)) w.pauseAfter += 0.2;
          else if (/[—–]$/.test(raw)) w.pauseAfter += 0.25;
          words.push(w);
        }
      }
      const last2 = words[words.length - 1];
      if (last2 && li < lines.length - 1) last2.lineBreak = true;
    });
    const lw = words[words.length - 1];
    if (lw && lw.para === pi) { lw.paraEnd = true; lw.pauseAfter += 0.45; }
  });
  const leadPause = words.pendingLead || 0; delete words.pendingLead;
  // unidades habladas (lo que el reconocedor de voz debería oír), con índice de palabra
  const units = [];
  for (const w of words) {
    for (const s of w.spoken) {
      const n = normWord(s);
      if (!n) continue;
      units.push({ wi: w.i, vocab: cleanWord(s), norm: n, key: keyFor(s, lang) });
    }
  }
  const sp = speak || lang;
  const phonetic = sp !== lang;
  // con qué clave se comparan las palabras que oye el reconocedor (del idioma que se canta) con las de esta letra
  const heardKey = phonetic ? (sp === 'fr' ? 'fr' : sp === 'en' ? 'en>es' : 'es') : lang;
  return { words, units, lang, speak: sp, phonetic, heardKey, leadPause };
}

// Vocabulario para limitar el reconocedor a las palabras del guion.
export function grammarFor(parsed) {
  if (parsed.phonetic) return null; // letra fonética: el reconocedor escucha libre en el idioma real
  const set = new Set(parsed.units.map((u) => u.vocab.replace(/['-]/g, '')).filter((w) => w.length > 0));
  return [...set, '[unk]'];
}

// Plan de tiempos: inicio de cada palabra a una velocidad base (palabras por minuto).
export function buildPlan(parsed, wpm = 140) {
  const { words } = parsed;
  const avgSyl = parsed.lang === 'en' ? 1.45 : parsed.lang === 'fr' ? 1.6 : 2.0;
  const base = 60 / wpm;
  const start = new Float64Array(words.length + 1);
  let t = parsed.leadPause || 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    start[i] = t;
    const d = base * (0.45 + 0.55 * (w.syl / avgSyl)) / w.speed;
    t += d + w.pauseAfter;
  }
  start[words.length] = t;
  return { start, total: t, wpm };
}

// Estimación de duración legible: "1:25"
export function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function wordCount(text) {
  return (text.replace(MARK_RE, ' ').match(/\S+/g) || []).length;
}
