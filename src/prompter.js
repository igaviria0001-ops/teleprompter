// Pantalla del teleprompter: dibuja el texto, lo mueve con suavidad y combina los modos de ritmo.
import { posAtTime, timeAtPos } from './align.js';

// Modos: 'voz' (sigue tu lectura), 'ritmo' (marcas y velocidad), 'mapa' (ritmo aprendido o de la guía),
// 'guia' (al tiempo exacto del audio de guía), 'manual'.
export class Prompter {
  constructor(root, parsed, opts) {
    this.root = root; this.parsed = parsed; this.words = parsed.words;
    this.opts = opts; // {plan, map, settings}
    this.mode = 'ritmo';
    this.t = 0;              // reloj virtual sobre el mapa de referencia
    this.p = 0; this.shownY = 0; this.vel = 0; // posición mostrada (palabra fraccionaria) y desplazamiento
    this.running = false; this.waiting = false; this.status = '';
    this.speedMul = 1; this.adaptRate = 1;
    this.vad = null; this.matcher = null; this.guide = null;
    this.everSpoke = false; this.lastNow = 0; this.runStart = 0; this.cross = new Array(this.words.length).fill(null);
    this.lastIdx = -1; this.onStatus = () => {}; this.onProgress = () => {}; this.onEnd = () => {};
    this.dragging = false;
    this.build();
  }

  get ref() { return (this.mode === 'mapa' || this.mode === 'guia' || (this.mode === 'voz' && this.opts.map)) && this.opts.map ? this.opts.map.start : this.opts.plan.start; }

  build() {
    const col = document.createElement('div'); col.className = 'col';
    let para = null, line = null;
    this.spans = [];
    for (const w of this.words) {
      if (!para || w.para !== para._i) { para = document.createElement('p'); para._i = w.para; col.appendChild(para); }
      const s = document.createElement('span'); s.className = 'w'; s.textContent = w.text;
      if (w.marks.length) { const m = document.createElement('i'); m.className = 'mk'; m.textContent = w.marks.map((x) => (x === '//' ? '/' : '·')).join(''); s.appendChild(m); }
      para.appendChild(s); para.appendChild(document.createTextNode(' '));
      if (w.lineBreak) para.appendChild(document.createElement('br'));
      this.spans.push(s);
    }
    const end = document.createElement('div'); end.className = 'end'; end.textContent = 'Fin'; col.appendChild(end);
    this.col = col; this.root.appendChild(col);
    this.layout();
  }

  applySettings(s) {
    const st = this.root.style;
    st.setProperty('--fs', s.fontSize + 'px');
    st.setProperty('--colw', s.colWidth + '%');
    st.setProperty('--lh', s.lineHeight);
    st.setProperty('--cue', s.cuePos + '%');
    this.root.classList.toggle('mirror-x', !!s.mirrorX);
    this.root.classList.toggle('mirror-y', !!s.mirrorY);
    this.root.classList.toggle('align-center', s.align === 'center');
    this.cueFrac = s.cuePos / 100;
    requestAnimationFrame(() => this.layout());
  }

  // Medidas de cada renglón para un desplazamiento continuo.
  layout() {
    const lines = []; const wl = new Int32Array(this.spans.length); const wx = new Float32Array(this.spans.length);
    let cur = null;
    this.spans.forEach((s, i) => {
      const top = s.offsetTop + s.offsetParent?.offsetTop * 0; const left = s.offsetLeft;
      const y = s.offsetTop;
      if (!cur || Math.abs(y - cur.top) > 2) { cur = { top: y, h: s.offsetHeight, x0: left, x1: left + s.offsetWidth, first: i }; lines.push(cur); }
      else cur.x1 = left + s.offsetWidth;
      wl[i] = lines.length - 1; wx[i] = left;
      void top;
    });
    this.lines = lines; this.wl = wl; this.wx = wx;
    this.vh = this.root.clientHeight;
  }

  // y (px) del contenido que debe quedar en la línea de lectura para la posición p.
  yAt(p) {
    const n = this.spans.length; if (!n || !this.lines) return 0;
    const i = Math.max(0, Math.min(n - 1, Math.floor(p))); const f = Math.min(1, Math.max(0, p - i));
    const L = this.lines[this.wl[i]]; const next = this.lines[this.wl[i] + 1];
    const s = this.spans[i];
    const width = Math.max(1, L.x1 - L.x0);
    const prog = Math.min(1, Math.max(0, (this.wx[i] - L.x0 + f * s.offsetWidth) / width));
    const y0 = L.top + L.h / 2; const y1 = next ? next.top + next.h / 2 : y0 + L.h;
    return y0 + (y1 - y0) * prog;
  }

  setMode(m) {
    const keepP = this.p;
    this.mode = m;
    this.t = timeAtPos(this.ref, keepP);
    this.waiting = false;
    if (m === 'guia' && this.guide) this.guide.seek(this.t);
  }

  start() {
    this.running = true; this.waiting = false;
    if (!this.runStart) this.runStart = performance.now();
    if (this.mode === 'guia' && this.guide) { this.guide.seek(this.t); this.guide.play(); }
  }
  pause() { this.running = false; if (this.guide) this.guide.pause(); }
  toggle() { this.running ? this.pause() : this.start(); }

  jumpLines(dl) {
    const i = Math.max(0, Math.min(this.spans.length - 1, Math.round(this.p)));
    const L = Math.max(0, Math.min(this.lines.length - 1, this.wl[i] + dl));
    this.setPos(this.lines[L].first);
  }
  setPos(p) {
    p = Math.max(0, Math.min(this.words.length, p));
    this.p = p; this.t = timeAtPos(this.ref, p); this.waiting = false;
    if (this.matcher) { const u = this.parsed.units.findIndex((x) => x.wi >= Math.floor(p)); this.matcher.reset(u < 0 ? this.parsed.units.length : u); }
    if (this.guide && (this.mode === 'guia' || this.mode === 'voz')) this.guide.seek(this.t);
  }
  dragBy(dyPx) {
    // arrastrar: convierte píxeles en palabras usando la altura de renglón
    const lh = this.lines && this.lines[0] ? this.lines[0].h : 40;
    const i = Math.max(0, Math.min(this.spans.length - 1, Math.floor(this.p)));
    const perLine = Math.max(1, (this.lines[this.wl[i] + 1]?.first ?? this.spans.length) - this.lines[this.wl[i]].first);
    this.setPos(this.p + (dyPx / lh) * perLine);
  }

  // Coincidencia de voz: unidad -> palabra
  onVoiceMatch(unitPos) {
    const u = this.parsed.units[Math.max(0, unitPos - 1)];
    if (!u) return;
    const w = unitPos >= this.parsed.units.length ? this.words.length : u.wi + 1;
    const tTarget = timeAtPos(this.ref, w);
    const now = performance.now();
    // aprender tu velocidad: cuánto avanza el mapa por segundo real
    if (this.lastMatch) {
      const dtReal = (now - this.lastMatch.now) / 1000; const dMap = tTarget - this.lastMatch.t;
      if (dtReal > 0.5 && dMap > 0) { const r = dMap / dtReal; this.adaptRate = Math.max(0.5, Math.min(2, this.adaptRate * 0.75 + r * 0.25)); }
    }
    this.lastMatch = { now, t: tTarget };
    this.voiceTarget = tTarget;
  }

  frame(now) {
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0; this.lastNow = now;
    const ref = this.ref; const W = this.words.length;
    const vad = this.vad;
    const speaking = vad ? vad.speaking : true;
    if (speaking && vad) this.everSpoke = true;
    const silentMs = vad ? vad.silentFor(now) : 0;
    let status = '';
    if (this.running && !this.dragging) {
      if (this.waiting) {
        status = 'En espera: toca o sigue hablando';
        if (vad && speaking && this.everSpoke && this.waitSince && now - this.waitSince > 400) this.waiting = false;
      } else if (this.mode === 'guia' && this.guide) {
        this.t = this.guide.time; status = 'Siguiendo la guía';
      } else if (this.mode === 'manual') {
        status = 'Manual';
      } else if (this.mode === 'voz') {
        const gate = this.opts.settings.pauseOnSilence !== false;
        const off = this.matcher && this.matcher.offScriptSince && now - this.matcher.offScriptSince > 1400 && speaking;
        let r = this.adaptRate * this.speedMul;
        if (gate && vad && silentMs > 450) { r = 0; status = this.everSpoke ? 'Pausa: te espero' : 'Empieza a leer cuando quieras'; }
        else if (off) { r = 0; status = 'Improvisando: te espero'; }
        else status = this.matcher ? 'Siguiendo tu voz' : 'Siguiendo tu voz (sin reconocedor: por silencio)';
        // corrección hacia la última palabra reconocida
        if (this.voiceTarget != null) {
          const err = this.voiceTarget - this.t;
          if (err > 0.25) r += Math.min(3, err * 1.6);           // atrasado: alcanza
          else if (err < -1.2) r *= 0.35;                          // muy adelantado: frena
          if (err > 4) this.t = this.voiceTarget - 0.3;            // salto grande (te saltaste un trozo)
        }
        // nunca adelantarse más de ~6 palabras a lo último oído
        if (this.voiceTarget != null) { const pv = posAtTime(ref, this.voiceTarget); const pNow = posAtTime(ref, this.t); if (pNow > pv + 6) r = 0; }
        this.t += dt * r;
      } else { // ritmo o mapa
        const gate = this.opts.settings.pauseOnSilence && vad;
        if (gate && this.everSpoke && silentMs > 600) status = 'Pausa: te espero';
        else { this.t += dt * this.speedMul; status = this.mode === 'mapa' ? 'Ritmo aprendido' : 'Ritmo con marcas'; }
      }
      // guía siguiendo tu voz
      if (this.guide && this.mode === 'voz' && this.guideFollow) {
        const diff = this.guide.time - this.t;
        if (vad && silentMs > 600) { if (!this.guide.paused) this.guide.pause(); }
        else {
          if (this.guide.paused) { this.guide.seek(this.t); this.guide.play(); }
          if (Math.abs(diff) > 2.5) this.guide.seek(this.t);
          else this.guide.rate = Math.max(0.9, Math.min(1.1, 1 - diff * 0.12));
        }
      }
    } else if (!this.running) status = this.p >= W ? 'Fin' : 'En pausa · toca para seguir';
    if (this.dragging) status = 'Moviendo';
    const maxT = ref[W];
    if (this.t > maxT) this.t = maxT;
    if (!this.dragging) this.p = posAtTime(ref, this.t);
    // marcas de espera
    const i = Math.floor(this.p);
    if (this.running && i !== this.lastIdx) {
      for (let k = Math.max(0, this.lastIdx); k < i && k < W; k++) {
        if (this.cross[k] == null && this.runStart) this.cross[k] = (now - this.runStart) / 1000;
        if (this.words[k].wait && this.mode !== 'guia' && k >= this.lastIdx) { this.waiting = true; this.waitSince = now; this.t = timeAtPos(ref, k + 1); }
      }
    }
    if (i !== this.lastIdx) this.highlight(i);
    this.lastIdx = i;
    if (this.running && this.p >= W && !this.ended) { this.ended = true; this.onEnd(); }
    // desplazamiento suave (resorte críticamente amortiguado)
    const target = this.yAt(this.p);
    const k = 60, c = 2 * Math.sqrt(k);
    if (!this.shownInit) { this.shownY = target; this.shownInit = true; }
    const a = k * (target - this.shownY) - c * this.vel;
    this.vel += a * dt; this.shownY += this.vel * dt;
    if (Math.abs(target - this.shownY) > this.vh) { this.shownY = target; this.vel = 0; }
    const cueY = this.vh * this.cueFrac;
    this.col.style.transform = `translate3d(0, ${(cueY - this.shownY).toFixed(1)}px, 0)`;
    if (status !== this.status) { this.status = status; this.onStatus(status); }
    this.onProgress(this.p / W, Math.max(0, maxT - this.t) / Math.max(0.3, (this.mode === 'voz' ? this.adaptRate : 1) * this.speedMul));
  }

  highlight(i) {
    const prev = this.hl == null ? -1 : this.hl;
    if (i > prev) { for (let k = Math.max(0, prev); k < i && k < this.spans.length; k++) { this.spans[k].classList.add('past'); this.spans[k].classList.remove('now'); } }
    else { for (let k = i; k <= prev && k < this.spans.length; k++) { this.spans[k].classList.remove('past', 'now'); } }
    if (this.spans[i]) this.spans[i].classList.add('now');
    this.hl = i;
  }

  // Mapa de esta pasada (para aprender el ritmo)
  runCrossTimes() { return this.cross; }
}
