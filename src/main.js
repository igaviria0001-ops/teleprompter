// Teleprompter de discursos: interfaz y flujo completo.
import { parseScript, buildPlan, cleanPastedText, detectLang, fmtTime, wordCount, MARK_HELP, grammarFor, LANGS } from './script.js';

// Idioma: s.lang es el idioma en que se canta o se habla; s.written dice si la letra está escrita de verdad o como suena en español.
const textLang = (s) => (s.written === 'fonetica' && s.lang !== 'es' ? 'es' : (s.lang || 'es'));
const parseFor = (s, text = s.text) => parseScript(text, textLang(s), { speak: s.lang || 'es' });
import { mapFromRun } from './align.js';
import { Prompter } from './prompter.js';
import { MicGraph, syllableNuclei, vocalOnset, speechSegments } from './audio.js';
import { karaokeTimes, lineTempos } from './karaoke.js';
import { beginJob, notifyDone, notificationsOn } from './background.js';
import { newToken, clearToken, cancelToken, isCancelled } from './cancel.js';
import { Recorder, capabilities, QUALITY } from './recorder.js';
import { finalizeTake, repairVideo, compressToSize, exportPreset, splitParts, audioOnly, shareOrDownload, fmtSize, probe, audioEnvelope, shiftAudio, cleanStart } from './exporter.js';
import { idb, uid, getFile, removeFile, persist, storageEstimate, canWritable, newFile } from './storage.js';
import { GuidePlayer, analyzeGuide, audioOnlyBlob, rebuildGuideMap, decodeTo16k } from './guide.js';
import { getModel, LiveRecognizer, modelAvailable, modelInfo } from './voice.js';
import { LiveMatcher } from './align.js';
import { states as permStates, request as permRequest, guideSteps, systemSteps, watch as permWatch } from './perms.js';
import { measureSync, lagFromSeries } from './sync.js';
import { landmarkSeries, detectFrames, ANALYSIS_VERSION, loadLandmarker, LiveCalibrator, analyzeVideo, planCorrection, renderCorrected, GazeRenderer, pickDonorFromVideo, scaleMeasure, previewFrames, __lmForTest, donorToStore, donorFromStore, captureReference } from './gaze.js';

const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, el = app) => el.querySelector(sel);
const $$ = (sel, el = app) => [...el.querySelectorAll(sel)];
let toastT = 0;
export function toast(msg, ms = 2600) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

const ICON = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  rec: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="7"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 12h12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 6v12M6 12h12"/></svg>',
  logo: '<svg class="mark" viewBox="0 0 40 40"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffcf6e"/><stop offset=".5" stop-color="#ffb547"/><stop offset="1" stop-color="#ff8a3d"/></linearGradient></defs><rect x="2" y="2" width="36" height="36" rx="11" fill="#1b181d" stroke="rgba(255,240,225,.14)"/><rect x="9" y="12" width="22" height="3.2" rx="1.6" fill="url(#lg)"/><rect x="9" y="18.4" width="15" height="3.2" rx="1.6" fill="#f4efe7" opacity=".55"/><rect x="9" y="24.8" width="18" height="3.2" rx="1.6" fill="#f4efe7" opacity=".3"/><circle cx="31.5" cy="8.5" r="3" fill="#ff3b47"/></svg>',
  install: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg>',
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0"/></svg>',
  pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2-6 4 12 2-6h6"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7l8-4 8 4v10l-8 4-8-4z"/><path d="M4 7l8 4 8-4M12 11v10"/></svg>',
  wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6.5" width="13" height="11" rx="2.5"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
  sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h3l2-5 4 10 2-5h5"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
};

// ---------------- ajustes ----------------
const DEFAULTS = {
  fontSize: 44, colWidth: 74, lineHeight: 1.35, cuePos: 20, mirrorX: false, mirrorY: false, align: 'left',
  wpm: 140, pauseOnSilence: true, mode: 'voz', showCamera: true, quality: 'equilibrada', countdown: 3, facing: 'user',
  guideVolume: 0.9, guideMix: false, guideFollow: true, audioMode: 'voz', autoTrim: true, cleanHud: true, gazeCalib: true, avShift: -0.08, guideSkipIntro: false, guideMode: 'guia',
};
let settings = { ...DEFAULTS };
async function loadSettings() {
  const s = await idb.get('kv', 'settings').catch(() => null);
  settings = { ...DEFAULTS, ...(s || {}) };
  if (!s) { // primer uso: tamaño cómodo según la pantalla
    const w = Math.min(window.innerWidth, window.innerHeight);
    settings.fontSize = w < 420 ? 36 : w < 800 ? 44 : 54;
    settings.colWidth = window.innerWidth > window.innerHeight ? 46 : 86;
  }
}
const saveSettings = () => idb.put('kv', settings, 'settings').catch(() => {});

// ---------------- guiones ----------------
async function allScripts() { return (await idb.all('scripts')).sort((a, b) => b.updated - a.updated); }
async function getScript(id) { return idb.get('scripts', id); }
async function saveScript(s) { s.updated = Date.now(); await idb.put('scripts', s); return s; }

// ---------------- router ----------------
let cleanup = null;
// ---------- análisis de los ojos en segundo plano (mientras ves la toma) ----------
let pre = null; // { id, promise, progress, running, stop }
const onTake = (id) => location.hash.split('/')[1] === 'toma' && location.hash.split('/')[2] === String(id);
async function getAnalysis(id) {
  const a = await idb.get('blobs', 'an-' + id).catch(() => null);
  return a && a.v >= ANALYSIS_VERSION ? a : null;
}
async function startPreAnalysis(take, file, note) {
  if (pre && pre.id === take.id) { // ya está en marcha o terminó
    if (pre.running) note('Ya estoy buscando tus ojos en este video para que corregir la mirada tarde menos…');
    return;
  }
  if (pre && pre.running) pre.stop = true; // era de otro video
  if (await getAnalysis(take.id)) return;
  const me = { id: take.id, progress: 0, running: true, stop: false };
  pre = me;
  await new Promise((r) => setTimeout(r, 1500)); // que primero cargue la pantalla y el video
  if (me.stop || document.querySelector('.overlay') || !onTake(take.id)) { me.running = false; if (pre === me) pre = null; return; }
  const show = () => { if (onTake(take.id) && me.running) { const el = document.getElementById('preNote'); if (el) el.textContent = `Ya voy buscando tus ojos en este video para que corregir la mirada tarde menos (${Math.round(me.progress * 100)}%).`; } };
  me.promise = (async () => {
    try {
      await loadLandmarker();
      const a = await analyzeVideo(file, (x) => { me.progress = Math.max(me.progress, Math.min(0.99, Math.max(0, x))); }, { shouldStop: () => me.stop });
      await idb.put('blobs', a, 'an-' + take.id).catch(() => {});
      return a;
    } finally { me.running = false; }
  })();
  const iv = setInterval(show, 1000); show();
  me.promise.then(() => { const el = document.getElementById('preNote'); if (el && onTake(take.id)) el.textContent = 'Listo: ya busqué tus ojos en este video. Corregir la mirada será más rápido.'; })
    .catch(() => { if (pre === me) pre = null; const el = document.getElementById('preNote'); if (el) el.textContent = ''; })
    .finally(() => clearInterval(iv));
}
// si vas a grabar o a otra pantalla que use la cámara, dejo libre el equipo
window.addEventListener('hashchange', () => { if (pre && pre.running && !onTake(pre.id)) pre.stop = true; });

async function route() {
  if (cleanup) { try { await cleanup(); } catch (e) { console.warn(e); } cleanup = null; }
  const h = location.hash.replace(/^#\/?/, '');
  const [view, id, extra] = h.split('/');
  window.scrollTo(0, 0);
  if (view === 'guion' && id) return viewEditor(id);
  if (view === 'prompter' && id) return viewPrompter(id, extra === 'grabar');
  if (view === 'toma' && id) return viewReview(id);
  if (view === 'reparar') return viewRepair();
  if (view === 'tomas') return viewTakes();
  if (view === 'permisos') return viewPerms(id);
  if (view === 'bienvenida') return viewWelcome();
  return viewHome();
}
window.addEventListener('hashchange', route);
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

// ---------------- inicio ----------------
async function viewHome() {
  const scripts = await allScripts();
  const takes = (await idb.all('takes')).sort((a, b) => b.created - a.created);
  const excerpt = (t) => esc(t.replace(/\[[^\]]*\]|\/\//g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120));
  app.innerHTML = `
  <div class="page">
    <div class="top">
      <div class="brand">${ICON.logo}<span class="word">Teleprompter</span></div>
      <button class="perm-btn" id="permBtn" aria-label="Permisos"><i class="pd"></i>${ICON.shield}</button>
      <button class="install hide" id="installBtn">${ICON.install}Instalar</button>
    </div>
    <div id="permAlert"></div>
    <section class="hero">
      <span class="tally">Al aire</span>
      <h2 style="margin-top:16px">Tu discurso,<br><em>a tu ritmo.</em></h2>
      <p>Pega lo que vas a decir y léelo mirando a la cámara. El texto sigue tu voz, te espera en las pausas y te entrega el video listo para compartir.</p>
      <div class="cta">
        <button class="btn primary big" id="newBtn">${ICON.pen} Nuevo guion</button>
        <label class="btn big" id="galBtn">${ICON.film} Mejorar un video<input type="file" id="galFile" accept="video/*,.mp4,.mov,.webm" hidden></label>
        <button class="btn big ghost" id="repairBtn">${ICON.wrench} Reparar</button>
      </div>
    </section>
    <div class="sec-t"><h3>Tus guiones</h3>${scripts.length ? `<span>${scripts.length}</span>` : ''}</div>
    <div class="list" id="scripts">
      ${scripts.length ? scripts.map((s) => {
        const p = parseFor(s);
        return `<button class="script-card" data-id="${s.id}">
          <div class="grow">
            <div class="t">${esc(s.title || 'Sin título')}</div>
            ${s.text ? `<div class="ex">${excerpt(s.text)}</div>` : ''}
            <div class="meta"><span class="pill">≈ ${fmtTime(buildPlan(p, settings.wpm).total)}</span><span class="pill">${p.words.length} palabras</span>${s.learned ? '<span class="pill teal">ritmo aprendido</span>' : ''}${s.guide ? '<span class="pill amber">audio de guía</span>' : ''}</div>
          </div>
          <span class="chev">›</span>
        </button>`; }).join('') : '<div class="empty"><b>Aún no hay guiones</b>Crea el primero y pega tu texto: en un minuto estás grabando.</div>'}
    </div>
    ${takes.length ? `<div class="sec-t"><h3>Tus videos</h3><span>${takes.length}</span><span class="grow"></span><button class="btn small ghost" id="takesBtn">Ver todos</button></div>
    <div class="takes-row">${takes.slice(0, 8).map((t) => `<button class="take-card" data-take="${t.id}"><div class="d">${fmtTime(t.duration)}</div><div class="n">${esc(t.name.replace(/\.mp4$/, ''))}</div><div class="meta" style="margin-top:10px"><span class="pill">${fmtSize(t.size)}</span>${t.corrected ? '<span class="pill teal">mirada</span>' : ''}</div></button>`).join('')}</div>` : ''}
  </div>`;
  $$('#scripts [data-id]').forEach((b) => b.onclick = () => go('#/guion/' + b.dataset.id));
  $$('[data-take]').forEach((b) => b.onclick = () => go('#/toma/' + b.dataset.take));
  $('#newBtn').onclick = async () => { const s = await saveScript({ id: uid(), title: '', text: '', lang: 'es', created: Date.now() }); go('#/guion/' + s.id); };
  $('#repairBtn').onclick = () => go('#/reparar');
  $('#galFile').onchange = (e) => { const f = e.target.files[0]; if (f) importVideo(f); };
  const tb = $('#takesBtn'); if (tb) tb.onclick = () => go('#/tomas');
  setupInstallButton($('#installBtn'));
  $('#permBtn').onclick = () => go('#/permisos');
  const ps = await permStates();
  const bad = Object.values(ps).includes('denied'), pending = Object.values(ps).includes('prompt');
  $('#permBtn .pd').className = 'pd ' + (bad ? 'bad' : pending ? 'warn' : Object.values(ps).every((v) => v === 'granted') ? 'ok' : '');
  if (bad) $('#permAlert').innerHTML = `<button class="perm-alert" id="permFix">${ICON.shield}<span class="grow"><b>Falta permiso de ${ps.camera === 'denied' && ps.microphone === 'denied' ? 'cámara y micrófono' : ps.camera === 'denied' ? 'cámara' : 'micrófono'}</b><br>Sin eso no puedo grabarte. Toca aquí y te muestro cómo activarlo.</span><span class="chev">›</span></button>`;
  const fx = $('#permFix'); if (fx) fx.onclick = () => go('#/permisos');
}

// ---------------- bienvenida y permisos ----------------
async function viewWelcome() {
  app.innerHTML = `
  <div class="page welcome">
    <div class="top"><div class="brand">${ICON.logo}<span class="word">Teleprompter</span></div></div>
    <section class="hero"><h2>Antes de empezar,<br><em>dos permisos.</em></h2>
      <p>Para grabarte necesito la cámara, y para seguir tu voz, el micrófono. Todo se queda en tu equipo: nada se sube a internet.</p></section>
    <div class="perm-rows">
      <div class="perm-row"><span class="pi">${ICON.cam}</span><div class="grow"><b>Cámara</b><div class="s">Para grabar tu video y ver cómo sales.</div></div></div>
      <div class="perm-row"><span class="pi">${ICON.mic}</span><div class="grow"><b>Micrófono</b><div class="s">Para el sonido del video y para que el texto siga tu voz.</div></div></div>
    </div>
    <p class="small muted" style="margin:14px 2px">Al tocar el botón, el navegador te preguntará. Elige <b style="color:var(--ink)">Permitir</b> (si te da a escoger, "mientras usas la app").</p>
  </div>
  <div class="bar-bottom"><button class="btn" id="later">Ahora no</button><button class="btn primary" id="allow">${ICON.shield} Permitir</button></div>`;
  const done = async () => { await idb.put('kv', true, 'welcomed'); go('#/'); };
  $('#later').onclick = done;
  $('#allow').onclick = async () => {
    const r = await permRequest();
    if (r.ok) { toast('¡Listo! Cámara y micrófono activados'); return done(); }
    lastPermFail = r; await idb.put('kv', true, 'welcomed'); go('#/permisos');
  };
}

let lastPermFail = null;
const KIND_NAME = { camera: 'la cámara', microphone: 'el micrófono', both: 'la cámara o el micrófono' };
const stepsList = (g) => `<ol class="steps">${g.steps.map((x) => `<li><span>${x}</span></li>`).join('')}</ol>`;
// Explica por qué falló el último intento y qué hacer, según el error exacto.
function failCard(r, ps) {
  if (!r || !r.failed || !r.failed.length) return '';
  const f = r.failed[0];
  const who = KIND_NAME[f.kind] || KIND_NAME.both;
  const retry = `<button class="btn primary" id="retry" style="width:100%;margin-top:10px">Probar de nuevo</button>`;
  if (f.error === 'NotAllowedError' && (ps[f.kind] === 'denied')) return ''; // lo cubre la guía de bloqueados
  let body;
  if (f.error === 'NotAllowedError' && f.silent) {
    const g = systemSteps(f.kind), site = guideSteps();
    body = `<h2><span class="ic">${ICON.shield}</span>El navegador no te preguntó</h2>
      <p class="small muted" style="margin-top:0">${esc(g.title)}. Por eso el aviso no aparece: hay que activarlo en el teléfono.</p>
      ${stepsList(g)}<p class="small muted">${g.alt}</p>${retry}
      <details class="small muted" style="margin-top:12px"><summary>¿Sigue sin funcionar?</summary>
        <p>Si cerraste el aviso varias veces, el navegador deja de preguntar por un tiempo. Restablece los permisos de la página (${esc(site.title.replace(/^En /, 'en '))}):</p>${stepsList(site)}<p>${site.alt}</p></details>`;
  } else if (f.error === 'NotAllowedError') {
    body = `<h2><span class="ic">${ICON.shield}</span>No elegiste Permitir</h2>
      <p class="small muted" style="margin-top:0">El aviso se cerró sin permitir ${who}. Vuelve a intentarlo y, cuando salga el aviso, toca <b style="color:var(--ink)">Permitir</b>.</p>${retry}`;
  } else if (f.error === 'NotReadableError' || f.error === 'AbortError') {
    body = `<h2><span class="ic">${ICON.mic}</span>Otra app está usando ${who}</h2>
      <p class="small muted" style="margin-top:0">Cierra llamadas, notas de voz de WhatsApp, la grabadora u otra app de cámara, y toca Probar de nuevo. Si no se arregla, reinicia el teléfono.</p>${retry}`;
  } else if (f.error === 'NotFoundError' || f.error === 'OverconstrainedError') {
    body = `<h2><span class="ic">${ICON.mic}</span>No encontré ${who}</h2>
      <p class="small muted" style="margin-top:0">Revisa que esté conectado y encendido (si es por cable o Bluetooth) y toca Probar de nuevo.</p>${retry}`;
  } else {
    body = `<h2><span class="ic">${ICON.shield}</span>No pude abrir ${who}</h2>
      <p class="small muted" style="margin-top:0">El navegador respondió: ${esc(f.error)}. Cierra la app del todo, ábrela otra vez y toca Probar de nuevo.</p>${retry}`;
  }
  return `<div class="card fail" style="margin-top:14px">${body}</div>`;
}

const PERM_LABEL = { granted: ['Permitido', 'ok'], prompt: ['Sin decidir', 'warn'], denied: ['Bloqueado', 'bad'], unknown: ['Sin revisar', ''] };
async function viewPerms() {
  let stopWatch = null, testStream = null, raf = 0, actx = null;
  const render = async () => {
    const ps = await permStates();
    const anyDenied = Object.values(ps).includes('denied');
    const allOk = Object.values(ps).every((v) => v === 'granted');
    const g = guideSteps();
    const row = (k, icon, label, why) => { const [t, c] = PERM_LABEL[ps[k]] || PERM_LABEL.unknown; return `<div class="perm-row"><span class="pi">${icon}</span><div class="grow"><b>${label}</b><div class="s">${why}</div></div><span class="pill ${c}">${t}</span></div>`; };
    app.innerHTML = `
    <div class="page">
      <div class="top"><button class="back" id="back">${ICON.back}</button><h1>Permisos</h1></div>
      <div class="perm-rows">
        ${row('camera', ICON.cam, 'Cámara', 'Para grabar tu video.')}
        ${row('microphone', ICON.mic, 'Micrófono', 'Para el sonido y para seguir tu voz.')}
      </div>
      ${allOk ? `<div class="check" style="margin-top:14px">✓ Todo listo: puedes grabar.</div>` : ''}
      ${!allOk ? failCard(lastPermFail, ps) : ''}
      ${!anyDenied && !allOk && !lastPermFail ? `<button class="btn primary big" id="ask" style="width:100%;margin-top:14px">${ICON.shield} Permitir cámara y micrófono</button><p class="small muted">El navegador te preguntará: elige <b style="color:var(--ink)">Permitir</b>.</p>` : ''}
      ${anyDenied ? `<div class="card" style="margin-top:14px"><h2><span class="ic">${ICON.shield}</span>Cómo activarlos</h2>
        <p class="small muted" style="margin-top:0">Los bloqueaste antes, así que el navegador ya no vuelve a preguntar. Pasos ${esc(g.title.replace(/^En /, 'en '))}:</p>
        <ol class="steps">${g.steps.map((x) => `<li><span>${x}</span></li>`).join('')}</ol>
        <p class="small muted">${g.alt}</p>
        <button class="btn primary" id="recheck" style="width:100%">Ya los activé</button></div>` : ''}
      <div class="card"><h2><span class="ic">${ICON.cam}</span>Probar cámara y micrófono</h2>
        <p class="small muted" style="margin-top:0">Mira si te ves y si la barra se mueve cuando hablas.</p>
        <div class="test hide" id="test"><video id="tv" muted playsinline autoplay></video><div class="lvl"><i id="tl"></i></div></div>
        <button class="btn" id="tryBtn">Probar ahora</button></div>
    </div>`;
    $('#back').onclick = () => history.length > 1 ? history.back() : go('#/');
    const tryAsk = async () => { const r = await permRequest(); lastPermFail = r.ok ? null : r; if (r.ok) toast('¡Listo! Permisos activados'); await render(); if (!r.ok) document.querySelector('.card.fail, #recheck')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    const ask = $('#ask'); if (ask) ask.onclick = tryAsk;
    const rt = $('#retry'); if (rt) rt.onclick = tryAsk;
    const rc = $('#recheck'); if (rc) rc.onclick = async () => { const r = await permRequest(); lastPermFail = r.ok ? null : r; if (r.ok) { toast('¡Perfecto! Ya funcionan'); render(); } else toast('Todavía están bloqueados. Revisa los pasos y vuelve a intentar', 4000); };
    $('#tryBtn').onclick = startTest;
  };
  async function startTest() {
    stopTest();
    try { testStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: true }); }
    catch (e) { toast(mediaError(e), 5000); return render(); }
    $('#test').classList.remove('hide'); const v = $('#tv'); v.srcObject = testStream; v.play().catch(() => {});
    actx = new AudioContext(); const an = actx.createAnalyser(); an.fftSize = 512; actx.createMediaStreamSource(testStream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const tick = () => { an.getFloatTimeDomainData(buf); let a = 0; for (const x of buf) a += x * x; const lvl = Math.min(100, Math.sqrt(a / buf.length) * 400); const el = document.getElementById('tl'); if (el) el.style.width = lvl + '%'; raf = requestAnimationFrame(tick); };
    tick();
    $('#tryBtn').textContent = 'Detener prueba'; $('#tryBtn').onclick = () => { stopTest(); render(); };
  }
  function stopTest() { cancelAnimationFrame(raf); if (testStream) testStream.getTracks().forEach((t) => t.stop()); testStream = null; try { actx && actx.close(); } catch (e) { /* nada */ } actx = null; }
  await render();
  stopWatch = await permWatch(() => { if (!testStream) render(); });
  cleanup = () => { stopTest(); stopWatch && stopWatch(); };
}

// Aviso cuando falta un permiso en medio del uso, con los pasos ahí mismo.
function permissionOverlay(onRetry) {
  const g = guideSteps();
  const el = document.createElement('div'); el.className = 'overlay';
  el.innerHTML = `<div class="box" style="text-align:left"><h3 style="text-align:center">Falta un permiso</h3>
    <p style="text-align:center">El navegador tiene bloqueada la cámara o el micrófono. Pasos ${esc(g.title.replace(/^En /, 'en '))}:</p>
    <ol class="steps">${g.steps.map((x) => `<li><span>${x}</span></li>`).join('')}</ol>
    <div class="row" style="margin-top:10px"><button class="btn" id="po-close">Cerrar</button><button class="btn primary grow" id="po-retry">Ya los activé</button></div>
    <button class="btn ghost" id="po-diag" style="width:100%;margin-top:8px">No me deja: ver qué pasa</button></div>`;
  document.body.appendChild(el);
  el.querySelector('#po-close').onclick = () => el.remove();
  el.querySelector('#po-retry').onclick = async () => { el.remove(); onRetry && onRetry(); };
  el.querySelector('#po-diag').onclick = async () => { el.remove(); const r = await permRequest(); lastPermFail = r.ok ? null : r; if (r.ok) { toast('¡Listo! Ya funcionan'); onRetry && onRetry(); } else go('#/permisos'); };
}

// ---------------- instalar ----------------
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; const b = document.getElementById('installBtn'); if (b) b.classList.remove('hide'); });
window.addEventListener('appinstalled', () => { deferredInstall = null; toast('¡Listo! Ya está en tu pantalla de inicio'); const b = document.getElementById('installBtn'); if (b) b.classList.add('hide'); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
function setupInstallButton(btn) {
  if (!btn || isStandalone()) return;
  btn.classList.remove('hide');
  btn.onclick = async () => {
    if (deferredInstall) { deferredInstall.prompt(); const r = await deferredInstall.userChoice.catch(() => null); deferredInstall = null; if (r && r.outcome === 'accepted') btn.classList.add('hide'); return; }
    installHelp();
  };
}
function installHelp() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const inApp = /; wv\)|FBAN|FBAV|Instagram|WhatsApp|Line\//i.test(ua);
  let steps;
  if (inApp) steps = '<ol><li>Toca <b>⋮</b> o el menú de esta ventana.</li><li>Elige <b>Abrir en Chrome</b> (o en el navegador).</li><li>Allí toca otra vez <b>Instalar</b>.</li></ol><p class="small">Desde una app de mensajes solo se crea un acceso directo con el logo del navegador.</p>';
  else if (ios) steps = '<ol><li>Abre esta página en <b>Safari</b>.</li><li>Toca <b>Compartir</b> (el cuadro con la flecha).</li><li>Elige <b>Agregar a pantalla de inicio</b>.</li></ol>';
  else if (android) steps = '<ol><li>Toca <b>⋮</b> arriba a la derecha en Chrome.</li><li>Elige <b>Instalar app</b>. Si solo ves "Agregar a pantalla principal", elige esa y luego <b>Instalar</b>, no "Crear acceso directo".</li></ol><p class="small">Si ya la instalaste, búscala en tus apps como Teleprompter.</p>';
  else steps = '<ol><li>En Chrome o Edge, toca el ícono de <b>instalar</b> al final de la barra de direcciones.</li><li>O abre el menú <b>⋮</b> y elige <b>Instalar Teleprompter</b>.</li></ol>';
  const el = document.createElement('div'); el.className = 'overlay';
  el.innerHTML = `<div class="box"><h3>Instalar la app</h3><p>Queda en tu pantalla de inicio, se abre a pantalla completa y funciona sin internet.</p>${steps}<button class="btn primary" style="width:100%;margin-top:8px">Entendido</button></div>`;
  el.querySelector('button').onclick = () => el.remove(); el.onclick = (e) => { if (e.target === el) el.remove(); };
  document.body.appendChild(el);
}

// ---------------- editor ----------------
async function viewEditor(id) {
  let s = await getScript(id);
  if (!s) return go('#/');
  const guideBlob = s.guide ? await idb.get('blobs', 'guide-' + s.id).catch(() => null) : null;
  app.innerHTML = `
  <div class="page">
    <div class="top"><button class="back" id="back" aria-label="Volver">${ICON.back}</button><span class="grow"></span>
      <button class="btn small ghost bad" id="del">Borrar</button></div>
    <input type="text" class="title-in" id="title" placeholder="Ponle un título…" value="${esc(s.title)}">
    <div class="toolbar">
      <button class="btn" id="paste">Pegar</button>
      <label class="btn">Importar texto<input type="file" id="importTxt" accept=".txt,.md,text/plain" hidden></label>
      <button class="btn" id="clean">Limpiar texto</button>
      <span class="grow"></span>
      <select id="lang" aria-label="Idioma en que se canta o se habla" style="width:auto;min-height:38px;padding:6px 10px">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    </div>
    <div class="card hide" id="writtenRow" style="margin:10px 0 0;padding:12px 14px">
      <div class="small" style="margin-bottom:8px"><b>¿Cómo está escrita la letra?</b> <span id="writtenHint" class="muted"></span></div>
      <div class="seg" id="writtenSeg"><button data-v="real">Como es en <span class="lname"></span></button><button data-v="fonetica">Como suena en español</button></div>
    </div>
    <div class="paper"><textarea class="script" id="text" placeholder="Pega aquí lo que vas a decir.&#10;&#10;Deja una línea vacía entre párrafos. Las marcas de abajo son opcionales: el texto sigue tu voz solo.">${esc(s.text)}</textarea></div>
    <div class="marks" id="marks">
      ${MARK_HELP.map((m) => `<button class="mk-chip" data-m="${esc(m.mark)}" title="${esc(m.label)}">${esc(m.mark)}</button>`).join('')}
    </div>
    <div class="stat" id="stats"></div>
    <details class="more"><summary>¿Qué hace cada marca?</summary>
      <div class="marks-help" style="margin-top:8px">${MARK_HELP.map((m) => `<code>${esc(m.mark)}</code><span>${esc(m.label)}</span>`).join('')}
      <code>línea vacía</code><span>Cambio de párrafo (pausa un poco más)</span></div>
      <p class="small muted">Comas y puntos ya hacen pausas solas. Si usas el modo voz, casi nunca necesitas marcas.</p>
    </details>

    <div class="card" style="margin-top:14px">
      <h2><span class="ic">${ICON.wave}</span>Audio de guía <span class="tag">opcional</span></h2>
      <p class="small muted" style="margin-top:0">Carga un audio o video (MP3, MP4, M4A, WAV…). Lo escuchas de fondo sin que quede en tu video, y la app saca de él los tiempos de tu letra.</p>
      <div id="guideBox"></div>
    </div>

    <div class="card">
      <h2><span class="ic">${ICON.pulse}</span>Tu ritmo</h2>
      <div id="rhythmBox" class="small"></div>
    </div>
  </div>
  <div class="bar-bottom">
    <button class="btn" id="practice">Ensayar</button>
    <button class="btn rec" id="record"><span class="dot"></span> Grabar</button>
  </div>`;
  const ta = $('#text'), title = $('#title'), langSel = $('#lang');
  langSel.value = s.lang || 'es';
  let saveT = 0, langTouched = !!s.langManual;
  const persistNow = async () => { s.text = ta.value; s.title = title.value.trim(); s.lang = langSel.value; s.langManual = langTouched; await saveScript(s); };
  // letra real o fonética (solo tiene sentido si se canta en inglés o francés)
  const renderWritten = () => {
    const l = langSel.value; const row = $('#writtenRow');
    row.classList.toggle('hide', l === 'es');
    $('.lname', row).textContent = (LANGS[l] || '').toLowerCase();
    const w = s.written === 'fonetica' ? 'fonetica' : 'real';
    $$('#writtenSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === w));
    $('#writtenHint').textContent = w === 'fonetica' ? `Escucharé el audio en ${(LANGS[l] || '').toLowerCase()} y lo compararé con cómo lo escribiste.` : '';
  };
  const autoWritten = () => {
    // si el texto está en español pero se canta en otro idioma, seguramente es la letra fonética
    if (s.writtenManual || langSel.value === 'es' || ta.value.length < 40) return;
    const w = detectLang(ta.value) === 'es' ? 'fonetica' : 'real';
    if (w !== (s.written || 'real')) { s.written = w; if (s.guideMap) s.guideStale = true; }
  };
  let renderGuideRef = null;
  $$('#writtenSeg button').forEach((b) => b.onclick = () => { s.written = b.dataset.v; s.writtenManual = true; if (s.guideMap) s.guideStale = true; renderWritten(); schedule(); if (renderGuideRef) renderGuideRef(); });
  renderWritten();
  const schedule = () => { clearTimeout(saveT); saveT = setTimeout(persistNow, 400); renderStats(); };
  const renderStats = () => {
    const p = parseFor({ ...s, lang: langSel.value }, ta.value);
    const plan = buildPlan(p, settings.wpm);
    $('#stats').innerHTML = `<span class="pill"><b>${p.words.length}</b>&nbsp;palabras</span><span class="pill">≈&nbsp;<b>${fmtTime(plan.total)}</b>&nbsp;a ${settings.wpm} por minuto</span>`;
  };
  ta.addEventListener('input', () => {
    if (!langTouched && ta.value.length > 80) { const l = detectLang(ta.value); if (l !== langSel.value) { langSel.value = l; renderWritten(); } }
    if (s.guideMap) s.guideStale = true; if (s.learned) s.learnedStale = true;
    const before = s.written; autoWritten(); if (s.written !== before) renderWritten();
    schedule();
  });
  title.addEventListener('input', schedule);
  langSel.onchange = () => { langTouched = true; if (s.guideMap) s.guideStale = true; s.lang = langSel.value; autoWritten(); renderWritten(); schedule(); if (renderGuideRef) renderGuideRef(); };
  renderStats();
  $('#back').onclick = async () => { await persistNow(); go('#/'); };
  $('#del').onclick = async () => { if (confirm('¿Borrar este guion?')) { await idb.del('scripts', s.id); await idb.del('blobs', 'guide-' + s.id).catch(() => {}); go('#/'); } };
  $('#paste').onclick = async () => {
    try { const t = await navigator.clipboard.readText(); if (!t) return toast('No hay texto copiado'); insertAt(ta, cleanPastedText(t)); schedule(); } catch { toast('Mantén presionado el cuadro y elige Pegar'); ta.focus(); }
  };
  $('#importTxt').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; ta.value = cleanPastedText(await f.text()); if (!title.value) title.value = f.name.replace(/\.[^.]+$/, ''); schedule(); };
  $('#clean').onclick = () => { ta.value = cleanPastedText(ta.value, { dropStageDirections: confirm('¿Quitar también las acotaciones entre paréntesis?') }); schedule(); toast('Texto limpio'); };
  $$('#marks [data-m]').forEach((b) => b.onclick = () => { insertAt(ta, ' ' + b.dataset.m + ' '); schedule(); });
  ta.addEventListener('blur', persistNow);
  cleanup = async () => { try { stopAu(); } catch (e) { /* nada */ } await persistNow(); };

  // ritmo
  const renderRhythm = () => {
    const parts = [];
    if (s.learned) parts.push(`<div class="row"><span class="grow">Ritmo aprendido de tu ensayo del ${new Date(s.learned.date).toLocaleDateString()}${s.learnedStale ? ' <span class="warn">(cambiaste el texto; vuelve a ensayar)</span>' : ''}.</span><button class="btn small" id="forget">Olvidar</button></div>`);
    else parts.push('<p class="muted" style="margin:0">Ensaya una vez con el modo voz y la app guarda tu ritmo para las siguientes veces.</p>');
    parts.push(`<div class="range" style="margin-top:10px"><label class="muted">Velocidad base (si no usas la voz): <b id="wpmv">${settings.wpm}</b> palabras por minuto</label><span></span><input type="range" id="wpm" min="80" max="220" step="5" value="${settings.wpm}"></div>`);
    $('#rhythmBox').innerHTML = parts.join('');
    const f = $('#forget'); if (f) f.onclick = async () => { delete s.learned; await saveScript(s); renderRhythm(); };
    $('#wpm').oninput = (e) => { settings.wpm = +e.target.value; $('#wpmv').textContent = settings.wpm; renderStats(); saveSettings(); };
  };
  renderRhythm();

  // audio de guía
  const renderGuide = (blob) => {
    const box = $('#guideBox');
    if (!s.guide) {
      box.innerHTML = `<label class="btn">Cargar audio o video<input type="file" id="gfile" accept="audio/*,video/*,.mp3,.mp4,.m4a,.wav,.ogg,.webm,.mov,.aac,.flac" hidden></label>`;
      $('#gfile').onchange = async (e) => {
        const f = e.target.files[0]; if (!f) return;
        box.innerHTML = '<p class="muted">Preparando el archivo…</p>';
        try {
          const a = await audioOnlyBlob(f);
          await idb.put('blobs', a, 'guide-' + s.id);
          s.guide = { name: f.name, size: a.size, added: Date.now() }; delete s.guideMap; await saveScript(s);
          renderGuide(a);
        } catch (err) { toast(err.message || 'No pude leer ese archivo'); s.guide = null; renderGuide(); }
      };
      return;
    }
    const gm = s.guideMap;
    box.innerHTML = `
      <div class="row"><b class="grow">${esc(s.guide.name)}</b><button class="btn small ghost" id="gdel">Quitar</button></div>
      <div id="gstate" class="small" style="margin:8px 0"></div>
      <div class="progress hide" id="gprog"><i></i></div>
      <div class="row" style="margin-top:8px">
        <button class="btn small primary" id="galign">${gm ? 'Volver a sacar los tiempos' : 'Sacar los tiempos de la letra'}</button>
        ${gm ? '<button class="btn small" id="gkaraoke">Escuchar con la letra</button>' : ''}
      </div>
      ${gm && gm.unitTimes ? lyricStartBox(gm) : ''}${gm && !gm.karaoke ? '<p class="small muted">Vuelve a sacar los tiempos para el karaoke nuevo: tiempos por sílaba, cuenta atrás y partes rápidas o lentas.</p>' : ''}
      ${gm && !s.guideStale && gm.method === 'voz' && gm.coverage < 0.3 && !gm.phonetic ? `<div class="card" id="askPhon" style="margin:12px 0 0;padding:12px 14px;border-color:rgba(255,181,71,.35)">
        <div class="small"><b>Reconocí pocas palabras.</b> ¿La letra está escrita como suena en español, para una canción en otro idioma?</div>
        <div class="row" style="margin-top:8px;flex-wrap:wrap;gap:6px">
          <button class="btn small" data-phon="en">Sí, se canta en inglés</button><button class="btn small" data-phon="fr">Sí, se canta en francés</button>
          <button class="btn small ghost" data-phon="no">No, es la letra real</button></div></div>` : ''}`;
    const st = $('#gstate');
    $$('[data-phon]').forEach((b) => b.onclick = async () => {
      const v = b.dataset.phon;
      if (v === 'no') { $('#askPhon').remove(); return; }
      s.lang = v; s.written = 'fonetica'; s.writtenManual = true; langTouched = true; langSel.value = v; renderWritten();
      await persistNow(); toast('Listo: vuelvo a sacar los tiempos escuchando el audio en ' + LANGS[v].toLowerCase());
      renderGuide(blob); $('#galign') && $('#galign').click();
    });
    if (gm) {
      const pct = Math.round(gm.coverage * 100);
      const how = gm.phonetic ? `Letra fonética, audio en ${(LANGS[gm.speak] || '').toLowerCase()}: ubiqué el ${pct}% de las palabras por su sonido` : null;
      st.innerHTML = gm.method === 'voz'
        ? `<span class="${pct >= 70 || (gm.karaoke && pct >= 30) ? 'ok' : 'warn'}">${how || `Tiempos listos: reconocí el ${pct}% de las palabras`}</span>${gm.karaoke ? ' y emparejé cada sílaba con el audio' : ' y el resto lo estimé por sílabas'}. Duración ${fmtTime(gm.duration)}.${s.guideStale ? ' <span class="warn">Cambiaste el texto o el idioma; vuelve a sacar los tiempos.</span>' : ''}`
        : gm.karaoke ? `<span class="ok">Tiempos listos: emparejé cada sílaba de la letra con el audio</span>. Duración ${fmtTime(gm.duration)}.${s.guideStale ? ' <span class="warn">Cambiaste el texto o el idioma; vuelve a sacar los tiempos.</span>' : ''}`
        : `<span class="warn">Tiempos estimados por pausas y sílabas</span>. Duración ${fmtTime(gm.duration)}.${s.guideStale ? ' <span class="warn">Cambiaste el texto o el idioma; vuelve a sacar los tiempos.</span>' : ''}`;
    } else st.innerHTML = '<span class="muted">Aún no tiene tiempos. Asegúrate de que la letra de arriba sea la del audio.</span>';
    $('#gdel').onclick = async () => { await idb.del('blobs', 'guide-' + s.id); s.guide = null; delete s.guideMap; await saveScript(s); renderGuide(); };
    $('#galign').onclick = async () => {
      await persistNow();
      const parsed = parseFor(s);
      if (parsed.words.length < 3) return toast('Primero pega la letra del discurso');
      const b = blob || await idb.get('blobs', 'guide-' + s.id);
      const prog = $('#gprog'); prog.classList.remove('hide');
      $('#galign').disabled = true;
      try {
        const res = await analyzeGuide(b, parsed, (msg, p) => { st.textContent = msg; prog.firstElementChild.style.width = Math.round(p * 100) + '%'; });
        s.guideMap = res; s.guideStale = false; await saveScript(s);
        toast(res.karaoke ? 'Listo: cada sílaba quedó con su tiempo' : res.method === 'voz' ? `Listo: reconocí el ${Math.round(res.coverage * 100)}% de tu letra` : 'Listo: tiempos estimados por pausas');
      } catch (err) { console.error(err); toast('No pude analizar la guía: ' + (err.message || err)); }
      renderGuide(b);
    };
    const k = $('#gkaraoke'); if (k) k.onclick = async () => { await persistNow(); settings.guideMode = 'guia'; saveSettings(); go('#/prompter/' + s.id); };
    // inicio de la letra: ajustar, escuchar y marcar al oído
    if (gm && gm.unitTimes) {
      const setStart = async (t) => {
        t = Math.max(0, Math.min((gm.duration || 0) - 0.5, t));
        const parsed = parseFor(s);
        s.guideMap = rebuildGuideMap(parsed, gm, t); await saveScript(s); stopAu(); renderGuide(blob);
      };
      const cur = () => (s.guideMap.lyricStart ?? s.guideMap.start[0]);
      $$('[data-nudge]').forEach((b) => { b.onclick = () => setStart(cur() + Number(b.dataset.nudge)); });
      const rs = $('#greset'); if (rs) rs.onclick = () => setStart(gm.autoStart ?? gm.start[0]);
      const getAu = async () => { if (!guideAu) { const b = blob || await idb.get('blobs', 'guide-' + s.id); guideAu = new Audio(URL.createObjectURL(b)); } return guideAu; };
      $('#glisten').onclick = async () => {
        const a = await getAu(); clearTimeout(guideStopT); a.currentTime = Math.max(0, cur() - 2); a.play();
        guideStopT = setTimeout(() => a.pause(), 5000); toast('Suenan 2 s antes y 3 s después del inicio', 2500);
      };
      const mk = $('#gmark');
      mk.onclick = async () => {
        const a = await getAu();
        if (mk.dataset.on) { const t = a.currentTime - 0.2; a.pause(); delete mk.dataset.on; return setStart(t); }
        clearTimeout(guideStopT); a.currentTime = Math.max(0, cur() - 8); a.play();
        mk.dataset.on = '1'; mk.textContent = 'Toca justo cuando empiece'; mk.classList.add('primary');
      };
    }
  };
  let guideAu = null, guideStopT = 0;
  const stopAu = () => { clearTimeout(guideStopT); if (guideAu) guideAu.pause(); };
  renderGuide(guideBlob);
  renderGuideRef = () => renderGuide(guideBlob);

  const launch = async (rec) => {
    await persistNow();
    if (parseFor(s, ta.value).words.length < 1) return toast('Escribe o pega el texto primero');
    try { await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); } catch (e) { /* no pasa nada */ }
    go('#/prompter/' + s.id + (rec ? '/grabar' : ''));
  };
  $('#practice').onclick = () => launch(false);
  $('#record').onclick = () => launch(true);
}

function insertAt(ta, str) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
  ta.value = ta.value.slice(0, a) + str + ta.value.slice(b);
  ta.selectionStart = ta.selectionEnd = a + str.length; ta.focus();
  ta.dispatchEvent(new Event('input'));
}

// ---------------- teleprompter ----------------
const MODES = [
  { id: 'voz', label: 'Voz', help: 'Sigue tu lectura y te espera en pausas e improvisaciones (con guía: la guía te sigue)' },
  { id: 'ritmo', label: 'Ritmo', help: 'Velocidad fija con tus marcas' },
  { id: 'mapa', label: 'Aprendido', help: 'El ritmo de tu último ensayo o de la guía' },
  { id: 'guia', label: 'Karaoke', help: 'La letra corre sola al ritmo exacto del audio de guía, palabra por palabra' },
  { id: 'manual', label: 'Manual', help: 'Solo se mueve cuando tú lo mueves' },
];

async function viewPrompter(id, recordMode) {
  const s = await getScript(id);
  if (!s) return go('#/');
  const parsed = parseFor(s);
  const plan = buildPlan(parsed, settings.wpm);
  const guideBlob = s.guide ? await idb.get('blobs', 'guide-' + s.id).catch(() => null) : null;
  const guideMap = s.guideMap && !s.guideStale && s.guideMap.start.length === parsed.words.length + 1 ? { start: Float64Array.from(s.guideMap.start), end: s.guideMap.end && s.guideMap.end.length === parsed.words.length ? Float64Array.from(s.guideMap.end) : null } : null;
  const learnedMap = s.learned && s.learned.start.length === parsed.words.length + 1 ? { start: Float64Array.from(s.learned.start) } : null;
  let refMap = learnedMap || guideMap;
  // con audio de guía listo, el modo se recuerda aparte (por defecto karaoke); sin guía, el de siempre
  const MK = guideBlob && guideMap ? 'guideMode' : 'mode';
  if (!settings[MK]) settings[MK] = MK === 'guideMode' ? 'guia' : 'voz';
  if (settings[MK] === 'guia' && !(guideBlob && guideMap)) settings[MK] = 'voz';
  if (settings[MK] === 'mapa' && !refMap) settings[MK] = 'voz';

  app.innerHTML = `
  <div class="stage ${settings.showCamera ? '' : 'nocam'}" id="stage">
    <video class="cam ${settings.facing === 'user' ? 'front' : ''}" id="cam" muted playsinline autoplay></video>
    <div class="viewport" id="vp"><div class="cue"><i></i></div></div>
    <div class="hud topbar">
      <button class="ib" id="exit" aria-label="Salir">${ICON.back}</button>
      <div class="meter" id="meter"><i></i></div>
      <div class="status" id="status">Preparando…</div>
      <span class="timer hide" id="timer">0:00</span>
      <button class="modebtn" id="modeBtn"></button>
    </div>
    <div class="hud botbar">
      <button class="ib" id="restart" aria-label="Volver al inicio">${ICON.restart}</button>
      <button class="ib" id="slower" aria-label="Más lento">${ICON.minus}</button>
      <button class="ib big" id="play" aria-label="Iniciar o pausar">${ICON.play}</button>
      <button class="ib" id="faster" aria-label="Más rápido">${ICON.plus}</button>
      <button class="ib" id="gear" aria-label="Ajustes">${ICON.gear}</button>
      ${recordMode ? `<button class="ib recb" id="recBtn" aria-label="Grabar">${ICON.rec}</button>` : ''}
    </div>
    <div class="pbar"><i id="pfill"></i></div>
    <div class="count hide" id="count"></div>
    <div class="calib hide" id="calib"><b></b><span></span></div>
    <div class="sheet" id="sheet"></div>
  </div>`;
  const stage = $('#stage'), vp = $('#vp'), statusEl = $('#status'), cam = $('#cam');
  const P = new Prompter(vp, parsed, { plan, map: settings[MK] === 'guia' ? guideMap : refMap, settings });
  window.__P = P;
  P.applySettings(settings);
  P.setMode(settings[MK]);
  P.speedMul = 1;

  // ----- audio, cámara, voz -----
  let stream = null, ctx = null, mic = null, recog = null, recorder = null, guide = null, wake = null, mixDest = null;
  let speechLog = []; let recStartPerf = 0; let alive = true;
  const lmReady = recordMode && settings.gazeCalib ? loadLandmarker().catch((e) => { console.warn('detector de rostro', e); return null; }) : null;
  const setStatus = (t) => { statusEl.textContent = t; };
  P.onStatus = setStatus;
  P.onProgress = (f, remain) => { $('#pfill').style.width = (f * 100).toFixed(1) + '%'; };
  P.onEnd = () => { if (!recorder) toast('Llegaste al final'); else setStatus('Fin del texto · toca ■ para terminar'); };

  async function ensureMedia() {
    if (stream) return stream;
    const wantVideo = recordMode || settings.showCamera;
    const processing = settings.audioMode !== 'natural';
    const constraints = {
      audio: { echoCancellation: true, noiseSuppression: processing, autoGainControl: processing, channelCount: 1 },
      video: wantVideo ? { facingMode: settings.facing, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } } : false,
    };
    try { stream = await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      if (wantVideo) { try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); } catch (e2) { throw e2; } } else throw e;
    }
    if (stream.getVideoTracks().length) { cam.srcObject = stream; cam.play().catch(() => {}); }
    ctx = ctx || new AudioContext({ latencyHint: 'interactive' });
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    mic = new MicGraph();
    await mic.attach(stream, ctx);
    P.vad = mic.vad;
    const meter = $('#meter i');
    mic.onLevel = (rms, vad) => { meter.style.height = Math.min(100, Math.sqrt(rms) * 260) + '%'; $('#meter').classList.toggle('voice', vad.speaking); };
    mic.onVadChange = (speaking, now) => { if (recStartPerf) speechLog.push({ t: (now - recStartPerf) / 1000, speaking }); };
    if (guideBlob) await setupGuide();
    return stream;
  }

  async function setupGuide() {
    guide = new GuidePlayer(ctx);
    await guide.load(guideBlob);
    guide.setVolume(settings.guideVolume);
    P.guide = guide; P.guideFollow = settings.guideFollow; P.guideMap = guideMap ? guideMap.start : null;
    if (guideMap) P.setKaraoke(guideMap.start, guideMap.end);
  }

  async function startVoice() {
    if (recog || !mic) return;
    if (!(await modelAvailable(parsed.speak))) { setStatus('Modo voz por silencio (el reconocedor no está en este servidor)'); return; }
    try {
      const model = await getModel(parsed.speak, setStatus);
      if (!alive) return;
      // letra fonética: escucho libre en el idioma que se canta y comparo por sonidos
      const matcher = new LiveMatcher(parsed.units, parsed.heardKey, { loose: parsed.phonetic });
      const u0 = parsed.units.findIndex((x) => x.wi >= Math.floor(P.p));
      matcher.reset(u0 < 0 ? 0 : u0);
      P.matcher = matcher;
      recog = new LiveRecognizer(model, ctx.sampleRate, grammarFor(parsed), (words) => {
        const r = matcher.feed(words);
        if (r && r.moved) P.onVoiceMatch(r.pos, { backward: r.backward });
      });
      mic.onPcm = (pcm, sr) => recog && recog.push(pcm, sr);
      mic.setPcm(true);
      setStatus('Te escucho: empieza a leer');
    } catch (e) { console.warn(e); setStatus('No pude cargar el reconocedor; sigo por silencio'); }
  }
  function stopVoice() { if (mic) mic.setPcm(false); if (recog) recog.stop(); recog = null; P.matcher = null; }

  const ensureForMode = async () => {
    if (['voz', 'ritmo', 'mapa', 'guia'].includes(P.mode) || recordMode) await ensureMedia();
    if (P.mode === 'voz') await startVoice(); else stopVoice();
  };

  // ----- interfaz -----
  const playBtn = $('#play');
  const refreshPlay = () => { playBtn.innerHTML = P.running ? ICON.pause : ICON.play; };
  const modeBtn = $('#modeBtn');
  const refreshMode = () => { modeBtn.textContent = MODES.find((m) => m.id === P.mode).label + ' ▾'; };
  refreshMode();

  let hudT = 0;
  const showHud = () => { stage.classList.remove('clean'); clearTimeout(hudT); if (P.running && settings.cleanHud && recorder) hudT = setTimeout(() => stage.classList.add('clean'), 3000); };

  const showMediaErr = (e) => { if (e && e.name === 'NotAllowedError') permissionOverlay(() => ensureForMode().catch(showMediaErr)); else toast(mediaError(e), 5000); };
  const toggle = async () => {
    if (!P.running) { await ensureForMode().catch(showMediaErr); }
    P.toggle(); refreshPlay(); showHud();
  };
  playBtn.onclick = (e) => { e.stopPropagation(); toggle(); };
  $('#restart').onclick = (e) => { e.stopPropagation(); P.setPos(0); P.ended = false; };
  $('#slower').onclick = (e) => { e.stopPropagation(); adjustSpeed(-1); };
  $('#faster').onclick = (e) => { e.stopPropagation(); adjustSpeed(1); };
  function adjustSpeed(d) {
    P.speedMul = Math.max(0.5, Math.min(2, +(P.speedMul + d * 0.05).toFixed(2)));
    toast(`Velocidad ${Math.round(P.speedMul * 100)}%`, 1000);
  }
  $('#exit').onclick = (e) => { e.stopPropagation(); exitPrompter(); };
  modeBtn.onclick = (e) => { e.stopPropagation(); openSheet('modes'); };
  $('#gear').onclick = (e) => { e.stopPropagation(); openSheet('settings'); };

  // toques y arrastre sobre el texto
  let down = null, moved = false;
  vp.addEventListener('pointerdown', (e) => { down = { y: e.clientY, p: P.p }; moved = false; });
  vp.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dy = e.clientY - down.y;
    if (Math.abs(dy) > 10) { moved = true; P.dragging = true; P.setPos(down.p); P.dragBy(-dy * (settings.mirrorY ? -1 : 1)); }
  });
  const endDrag = () => { if (down && !moved) { if (stage.classList.contains('clean')) showHud(); else if ($('#sheet').classList.contains('on')) closeSheet(); else toggle(); } P.dragging = false; down = null; };
  vp.addEventListener('pointerup', endDrag); vp.addEventListener('pointercancel', () => { P.dragging = false; down = null; });
  vp.addEventListener('wheel', (e) => { P.dragging = true; P.dragBy(e.deltaY * 0.5); clearTimeout(vp._w); vp._w = setTimeout(() => (P.dragging = false), 150); }, { passive: true });

  const onKey = (e) => {
    if (e.target.closest && e.target.closest('.sheet')) return;
    const k = e.key;
    if (k === ' ' || k === 'Enter' || k === 'b' || k === 'B' || k === '.') { e.preventDefault(); toggle(); }
    else if (k === 'ArrowDown' || k === 'PageDown' || k === 'ArrowRight') { e.preventDefault(); P.jumpLines(1); }
    else if (k === 'ArrowUp' || k === 'PageUp' || k === 'ArrowLeft') { e.preventDefault(); P.jumpLines(-1); }
    else if (k === '+' || k === '=') adjustSpeed(1);
    else if (k === '-') adjustSpeed(-1);
    else if (k === 'Escape') { if ($('#sheet').classList.contains('on')) closeSheet(); else exitPrompter(); }
    else if ((k === 'r' || k === 'R') && recordMode) toggleRecord();
    showHud();
  };
  window.addEventListener('keydown', onKey);
  const onResize = () => P.layout();
  window.addEventListener('resize', onResize);

  // ----- hoja de ajustes -----
  const sheet = $('#sheet');
  function closeSheet() { sheet.classList.remove('on'); }
  function openSheet(which) {
    if (which === 'modes') {
      sheet.innerHTML = `<div class="grab"></div><h3>¿Cómo avanza el texto?</h3><div class="list">
        ${MODES.map((m) => {
          const disabled = (m.id === 'guia' && !(guideBlob && guideMap)) || (m.id === 'mapa' && !refMap);
          const why = m.id === 'guia' && !(guideBlob && guideMap) ? 'Carga un audio de guía y saca los tiempos de la letra' : m.id === 'mapa' && !refMap ? 'Ensaya una vez en modo voz o saca los tiempos de una guía' : m.help;
          return `<button class="item${P.mode === m.id ? ' on' : ''}" data-mode="${m.id}" ${disabled ? 'disabled style="opacity:.45"' : ''}><div class="grow"><div class="t">${m.label}${P.mode === m.id ? ' ✓' : ''}</div><div class="s">${esc(why)}</div></div></button>`;
        }).join('')}</div>`;
      $$('[data-mode]', sheet).forEach((b) => b.onclick = async () => {
        if (b.disabled) return;
        const wasRunning = P.running; P.pause();
        settings[MK] = b.dataset.mode; saveSettings();
        if (settings[MK] === 'mapa' || settings[MK] === 'guia' || settings[MK] === 'voz') P.opts.map = settings[MK] === 'guia' ? (guideMap || refMap) : refMap;
        P.setMode(settings[MK]); refreshMode(); closeSheet();
        if (wasRunning) { await ensureForMode(); P.start(); }
        refreshPlay();
      });
    } else {
      sheet.innerHTML = `<div class="grab"></div><h3>Ajustes</h3>
        <div class="sec">Texto</div>
        ${rangeRow('fontSize', 'Tamaño de letra', 22, 96, 1, 'px')}
        ${rangeRow('colWidth', 'Ancho de la columna', 30, 96, 1, '%')}
        ${rangeRow('lineHeight', 'Espacio entre renglones', 1.1, 1.9, 0.05, '')}
        ${rangeRow('cuePos', 'Altura de la línea de lectura', 8, 60, 1, '%')}
        <p class="small muted">Deja la línea de lectura cerca de la cámara y la columna angosta: así los ojos casi no se mueven.</p>
        ${switchRow('align', 'Texto centrado', settings.align === 'center')}
        ${switchRow('mirrorX', 'Espejo horizontal (vidrio de teleprompter)', settings.mirrorX)}
        ${switchRow('mirrorY', 'Espejo vertical', settings.mirrorY)}
        <div class="sec">Ritmo</div>
        ${switchRow('pauseOnSilence', 'Pausar cuando me quedo callado', settings.pauseOnSilence)}
        <div class="sec">Cámara y audio</div>
        ${switchRow('showCamera', 'Verme detrás del texto', settings.showCamera)}
        <label class="f">Cámara</label><div class="seg" data-seg="facing"><button data-v="user">Frontal</button><button data-v="environment">Trasera</button></div>
        <label class="f">Calidad del video</label><div class="seg" data-seg="quality">${Object.entries(QUALITY).map(([k, q]) => `<button data-v="${k}">${q.label}</button>`).join('')}</div>
        <label class="f">Audio</label><div class="seg" data-seg="audioMode"><button data-v="voz">Voz limpia</button><button data-v="natural">Natural (sin filtros)</button></div>
        <label class="f">Cuenta regresiva</label><div class="seg" data-seg="countdown"><button data-v="0">No</button><button data-v="3">3 s</button><button data-v="5">5 s</button></div>
        ${switchRow('cleanHud', 'Ocultar botones mientras grabo', settings.cleanHud)}
        ${switchRow('autoTrim', 'Recortar silencios del inicio y el final', settings.autoTrim)}
        ${switchRow('gazeCalib', 'Calibrar la mirada en la cuenta regresiva', settings.gazeCalib)}
        ${guideBlob ? `<div class="sec">Audio de guía</div>
          ${rangeRow('guideVolume', 'Volumen de la guía', 0, 1, 0.05, '')}
          ${switchRow('guideFollow', 'En modo voz, la guía me sigue y me espera', settings.guideFollow)}
          ${switchRow('guideSkipIntro', 'Saltar la intro de la guía (empezar 2 s antes de la letra)', settings.guideSkipIntro)}
          ${switchRow('guideMix', 'Que la guía también quede en el video', settings.guideMix)}
          <p class="small muted">Usa audífonos para que el micrófono no oiga la guía.</p>` : ''}
        <div class="row" style="margin-top:14px"><button class="btn grow" id="sclose">Listo</button></div>`;
      $$('input[type=range]', sheet).forEach((r) => r.oninput = () => { settings[r.dataset.k] = +r.value; r.previousElementSibling.querySelector('b').textContent = fmtVal(r); P.applySettings(settings); if (r.dataset.k === 'guideVolume' && guide) guide.setVolume(settings.guideVolume); saveSettings(); });
      $$('input[type=checkbox]', sheet).forEach((c) => c.onchange = () => {
        const k = c.dataset.k;
        if (k === 'align') settings.align = c.checked ? 'center' : 'left'; else settings[k] = c.checked;
        if (k === 'showCamera') { stage.classList.toggle('nocam', !settings.showCamera); if (settings.showCamera) ensureMedia().catch(() => {}); }
        if (k === 'guideFollow') P.guideFollow = settings.guideFollow;
        if (k === 'guideMix' && guide) guide.setMixed(settings.guideMix && !!recorder);
        P.applySettings(settings); saveSettings();
      });
      $$('[data-seg]', sheet).forEach((g) => {
        const k = g.dataset.seg;
        $$('button', g).forEach((b) => { b.classList.toggle('on', String(settings[k]) === b.dataset.v); b.onclick = async () => {
          settings[k] = k === 'countdown' ? +b.dataset.v : b.dataset.v; saveSettings();
          $$('button', g).forEach((x) => x.classList.toggle('on', x === b));
          if ((k === 'facing' || k === 'audioMode') && stream && !recorder) { stopMedia(); cam.classList.toggle('front', settings.facing === 'user'); await ensureForMode().catch((e) => toast(mediaError(e))); }
        }; });
      });
      $('#sclose', sheet).onclick = closeSheet;
    }
    sheet.classList.add('on');
  }
  const fmtVal = (r) => (r.dataset.u === '%' || r.dataset.u === 'px' ? r.value + r.dataset.u : r.step < 1 ? (+r.value).toFixed(2) : r.value);
  function rangeRow(k, label, min, max, step, u) { const v = settings[k]; return `<div class="rg"><div class="rg-h"><span>${label}</span><b>${u === '%' || u === 'px' ? v + u : step < 1 ? (+v).toFixed(2) : v}</b></div><input type="range" data-k="${k}" data-u="${u}" min="${min}" max="${max}" step="${step}" value="${v}"></div>`; }
  function switchRow(k, label, on) { return `<label class="switch"><span>${label}</span><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}></label>`; }

  // ----- grabación -----
  let timerT = 0;
  async function toggleRecord() {
    if (recorder && recorder.state === 'recording') return stopRecording();
    try { await ensureMedia(); } catch (e) { return showMediaErr(e); }
    if (P.mode === 'voz') await startVoice();
    const free = await storageEstimate();
    if (free && free.free < 300e6) toast('Queda poco espacio en el equipo; la grabación podría cortarse', 4000);
    await persist();
    recorder = new Recorder();
    recorder.onError = (e) => { console.error(e); toast('La grabación tuvo un problema: ' + (e.message || e), 6000); };
    let audioTrack = stream.getAudioTracks()[0];
    if (guide && settings.guideMix) {
      mixDest = ctx.createMediaStreamDestination();
      ctx.createMediaStreamSource(stream).connect(mixDest);
      guide.connectMix(mixDest); guide.setMixed(true);
      audioTrack = mixDest.stream.getAudioTracks()[0];
    }
    P.pause(); P.setPos(0); P.ended = false; refreshPlay();
    try { await recorder.start(stream, audioTrack, { quality: settings.quality }); }
    catch (e) { console.error(e); recorder = null; return toast('No pude empezar a grabar: ' + (e.message || e), 6000); }
    recStartPerf = performance.now(); speechLog = [];
    try { wake = await navigator.wakeLock?.request('screen'); } catch (e) { /* opcional */ }
    const recBtn = $('#recBtn'); recBtn.classList.add('on'); recBtn.innerHTML = ICON.stop;
    const timer = $('#timer'); timer.classList.remove('hide');
    timerT = setInterval(() => { timer.textContent = fmtTime(recorder ? recorder.elapsed() : 0); }, 250);
    // cuenta regresiva y arranque del texto
    const n = settings.countdown;
    const countEl = $('#count');
    let calibrator = null;
    if (settings.gazeCalib && n >= 3 && lmReady && settings.facing === 'user') { const lm = await lmReady; if (lm) { calibrator = new LiveCalibrator(lm, cam); calibrator.start(); } }
    const calibEl = $('#calib');
    for (let i = n; i > 0; i--) {
      countEl.textContent = i; countEl.classList.remove('hide');
      if (calibrator) {
        const phase = i > 1 ? 'cam' : 'text';
        calibrator.setPhase(phase);
        calibEl.classList.remove('hide');
        calibEl.dataset.phase = phase; calibEl.style.top = phase === 'text' ? `calc(${settings.cuePos}% - 70px)` : '';
        calibEl.querySelector('span').textContent = phase === 'cam' ? 'Mira al lente de la cámara' : 'Ahora mira la línea de lectura';
      }
      await sleep(1000); if (!recorder) { calibrator && calibrator.stop(); return; }
    }
    countEl.classList.add('hide'); calibEl.classList.add('hide');
    if (calibrator) { recorder.meta.calib = calibrator.stop(); recorder.meta.donor = calibrator.donor || null; }
    P.runStart = performance.now(); P.cross.fill(null); P.lastIdx = -1;
    P.start(); refreshPlay(); showHud();
  }

  async function stopRecording() {
    clearInterval(timerT);
    const recBtn = $('#recBtn'); recBtn.classList.remove('on'); recBtn.innerHTML = ICON.rec;
    P.pause(); refreshPlay(); stage.classList.remove('clean');
    const ov = overlay('Preparando tu video…', 'Ordeno el archivo para que muestre la duración correcta. Tarda unos segundos.');
    try {
      const raw = await recorder.stop();
      const rec = recorder; recorder = null;
      learnFromRun(true);
      const dur = raw.meta.seconds;
      let trim = null;
      if (settings.autoTrim) {
        const firstSpeech = speechLog.find((x) => x.speaking);
        const lastQuiet = [...speechLog].reverse().find((x) => !x.speaking);
        const startT = firstSpeech ? Math.max(0, firstSpeech.t - 0.6) : 0;
        let endT = lastQuiet && lastQuiet.t > startT ? Math.min(dur, lastQuiet.t + 0.9) : dur;
        if (speechLog.length && speechLog[speechLog.length - 1].speaking) endT = dur;
        if (endT - startT > 1.5 && (startT > 0.3 || dur - endT > 0.5)) trim = { start: startT, end: endT };
      }
      const title = (s.title || 'Discurso').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60);
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
      const finalName = `${title} ${stamp}.mp4`;
      const avShift = raw.meta.engine === 'webcodecs' ? (settings.avShift ?? -0.08) : 0;
      const { file, info } = await finalizeTake(raw, finalName, { trim, avShift, onProgress: (p) => ov.progress(p) });
      const take = { id: rec.id, scriptId: s.id, calib: raw.meta.calib || null, name: file.name, created: Date.now(), duration: info.duration, size: file.size, width: info.video?.width, height: info.video?.height, recorded: dur, trimmed: !!trim, avShift };
      if (raw.meta.donor) { try { await idb.put('blobs', await donorToStore(raw.meta.donor), 'donor-' + take.id); take.hasDonor = true; } catch (e) { console.warn(e); } }
      if (!(file instanceof File) || !(await getFile(file.name).catch(() => null))) take.blob = true, await idb.put('blobs', file, 'take-' + take.id);
      await idb.put('takes', take);
      ov.close();
      go('#/toma/' + take.id);
    } catch (e) { console.error(e); ov.close(); toast('No pude preparar el video: ' + (e.message || e), 6000); }
  }
  if (recordMode) $('#recBtn').onclick = (e) => { e.stopPropagation(); toggleRecord(); };

  // Aprender el ritmo de esta pasada
  function learnFromRun(silent) {
    if (P.mode !== 'voz') return;
    const cross = P.runCrossTimes();
    const known = cross.filter((x) => x != null).length;
    if (known < Math.max(6, parsed.words.length * 0.6)) return;
    const m = mapFromRun(cross, parsed.words.length);
    if (!m) return;
    s.learned = { start: Array.from(m.start), date: Date.now() }; s.learnedStale = false;
    saveScript(s);
    if (!silent) toast('Guardé tu ritmo de este ensayo');
  }

  function stopMedia() {
    stopVoice();
    if (mic) mic.detach(); mic = null; P.vad = null;
    if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null;
  }
  async function exitPrompter() {
    if (recorder && recorder.state === 'recording') { if (!confirm('¿Salir y descartar esta grabación?')) return; await recorder.cancel(); recorder = null; }
    learnFromRun(false);
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (e) { /* nada */ }
    go('#/guion/' + s.id);
  }

  // ----- bucle -----
  let raf = 0;
  const loop = (now) => { P.frame(now); raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);
  setStatus(recordMode ? 'Toca ● para grabar, o ▶ para probar sin grabar' : 'Toca ▶ o el texto para empezar');
  if (recordMode || settings.showCamera) ensureMedia().then(() => { if (P.mode === 'voz') startVoice(); }).catch((e) => { setStatus(mediaError(e)); showMediaErr(e); });

  cleanup = async () => {
    alive = false; cancelAnimationFrame(raf); clearInterval(timerT);
    window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize);
    if (recorder && recorder.state === 'recording') await recorder.cancel();
    if (guide) guide.pause();
    stopMedia();
    try { wake && wake.release(); } catch (e) { /* nada */ }
    try { ctx && ctx.close(); } catch (e) { /* nada */ }
  };
}

function mediaError(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError') return 'Falta el permiso de cámara o micrófono.';
  if (n === 'NotFoundError') return 'No encontré cámara o micrófono.';
  if (n === 'NotReadableError') return 'Otra app está usando la cámara o el micrófono.';
  return 'No pude abrir la cámara o el micrófono: ' + (e && e.message || e);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtSecs = (t) => { const m = Math.floor(t / 60), x = t - m * 60; return m + ':' + x.toFixed(1).padStart(4, '0').replace('.', ','); };
function lyricStartBox(gm) {
  const cur = gm.lyricStart ?? gm.start[0];
  const auto = gm.autoStart ?? gm.start[0];
  const manual = Math.abs(cur - auto) > 0.05;
  const chips = [-1, -0.2, 0.2, 1].map((d) => '<button class="chip" data-nudge="' + d + '">' + (d > 0 ? '+' : '−') + String(Math.abs(d)).replace('.', ',') + ' s</button>').join('');
  return '<div class="lyric-start" id="gstart">'
    + '<label class="f">¿Dónde empieza la letra?</label>'
    + '<p class="small muted" style="margin:0 0 8px">Lo de antes (intro, música o ruido) suena sin mover el texto. Si no quedó justo, ajústalo aquí.</p>'
    + '<div class="row"><b class="ls-time" id="gst">' + fmtSecs(cur) + '</b>' + (manual ? '<span class="pill">ajustado a mano</span>' : '<span class="pill teal">detectado</span>') + '</div>'
    + '<div class="chips" style="margin-top:8px">' + chips + '</div>'
    + '<div class="row" style="margin-top:8px"><button class="btn small" id="glisten">▶ Escuchar desde ahí</button><button class="btn small" id="gmark">Marcar al oírla</button>'
    + (manual ? '<button class="btn small ghost" id="greset">Volver a lo detectado</button>' : '') + '</div></div>';
}


function overlay(title, text, { onCancel = null } = {}) {
  const el = document.createElement('div'); el.className = 'overlay';
  el.innerHTML = `<div class="box">${onCancel ? `<button class="ov-x" aria-label="Cancelar"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>` : ''}<div class="spinner"></div><h3>${esc(title)}</h3><p>${esc(text)}</p><div class="progress"><i></i></div></div>`;
  document.body.appendChild(el);
  if (onCancel) el.querySelector('.ov-x').onclick = () => { el.remove(); onCancel(); };
  return { progress: (p) => { el.querySelector('.progress i').style.width = Math.round(p * 100) + '%'; }, text: (t) => { el.querySelector('p').textContent = t; }, note: (t) => { const n = document.createElement('p'); n.className = 'small muted'; n.style.marginTop = '12px'; n.textContent = t; el.querySelector('.box').appendChild(n); }, action: (label, fn) => { const b = document.createElement('button'); b.className = 'btn'; b.style.marginTop = '12px'; b.textContent = label; b.onclick = fn; el.querySelector('.box').appendChild(b); }, close: () => el.remove() };
}

// ---------------- revisión y exportación ----------------
async function takeFile(take) {
  if (take.blob) return idb.get('blobs', 'take-' + take.id);
  return getFile(take.name);
}

async function viewReview(id) {
  const take = await idb.get('takes', id);
  if (!take) return go('#/');
  let file;
  try { file = await takeFile(take); } catch { app.innerHTML = '<div class="page"><p>No encontré el archivo de este video.</p></div>'; return; }
  const url = URL.createObjectURL(file);
  const info = await probe(file).catch(() => null);
  const okDur = info && info.duration > 0.5 && Math.abs(info.duration - take.duration) < 2;
  const script = take.scriptId ? await getScript(take.scriptId) : null;
  app.innerHTML = `
  <div class="page">
    <div class="top"><button class="back" id="back">${ICON.back}</button><h1>Tu video</h1></div>
    <div class="monitor"><video class="review" src="${url}" controls playsinline preload="metadata"></video></div>
    <div class="${okDur ? 'check' : 'check warn'}" style="margin:10px 0">${okDur
      ? `✓ Revisado: dura ${fmtTime(info.duration)}, tiene imagen y sonido, y está en MP4 normal (H.264 + AAC) que WhatsApp y la galería leen bien.`
      : 'No pude confirmar la duración. Si al compartirlo se ve mal, usa "Reparar".'}</div>
    <dl class="kv"><dt>Archivo</dt><dd>${esc(file.name || take.name)}</dd><dt>Peso</dt><dd>${fmtSize(file.size)}</dd>
      ${info && info.video ? `<dt>Imagen</dt><dd>${info.video.width}×${info.video.height}</dd>` : ''}
      ${take.trimmed ? '<dt>Recorte</dt><dd>Quité el silencio del inicio y el final</dd>' : ''}</dl>
    <div class="row" style="margin:16px 0"><button class="btn primary big grow" id="share">${ICON.install} Guardar o compartir</button></div>
    <div class="card">
      <h2><span class="ic">${ICON.box}</span>Más opciones</h2>
      <p class="small muted" style="margin-top:0">Para sitios que no aceptan archivos tan grandes.</p>
      <label class="f">Comprimir a un peso máximo</label>
      <div class="row"><div class="chips" id="mbChips">${[10, 16, 25, 50, 100].map((m) => `<button class="chip" data-mb="${m}">${m} MB</button>`).join('')}</div>
        <input type="number" id="mbCustom" placeholder="Otro (MB)" min="2" style="width:120px"><button class="btn small" id="mbGo">Comprimir</button></div>
      <label class="f">Calidad</label>
      <div class="chips">${['alta', 'equilibrada', 'ligera'].map((q) => `<button class="chip" data-q="${q}">${q[0].toUpperCase() + q.slice(1)}</button>`).join('')}</div>
      <label class="f">Dividir en partes</label>
      <div class="row"><input type="number" id="partMb" placeholder="MB por parte" style="width:140px"><input type="number" id="partMin" placeholder="o minutos" style="width:120px"><button class="btn small" id="partGo">Dividir</button></div>
      <label class="f">Otros</label>
      <div class="row"><button class="btn small" id="audio">Solo audio (M4A)</button><button class="btn small" id="link">Compartir por enlace (Drive)</button></div>
      <div id="outBox" style="margin-top:12px"></div>
    </div>
    <div class="card" id="syncCard">
      <h2><span class="ic">${ICON.sync}</span>Voz y boca al mismo tiempo</h2>
      <p class="small muted" style="margin-top:0">Reviso si tu voz va adelantada o atrasada frente a tus labios y la pongo en su sitio. La imagen no se toca.</p>
      <div class="row"><button class="btn primary" id="syncGo">Revisar y corregir</button></div>
      <details class="more"><summary>Ajustar a mano</summary>
        <div class="row" style="margin-top:8px"><input type="number" id="syncMs" placeholder="ms (− = voz antes)" style="width:170px" step="10"><button class="btn small" id="syncManual">Mover la voz</button></div>
        <p class="small muted">Ejemplo: −100 hace que la voz suene una décima de segundo antes.</p></details>
    </div>
    <div class="card" id="gazeCard">
      <h2><span class="ic">${ICON.eye}</span>Corregir la mirada</h2>
      <p class="small muted" style="margin-top:0">Deja tus ojos mirando a la cámara aunque estuvieras leyendo. Respeta parpadeos y miradas a propósito, y se apaga sola si giras mucho la cabeza.</p>
      <label class="f">Modo</label>
      <div class="seg" id="gm"><button data-v="hd" class="on">HD: tus ojos mirando al lente</button><button data-v="iris">Solo mover el iris</button></div>
      <p class="small muted" id="donorNote" style="margin:8px 0 0"></p>
      <div class="row" style="margin-top:8px"><button class="btn small" id="refGo">${ICON.cam} Tomar referencia de mis ojos (3 s)</button></div>
      <div class="range"><label class="small muted">Fuerza: <b id="gsv">100%</b></label><span></span><input type="range" id="gs" min="0" max="100" value="100"></div>
      <label class="switch" style="margin-top:6px"><span>Naturalidad automática (recomendada)</span><input type="checkbox" id="gnAuto" checked></label>
      <div class="range" id="gnRow" style="opacity:.45"><label class="small muted">Naturalidad (movimiento que se conserva): <b id="gnv">automática</b></label><span></span><input type="range" id="gn" min="0" max="35" value="20" disabled></div>
      ${take.calib ? '' : '<div class="range"><label class="small muted">Altura de la mirada (modo iris): <b id="ghv">0</b></label><span></span><input type="range" id="gh" min="-6" max="6" value="0"></div>'}
      <label class="switch" style="margin-top:6px"><span>Corregir también la sincronía de voz y boca</span><input type="checkbox" id="gsync" checked></label>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="gazeGo">Corregir mirada</button>${take.corrected ? '<button class="btn" id="cmp">Ver el original</button>' : ''}</div>
      <p class="small muted" id="gazeNote" style="margin-bottom:0"></p>
      <p class="small muted" id="preNote" style="margin:4px 0 0"></p>
    </div>
    <div class="row">${script ? '<button class="btn" id="again">Grabar otra vez</button>' : ''}<span class="grow"></span><button class="btn ghost bad" id="del">Borrar video</button></div>
  </div>`;
  $('#back').onclick = () => go(script ? '#/guion/' + script.id : '#/');
  $('#share').onclick = () => shareOrDownload(file).then((r) => r === 'downloaded' && toast('Descargado'));
  const ag = $('#again'); if (ag) ag.onclick = () => go('#/prompter/' + script.id + '/grabar');
  $('#del').onclick = async () => { if (!confirm('¿Borrar este video del equipo?')) return; if (take.blob) await idb.del('blobs', 'take-' + take.id); else await removeFile(take.name); idb.del('blobs', 'an-' + take.id).catch(() => {}); await idb.del('takes', take.id); go(script ? '#/guion/' + script.id : '#/'); };
  const out = $('#outBox');
  const job = async (label, fn) => {
    const bg = beginJob(label.replace(/…$/, ''));
    let ended = false; const endBg = () => { if (!ended) { ended = true; bg.end(); } };
    const token = newToken();
    const ov = overlay(label, 'Lo hago aquí mismo en tu equipo, sin subir nada.', { onCancel: () => { cancelToken(token); endBg(); toast('Cancelado'); } });
    ov.note('Para que vaya a toda velocidad, deja la app abierta: usa "Pantalla negra" y deja el teléfono a un lado. Si sales de la app, Android la frena mucho.' + ('Notification' in window && Notification.permission !== 'denied' ? ' Al terminar te aviso con una notificación.' : ''));
    let pocket = null;
    ov.action('Pantalla negra (sigue rápido)', () => {
      // pantalla negra: la app sigue al frente (sin freno de Android), casi no gasta batería y no se apaga sola
      pocket = document.createElement('div'); pocket.className = 'pocket';
      pocket.innerHTML = '<div><b>0%</b><span>Sigo trabajando · toca para volver</span></div>';
      pocket.onclick = () => { pocket.remove(); pocket = null; };
      document.body.appendChild(pocket);
    });
    const setPocket = (p) => { if (pocket) pocket.querySelector('b').textContent = Math.round(p * 100) + '%'; };
    try {
      const res = await fn((p) => { ov.progress(p); bg.progress(p); setPocket(p); }, (t) => ov.text(t));
      if (pocket) { pocket.remove(); pocket = null; }
      clearToken(token);
      if (token.cancelled) return;
      ov.close(); endBg();
      setTimeout(() => notifyDone('Listo: ' + label.replace(/…$/, '').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()), 'Toca para ver el video.', location.hash), 200);
      const files = Array.isArray(res) ? res : [res.file || res];
      out.innerHTML = files.map((f, i) => `<div class="item" style="margin-bottom:6px"><div class="grow"><div class="t">${esc(f.name)}</div><div class="s">${fmtSize(f.size)}</div></div><button class="btn small primary" data-i="${i}">Guardar</button></div>`).join('');
      $$('[data-i]', out).forEach((b) => b.onclick = () => shareOrDownload(files[+b.dataset.i]));
    } catch (e) {
      if (pocket) { pocket.remove(); pocket = null; }
      clearToken(token); ov.close(); endBg();
      if (token.cancelled || isCancelled(e)) return; // lo cancelaste: no hay nada que avisar
      console.error(e); toast(e.message || String(e), 6000); notifyDone('No pude terminar', e.message || String(e), location.hash);
    }
  };
  const doMb = (mb) => { if (!(mb >= 2)) return toast('Escribe un peso de al menos 2 MB'); if (file.size <= mb * 1e6) return toast(`Ya pesa ${fmtSize(file.size)}: cabe sin comprimir`); job(`Comprimiendo a ${mb} MB…`, (p, t) => compressToSize(file, mb, p, t)); };
  $$('#mbChips [data-mb]').forEach((b) => b.onclick = () => doMb(+b.dataset.mb));
  $('#mbGo').onclick = () => doMb(+$('#mbCustom').value);
  $$('[data-q]').forEach((b) => b.onclick = () => job('Ajustando la calidad…', (p) => exportPreset(file, b.dataset.q, p)));
  $('#partGo').onclick = () => { const mb = +$('#partMb').value, min = +$('#partMin').value; if (!mb && !min) return toast('Escribe MB o minutos por parte'); job('Dividiendo en partes…', (p) => splitParts(file, { mb: mb || null, maxSeconds: min ? min * 60 : null }, p)); };
  $('#audio').onclick = () => job('Sacando el audio…', (p) => audioOnly(file, p));
  $('#link').onclick = async () => { toast('Elige Drive en el menú: al terminar de subir, toca "Copiar enlace"', 5000); await shareOrDownload(file); };
  // ----- nuevo video a partir de este -----
  const saveDerived = async (outFile, extra = {}) => {
    const info2 = await probe(outFile);
    const t2 = { ...take, id: uid(), name: outFile.name, size: outFile.size, duration: info2.duration, created: Date.now(), blob: false, ...extra };
    delete t2.hasDonor;
    if (!(await getFile(outFile.name).catch(() => null))) { t2.blob = true; await idb.put('blobs', outFile, 'take-' + t2.id); }
    const d = await idb.get('blobs', 'donor-' + take.id).catch(() => null);
    if (d) { await idb.put('blobs', d, 'donor-' + t2.id); t2.hasDonor = true; }
    await idb.put('takes', t2);
    return t2;
  };
  const baseName = (file.name || take.name).replace(/( \((mirada corregida|sincronizado|\d+)\))*\.(mp4|mov|webm)$/i, '');
  // ----- sincronía -----
  const learnShift = (shift) => {
    // si el video salió de esta app, aprendo el desfase de este teléfono para las próximas grabaciones
    if (take.scriptId && take.avShift != null && Math.abs(shift) >= 0.03) {
      settings.avShift = Math.max(-0.35, Math.min(0.25, (take.avShift || 0) + shift)); saveSettings();
    }
  };
  $('#syncGo').onclick = () => job('Revisando voz y boca…', async (p, t) => {
    t('Miro tus labios y escucho tu voz para ver si van juntos.');
    const anStored = await getAnalysis(take.id);
    const r = await measureSync(file, { maxSec: 40, frames: anStored ? anStored.frames : null, onProgress: (x) => p(x * 0.6) });
    if (!r || r.confidence < 0.45) throw new Error('No pude medirlo bien (hablas poco o no se ve bien la boca). Prueba a mano en "Ajustar a mano".');
    const ms = Math.round(-r.shift * 1000);
    if (Math.abs(r.shift) < 0.03) { learnShift(0); throw new Error('Está bien sincronizado: la diferencia es de ' + Math.abs(ms) + ' ms, no se nota.'); }
    t(`Tu voz iba ${Math.abs(ms)} ms ${ms > 0 ? 'tarde' : 'adelantada'}. La pongo en su sitio.`);
    const { file: f2 } = await shiftAudio(file, r.shift, await uniqueName(`${baseName} (sincronizado).mp4`), (x) => p(0.6 + x * 0.4), { fixStart: true });
    learnShift(r.shift);
    const t2 = await saveDerived(f2, { avShift: (take.avShift || 0) + r.shift });
    setTimeout(() => { go('#/toma/' + t2.id); toast(`Listo: moví la voz ${Math.abs(ms)} ms`, 4000); }, 50);
    return f2;
  });
  $('#syncManual').onclick = () => { const ms = +$('#syncMs').value; if (!ms) return toast('Escribe cuántos milisegundos'); job('Moviendo la voz…', async (p) => {
    const { file: f2 } = await shiftAudio(file, ms / 1000, await uniqueName(`${baseName} (sincronizado).mp4`), p);
    const t2 = await saveDerived(f2, { avShift: (take.avShift || 0) + ms / 1000 });
    setTimeout(() => go('#/toma/' + t2.id), 50); return f2; }); };
  // ----- mirada -----
  const sl = (id, out, f) => { const el = $('#' + id); if (el) el.oninput = () => { $('#' + out).textContent = f(+el.value); }; };
  sl('gs', 'gsv', (v) => v + '%'); sl('gn', 'gnv', (v) => v + '%');
  const gnAuto = $('#gnAuto');
  if (gnAuto) gnAuto.onchange = () => { const on = gnAuto.checked; $('#gn').disabled = on; $('#gnRow').style.opacity = on ? '.45' : '1'; $('#gnv').textContent = on ? 'automática' : $('#gn').value + '%'; }; sl('gh', 'ghv', (v) => (v > 0 ? '+' : '') + v);
  let gmode = 'hd';
  $$('#gm button').forEach((b) => b.onclick = () => { gmode = b.dataset.v; $$('#gm button').forEach((x) => x.classList.toggle('on', x === b)); });
  let donor = null;
  const loadDonor = async () => { const st = await idb.get('blobs', 'donor-' + take.id).catch(() => null); donor = st ? await donorFromStore(st).catch(() => null) : null; };
  await loadDonor();
  const donorNote = () => { $('#donorNote').innerHTML = donor ? '<span class="ok">✓ Tengo una referencia de tus ojos mirando al lente.</span>' : 'Sin referencia: buscaré en el video un momento en que mires al lente. Para el mejor resultado, toma una referencia con la misma luz.'; };
  donorNote();
  $('#refGo').onclick = async () => {
    const r = await referenceOverlay();
    if (!r) return;
    await idb.put('blobs', await donorToStore(r), 'donor-' + take.id);
    take.hasDonor = true; await idb.put('takes', take);
    donor = r; donorNote(); toast('Listo: guardé la referencia de tus ojos');
  };
  let analysis = null;
  // mientras ves el video, ya voy buscando tus ojos en cada cuadro: así "Corregir mirada" luego solo arma el video
  const preNote = (txt) => { const el = $('#preNote'); if (el) el.textContent = txt; };
  if (!take.corrected) startPreAnalysis(take, file, preNote);
  $('#gazeGo').onclick = () => job('Corrigiendo la mirada…', async (p, t) => {
    if (!analysis) analysis = await getAnalysis(take.id);
    if (!analysis && pre && pre.id === take.id && pre.running) {
      t('Paso 1 de 2: termino de buscar tus ojos (ya lo había empezado mientras veías el video).');
      const iv = setInterval(() => p(pre.progress * 0.45), 300);
      try { analysis = await pre.promise; } catch (e) { analysis = null; } finally { clearInterval(iv); }
    }
    if (!analysis) {
      t('Paso 1 de 2: busco tus ojos y tu boca en cada cuadro. Lo hago aquí, sin subir nada.');
      await loadLandmarker();
      analysis = await analyzeVideo(file, (x) => p(x * 0.45));
      // guardo lo encontrado: si vuelves a corregir este video (otra fuerza, HD o iris), me salto este paso
      idb.put('blobs', analysis, 'an-' + take.id).catch(() => {});
    }
    const useHd = gmode === 'hd';
    const planRes = planCorrection(analysis, { strength: +$('#gs').value / 100, naturalness: $('#gnAuto') && $('#gnAuto').checked ? 'auto' : +$('#gn').value / 100, calib: take.calib, heightOffset: $('#gh') ? +$('#gh').value * 0.008 : 0, hd: useHd });
    if (planRes.coverage < 0.3) throw new Error('Casi no encontré tu cara en el video; la corrección no serviría.');
    let d = null, notes = [];
    if (planRes.residualDeg != null) notes.push(`Naturalidad automática: ${Math.round(planRes.naturalness * 100)}%, así lo que queda de tu lectura no pasa de ${String(planRes.residualDeg).replace('.', ',')}° y no se nota.`);
    if (useHd) {
      d = donor || await pickDonorFromVideo(file, analysis, planRes).catch(() => null);
      if (!d) { notes.push('No encontré un momento en que miraras al lente, así que usé el modo iris. Para el modo HD, toca "Tomar referencia de mis ojos".'); planRes.plan.forEach((x) => { if (x) x.hd = 0; }); }
      else if (!donor) notes.push('Usé como referencia un momento del video en que mirabas al lente.');
    }
    let avShift = 0;
    if ($('#gsync').checked) {
      const ae = await audioEnvelope(file).catch(() => null);
      const r = ae && lagFromSeries(analysis.frames.map((f) => ({ t: f.t, gap: f.m && f.m.mouth ? f.m.mouth.gap : null })), ae.env, ae.hop);
      if (r && r.confidence >= 0.45) { const sh = -(r.lag - 0.04); if (Math.abs(sh) >= 0.03) { avShift = sh; notes.push(`También puse la voz en su sitio (iba ${Math.abs(Math.round(sh * 1000))} ms ${sh < 0 ? 'tarde' : 'adelantada'}).`); learnShift(sh); } }
    }
    t(d ? 'Paso 2 de 2: pongo tus ojos mirando al lente y armo el video nuevo.' : 'Paso 2 de 2: muevo el iris y armo el video nuevo.');
    const outName = await uniqueName(`${baseName} (mirada corregida).mp4`);
    let outFile;
    try { outFile = await renderCorrected(file, analysis, planRes, outName, (x) => p(0.45 + x * 0.55), { donor: d, avShift, fixStart: true }); }
    catch (e) {
      if (isCancelled(e)) throw e;
      // el codificador del teléfono se detuvo (suele pasar al salir de la app): vuelvo a armarlo por software
      console.warn('render falló, repito por software', e);
      t('El teléfono detuvo el video a medias; lo vuelvo a armar de otra forma (tarda un poco más).');
      outFile = await renderCorrected(file, analysis, planRes, outName, (x) => p(0.45 + x * 0.55), { donor: d, avShift, fixStart: true, soft: true });
    }
    const t2 = await saveDerived(outFile, { corrected: take.id, avShift: (take.avShift || 0) + avShift });
    if (notes.length) sessionStorage.setItem('gazeNote-' + t2.id, notes.join(' '));
    setTimeout(() => go('#/toma/' + t2.id), 50);
    return outFile;
  });
  { const n = sessionStorage.getItem('gazeNote-' + take.id); if (n) { $('#gazeNote').textContent = n; toast(n, 6000); sessionStorage.removeItem('gazeNote-' + take.id); } }
  const cmp = $('#cmp');
  if (cmp) {
    const orig = await idb.get('takes', take.corrected);
    let origUrl = null, showingOrig = false;
    cmp.onclick = async () => {
      const v = $('video.review'); const tNow = v.currentTime; const playing = !v.paused;
      if (!origUrl && orig) origUrl = URL.createObjectURL(await takeFile(orig));
      showingOrig = !showingOrig;
      v.src = showingOrig ? origUrl : url; v.currentTime = tNow; if (playing) v.play();
      cmp.textContent = showingOrig ? 'Ver el corregido' : 'Ver el original';
    };
  }
  cleanup = () => URL.revokeObjectURL(url);
}

// Pantalla para tomar la referencia de los ojos: cámara frontal, mirar el lente 3 segundos.
async function referenceOverlay() {
  let st;
  try { st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }); }
  catch (e) { toast(mediaError(e), 5000); if (e && e.name === 'NotAllowedError') permissionOverlay(); return null; }
  const el = document.createElement('div'); el.className = 'overlay';
  el.innerHTML = `<div class="box"><h3>Mira el lente de la cámara</h3><p>Con la misma luz del video. Quédate quieto 3 segundos, con los ojos abiertos y natural.</p>
    <div class="test" style="margin:10px 0"><video muted playsinline autoplay style="transform:scaleX(-1)"></video></div>
    <div class="progress"><i></i></div><div class="row" style="margin-top:10px"><button class="btn" id="rc-x">Cancelar</button><button class="btn primary grow" id="rc-go">Empezar</button></div></div>`;
  document.body.appendChild(el);
  const v = el.querySelector('video'); v.srcObject = st; await v.play().catch(() => {});
  const done = (r) => { st.getTracks().forEach((t) => t.stop()); el.remove(); return r; };
  return new Promise((resolve) => {
    el.querySelector('#rc-x').onclick = () => resolve(done(null));
    el.querySelector('#rc-go').onclick = async () => {
      el.querySelector('#rc-go').disabled = true; el.querySelector('h3').textContent = 'Mira el lente… 3, 2, 1';
      try {
        await loadLandmarker();
        const r = await captureReference(v, { seconds: 3, onTick: (x) => { el.querySelector('.progress i').style.width = Math.round(x * 100) + '%'; } });
        if (!r) { toast('No vi bien tus ojos. Busca más luz y vuelve a intentarlo', 5000); return resolve(done(null)); }
        resolve(done(r));
      } catch (e) { console.error(e); toast('No pude tomar la referencia: ' + (e.message || e), 5000); resolve(done(null)); }
    };
  });
}

// Nombre de archivo que no pise otro ya guardado en la app.
async function uniqueName(name) {
  const m = name.match(/^(.*?)(\.[^.]+)?$/); const base = m[1], ext = m[2] || '.mp4';
  for (let i = 1; i < 99; i++) {
    const n = i === 1 ? base + ext : `${base} (${i})${ext}`;
    if (!(await getFile(n).catch(() => null))) return n;
  }
  return `${base} ${uid().slice(0, 5)}${ext}`;
}

// Traer un video de la galería para usar las herramientas (mirada, sincronía, comprimir, partes…).
async function importVideo(f) {
  const ov = overlay('Abriendo tu video…', 'Lo copio dentro de la app para trabajar con él. No se sube a ningún lado.');
  try {
    const info = await probe(f);
    if (!info.video) throw new Error('Ese archivo no tiene imagen.');
    const id = uid();
    const name0 = (f.name || 'Video').replace(/[\\/:*?"<>|]+/g, '').replace(/\.(mov|webm|mkv|m4v)$/i, '.mp4') || 'Video.mp4';
    const name = await uniqueName(name0);
    const take = { id, scriptId: null, imported: true, calib: null, name, created: Date.now(), duration: info.duration, size: f.size, width: info.video.width, height: info.video.height };
    let stored = false;
    try {
      if (await canWritable()) { const h = await newFile(name); const w = await h.createWritable(); await w.write(f); await w.close(); stored = true; }
    } catch (e) { console.warn(e); }
    if (!stored) { take.blob = true; await idb.put('blobs', f, 'take-' + id); }
    await idb.put('takes', take);
    ov.close();
    go('#/toma/' + id);
  } catch (e) { ov.close(); toast('No pude abrir ese video: ' + (e.message || e), 6000); }
}

async function viewTakes() {
  const takes = (await idb.all('takes')).sort((a, b) => b.created - a.created);
  app.innerHTML = `<div class="page"><div class="top"><button class="back" id="back">${ICON.back}</button><h1>Mis videos</h1></div>
    <div class="list">${takes.length ? takes.map((t) => `<button class="script-card" data-id="${t.id}"><div class="grow"><div class="t">${esc(t.name)}</div><div class="s">${fmtTime(t.duration)} · ${fmtSize(t.size)} · ${new Date(t.created).toLocaleString()}</div></div><span class="muted">›</span></button>`).join('') : '<div class="empty">Aún no has grabado videos.</div>'}</div>
    <p class="small muted">Los videos quedan guardados dentro de la app en este equipo hasta que los borres. Guárdalos en la galería o en Drive para tenerlos seguros.</p></div>`;
  $('#back').onclick = () => go('#/');
  $$('[data-id]').forEach((b) => b.onclick = () => go('#/toma/' + b.dataset.id));
}

async function viewRepair() {
  app.innerHTML = `<div class="page"><div class="top"><button class="back" id="back">${ICON.back}</button><h1>Reparar un video</h1></div>
    <p class="lead">Para los videos que muestran una duración falsa (como 0:04) o no dejan adelantar. Lo reordeno sin bajarle calidad y te lo devuelvo listo.</p>
    <label class="btn primary big">${ICON.wrench} Elegir video<input type="file" id="f" accept="video/*,.mp4,.webm,.mov" hidden></label>
    <div id="res" style="margin-top:14px"></div></div>`;
  $('#back').onclick = () => go('#/');
  $('#f').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const token = newToken();
    const ov = overlay('Reparando…', 'Lo hago aquí mismo, sin subir nada.', { onCancel: () => { cancelToken(token); toast('Cancelado'); } });
    try {
      const { file, info } = await repairVideo(f, (p) => ov.progress(p));
      clearToken(token); if (token.cancelled) return;
      ov.close();
      $('#res').innerHTML = `<div class="check">✓ Listo: ahora dura ${fmtTime(info.duration)} y pesa ${fmtSize(file.size)}.</div><div class="row" style="margin-top:10px"><button class="btn primary" id="sv">Guardar o compartir</button></div>`;
      $('#sv').onclick = () => shareOrDownload(file);
    } catch (err) { clearToken(token); ov.close(); if (token.cancelled || isCancelled(err)) return; toast('No pude repararlo: ' + (err.message || err), 6000); }
  };
}

// ---------------- arranque ----------------
(async () => {
  await loadSettings();
  if (!(await idb.get('kv', 'welcomed').catch(() => true)) && !location.hash.replace(/^#\/?/, '')) location.hash = '#/bienvenida';
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // buscar versión nueva al abrir y cada vez que vuelves a la app
      const check = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, 30 * 60 * 1000);
    }).catch(() => {});
    // llegó una versión nueva: recargo solo si no estás grabando ni procesando un video
    let hadController = !!navigator.serviceWorker.controller, pendingReload = false;
    const busy = () => !!document.querySelector('.overlay') || !!document.querySelector('#recBtn.on') || (window.__P && window.__P.running);
    const tryReload = () => { if (!pendingReload) return; if (busy()) return setTimeout(tryReload, 5000); location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!hadController) { hadController = true; return; } pendingReload = true; tryReload(); });
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && typeof e.data.go === 'string' && /^#\/[\w/-]*$/.test(e.data.go)) location.hash = e.data.go; });
  }
  route();
  capabilities().then((c) => { window.__caps = c; });
  window.__voiceModel = modelInfo;
  window.__dbg = { landmarkSeries, preAnalysis: () => pre, beginJob, notifyDone, detectFrames, decodeTo16k, syllableNuclei, vocalOnset, speechSegments, karaokeTimes, lineTempos, rebuildGuideMap, cleanStart, __lmForTest, previewFrames, scaleMeasure, LiveMatcher, lagFromSeries, pickDonorFromVideo, measureSync, audioEnvelope, getModel, analyzeVideo, compressToSize, splitParts, analyzeGuide, parseScript, probe, exportPreset, renderCorrected, planCorrection, GazeRenderer };
})();
