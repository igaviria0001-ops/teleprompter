// Pantalla del teleprompter: dibuja el texto, lo mueve con suavidad y combina los modos de ritmo.
import { posAtTime, timeAtPos } from './align.js';
import { lineTempos } from './karaoke.js';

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
      const s = document.createElement('span'); s.className = 'w'; s.textContent = w.text; s.dataset.t = w.text;
      if (w.marks.length) { const m = document.createElement('i'); m.className = 'mk'; m.textContent = w.marks.map((x) => (x === '//' ? '/' : '·')).join(''); s.appendChild(m); }
      para.appendChild(s); para.appendChild(document.createTextNode(' '));
      if (w.lineBreak) para.appendChild(document.createElement('br'));
      this.spans.push(s);
    }
    const end = document.createElement('div'); end.className = 'end'; end.textContent = 'Fin'; col.appendChild(end);
    this.col = col; this.root.appendChild(col);
    const kc = document.createElement('div'); kc.className = 'kcount'; kc.innerHTML = '<b></b><span></span>'; this.root.appendChild(kc); this.kc = kc;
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
    if (this.mode === 'guia' && this.guide) {
      const skip = this.opts.settings && this.opts.settings.guideSkipIntro;
      this.guide.seek(this.p < 0.5 ? (skip ? Math.max(0, this.lyricStart() - 2) : 0) : this.t); this.guide.play();
    }
    if (this.mode === 'voz' && this.guide && this.guideFollow) {
      const skip = this.opts.settings && this.opts.settings.guideSkipIntro;
      const from = this.p < 0.5 ? (skip ? Math.max(0, this.lyricStart() - 2) : 0) : Math.max(0, this.guideTimeAt(this.p) - 1);
      this.voiceAt = null; this.voiceTarget = null; this.guideWait = false; this.guide.seek(from); this.guide.play();
    }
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

  // Coincidencia de voz: unidad -> palabra.
  // El reconocedor entrega cada palabra con algo de retraso (≈0,3–0,6 s), así que guardo cuándo llegó
  // para proyectar dónde vas de verdad mientras sigues hablando.
  onVoiceMatch(unitPos, info = {}) {
    const u = this.parsed.units[Math.max(0, unitPos - 1)];
    if (!u) return;
    const w = unitPos >= this.parsed.units.length ? this.words.length : u.wi + 1;
    const tTarget = timeAtPos(this.ref, w);
    const now = performance.now();
    // aprender tu velocidad real: ventana de las últimas coincidencias (más estable que dos puntos sueltos)
    const H = this.matchHist || (this.matchHist = []);
    if (tTarget > (H.length ? H[H.length - 1].t : -1)) { H.push({ now, t: tTarget }); while (H.length > 8 || (H.length > 2 && now - H[0].now > 7000)) H.shift(); }
    if (H.length >= 3) {
      const a = H[0], b = H[H.length - 1]; const dtReal = (b.now - a.now) / 1000 - this.silentSum(a.now, b.now);
      if (dtReal > 0.8) { const r = (b.t - a.t) / dtReal; if (r > 0) this.adaptRate = Math.max(0.5, Math.min(2.6, this.adaptRate * 0.55 + r * 0.45)); }
    }
    if (info.backward) this.backJump = { t: tTarget, at: now };
    this.voiceTarget = tTarget; this.voiceAt = now;
  }
  // segundos de silencio entre dos instantes (para no contar las pausas como lentitud)
  silentSum(a, b) {
    const L = this.silLog || []; let s = 0;
    for (const [s0, s1] of L) { const x = Math.max(a, s0), y = Math.min(b, s1 ?? b); if (y > x) s += (y - x) / 1000; }
    return s;
  }

  // Karaoke: fin de cada palabra (para no estirarla sobre los silencios) y velocidad de cada verso.
  setKaraoke(start, end) {
    this.karEnd = end && end.length === this.words.length ? Float64Array.from(end) : null;
    this.col.querySelectorAll('.tempo').forEach((x) => x.remove());
    if (!start) return;
    for (const l of lineTempos(this.words, start, this.karEnd)) {
      if (!l.tag) continue;
      const i = document.createElement('i'); i.className = 'tempo ' + (l.tag === 'rápido' ? 'fast' : 'slow'); i.textContent = l.tag;
      const s0 = this.spans[l.first]; s0.parentNode.insertBefore(i, s0);
    }
    this.tempoOf = new Array(this.words.length).fill('');
    for (const l of lineTempos(this.words, start, this.karEnd)) for (let k = l.first; k <= l.last; k++) this.tempoOf[k] = l.tag;
    requestAnimationFrame(() => this.layout());
  }
  // posición de karaoke: dentro de la palabra mientras suena; en el silencio que sigue, ya en la próxima
  karaokePos(t) {
    const S = this.ref, E = this.karEnd, W = this.words.length;
    if (!E) return posAtTime(S, t);
    if (t <= S[0]) return 0;
    let lo = 0, hi = W; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= t) lo = m; else hi = m; }
    if (lo >= W) return W;
    const e = E[lo]; if (t >= e) return Math.min(W, lo + 1);
    return lo + Math.min(0.999, (t - S[lo]) / Math.max(0.05, e - S[lo]));
  }
  // cuenta atrás antes de que vuelva la letra (intro o silencio de más de 1,5 s)
  karaokeCue(t) {
    const S = this.ref, E = this.karEnd, W = this.words.length;
    let nx = 0; while (nx < W && S[nx] <= t) nx++;
    if (nx >= W) return null;
    const prevEnd = nx > 0 ? (E ? E[nx - 1] : S[nx - 1] + 0.3) : 0;
    const gap = S[nx] - prevEnd, left = S[nx] - t;
    if (t < prevEnd || gap < 1.5 || left > 6) return null;
    return { left, gap, intro: nx === 0, next: nx };
  }

  // Tiempo de la guía en que empieza la letra (lo de antes es intro, música o ruido)
  lyricStart() { const g = this.guideMap; return g && g.length ? g[0] : 0; }
  // Tiempo de la guía que corresponde a la palabra donde vas
  guideTimeAt(p) { return this.guideMap ? timeAtPos(this.guideMap, p) : timeAtPos(this.ref, p); }

  // La guía te sigue sin trabarse:
  //  · la intro y los tramos sin letra (música, pausas propias del audio) suenan solos, sin esperarte;
  //  · si te callas, la guía no se adelanta a lo que aún no has dicho: llega hasta tu siguiente palabra y te espera;
  //  · si empiezas antes de que la guía llegue a la letra (o vas más adelante), la guía salta a donde vas;
  //  · al retomar, sigue desde donde vas, no desde donde se quedó.
  followGuide(now, vad, silentMs) {
    const g = this.guide; const G = this.guideMap;
    const userT = this.guideTimeAt(this.p);
    const k = Math.min(this.words.length, Math.ceil(this.p - 0.05));
    const nextWordT = G ? G[Math.min(k, G.length - 1)] : userT;
    const ls = this.lyricStart();
    const talking = vad ? !(silentMs > 600) : true;
    const gt = g.time;
    if (talking && (this.voiceAt || (!this.matcher && !this.introHold))) {
      // hablas: la guía va contigo
      this.guideWait = false;
      if (g.paused) { g.seek(userT); g.play(); }
      const diff = gt - userT;
      if (Math.abs(diff) > 2) g.seek(userT);
      else g.rate = Math.max(0.9, Math.min(1.1, 1 - diff * 0.12));
      return;
    }
    g.rate = 1;
    // en silencio (o antes de que hayas dicho algo): puede sonar hasta tu siguiente palabra, más un margen
    const grace = this.p < 0.5 ? 2.0 : 0.6;   // al inicio te doy más tiempo para entrar con la guía
    const limit = Math.max(ls, nextWordT) + grace;
    if (this.guideWait) return; // ya llegó hasta tu siguiente palabra: te espera quieta hasta que hables
    if (gt < limit) { if (g.paused && this.running) { if (gt < userT - 3) g.seek(Math.max(0, userT - 3)); g.play(); } }
    else { g.pause(); g.seek(Math.max(0, nextWordT - 0.4)); this.guideWait = true; }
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
        const gt = this.guide.time; this.t = gt;
        const cue = this.karaokeCue(gt);
        if (cue) status = (cue.intro ? 'Intro: la letra empieza en ' : 'Silencio: la letra vuelve en ') + Math.ceil(cue.left) + ' s';
        else { const tg = this.tempoOf && this.tempoOf[Math.min(this.words.length - 1, Math.floor(this.p))]; status = tg === 'rápido' ? 'Karaoke · parte rápida' : tg === 'lento' ? 'Karaoke · parte lenta' : 'Karaoke'; }
      } else if (this.mode === 'manual') {
        status = 'Manual';
      } else if (this.mode === 'voz') {
        const gate = this.opts.settings.pauseOnSilence !== false;
        // con audio de guía: mientras suena la intro (antes de la primera palabra), el texto espera y cuenta
        const ls = this.guide && this.guideFollow ? this.lyricStart() : 0;
        this.introHold = !!(this.guide && this.guideFollow && !this.guide.paused && this.guide.time < ls - 0.15 && this.p < 0.5 && !this.voiceAt);
        const off = this.matcher && this.matcher.offScriptSince && now - this.matcher.offScriptSince > 1400 && speaking;
        const silent = gate && vad && silentMs > 450;
        // registro de silencios (para medir tu velocidad sin contar pausas)
        const L = this.silLog || (this.silLog = []);
        if (silent && (!L.length || L[L.length - 1][1] != null)) L.push([now - silentMs, null]);
        if (!silent && L.length && L[L.length - 1][1] == null) L[L.length - 1][1] = now;
        if (L.length > 30) L.shift();
        let r = this.adaptRate * this.speedMul;
        if (this.introHold) { r = 0; status = 'Intro: la letra empieza en ' + Math.ceil(ls - this.guide.time) + ' s'; }
        else if (silent) { r = 0; status = this.guideWait ? 'La guía te espera: sigue cuando quieras' : (this.guide && this.guideFollow && this.p < 0.5 && !this.guide.paused && this.guide.time >= this.lyricStart() - 0.15) ? '¡Entra! La letra ya empezó' : this.everSpoke ? 'Pausa: te espero' : (this.guide && this.guideFollow ? 'Empieza cuando quieras: la guía te sigue' : 'Empieza a leer cuando quieras'); }
        else if (off) { r = 0; status = 'Improvisando: te espero'; }
        else status = this.matcher ? 'Siguiendo tu voz' : 'Siguiendo tu voz (sin reconocedor: por silencio)';
        if (this.voiceTarget != null) {
          // dónde vas de verdad: lo último reconocido + lo que has hablado desde entonces (+ el retraso del reconocedor)
          if (silent) this.lastSilentAt = now;
          const since = (now - Math.max(this.voiceAt, this.lastSilentAt || 0)) / 1000; // solo el tiempo hablando
          const talking = speaking && !off;
          const ahead = talking ? Math.min(1.6, since + 0.35) * this.adaptRate * this.speedMul : 0;
          const est = this.voiceTarget + ahead;
          const err = est - this.t;
          if (err > 2.2) { this.t = est - 0.15; r = 0; }           // te adelantaste mucho: salto (el texto se desliza suave)
          else if (err > 0.12) { this.catchTo = est; r = Math.max(r, this.adaptRate * this.speedMul) + Math.min(5, err * 3.2); } // atrasado: alcanza rápido (también en pausa)
          else if (err < -0.6) r *= Math.max(0, 1 + (err + 0.6) * 1.5); // adelantado: frena hasta esperarte
          // en una pausa larga, si me pasé de la última palabra que dijiste, vuelvo suave hasta ella
          if (silent && silentMs > 700 && err < -0.25) this.t = Math.max(est + 0.1, this.t + err * Math.min(1, dt * 2));
          // retroceso confirmado (repetiste una frase)
          if (this.backJump && now - this.backJump.at < 1500 && this.backJump.t < this.t - 1) { this.t = this.backJump.t; this.backJump = null; }
          // nunca más de ~4 palabras por delante de lo que calculo que vas
          const pe = posAtTime(ref, est), pNow = posAtTime(ref, this.t);
          if (pNow > pe + 4) r = 0;
        }
        const nt = this.t + dt * r;
        this.t = this.catchTo != null ? Math.max(this.t, Math.min(nt, this.catchTo + (silent ? 0 : 0.3))) : nt;
        this.catchTo = null;
      } else { // ritmo o mapa
        const gate = this.opts.settings.pauseOnSilence && vad;
        if (gate && this.everSpoke && silentMs > 600) status = 'Pausa: te espero';
        else { this.t += dt * this.speedMul; status = this.mode === 'mapa' ? 'Ritmo aprendido' : 'Ritmo con marcas'; }
      }
      // guía siguiendo tu voz
      if (this.guide && this.mode === 'voz' && this.guideFollow) this.followGuide(now, vad, silentMs);
    } else if (!this.running) status = this.p >= W ? 'Fin' : 'En pausa · toca para seguir';
    if (this.dragging) status = 'Moviendo';
    const maxT = ref[W];
    if (this.t > maxT) this.t = maxT;
    if (!this.dragging) this.p = this.mode === 'guia' && this.karEnd ? this.karaokePos(this.t) : posAtTime(ref, this.t);
    this.karaokeFrame();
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

  // relleno de la palabra que suena y cuenta atrás
  karaokeFrame() {
    const on = this.mode === 'guia' && !!this.guide;
    this.root.classList.toggle('kar', on);
    const cue = on && this.running ? this.karaokeCue(this.t) : null;
    if (on) {
      const i = Math.floor(this.p), s = this.spans[i];
      if (s) { const S = this.ref, E = this.karEnd; const e = E ? E[i] : S[i + 1]; const f = this.t <= S[i] ? 0 : Math.min(1, (this.t - S[i]) / Math.max(0.05, e - S[i])); s.style.setProperty('--f', f.toFixed(3)); }
      if (this.lastFillI != null && this.lastFillI !== i && this.spans[this.lastFillI]) this.spans[this.lastFillI].style.removeProperty('--f');
      this.lastFillI = i;
    }
    if (cue) {
      const n = Math.ceil(cue.left);
      this.kc.classList.add('on'); this.kc.classList.toggle('go', cue.left <= 1);
      this.kc.style.setProperty('--k', Math.max(0, Math.min(1, cue.left / Math.min(cue.gap, 6))).toFixed(3));
      this.kc.firstChild.textContent = String(n);
      this.kc.lastChild.textContent = cue.left <= 1 ? '¡Entra!' : cue.intro ? 'Empieza la letra' : 'Vuelve la letra';
    } else this.kc.classList.remove('on');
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
