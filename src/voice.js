// Reconocimiento de voz en el propio equipo (Vosk) para seguir la lectura y para el audio de guía.

const MODELS = {
  es: { url: 'models/vosk-model-small-es-0.42.tar.gz', label: 'Español', mb: 39 },
  en: { url: 'models/vosk-model-small-en-us-0.15.tar.gz', label: 'Inglés', mb: 40 },
  fr: { url: 'models/vosk-model-small-fr-0.22.tar.gz', label: 'Francés', mb: 41 },
};
const cache = {};
let voskMod = null;

// vosk-browser es un paquete UMD: según el empaquetador, createModel queda en la raíz, en default o en default.Vosk.
async function loadVosk() {
  if (!voskMod) {
    const m = await import('vosk-browser');
    const cands = [m, m && m.default, m && m.default && m.default.Vosk, m && m.Vosk, typeof self !== 'undefined' && self.Vosk];
    voskMod = cands.find((c) => c && typeof c.createModel === 'function');
    if (!voskMod) throw new Error('No pude iniciar el reconocedor de voz');
  }
  return voskMod;
}
// El trabajador de Vosk vive en una URL blob:, así que la dirección del modelo debe ser absoluta.
const absUrl = (u) => new URL(u, location.href).href;

export function modelInfo(lang) { return MODELS[lang] || MODELS.es; }

export async function modelAvailable(lang) {
  try { const r = await fetch(modelInfo(lang).url, { method: 'HEAD' }); return r.ok; } catch { return false; }
}

// Carga (y deja en caché) el modelo del idioma. onStatus recibe textos para la interfaz.
export async function getModel(lang, onStatus = () => {}) {
  if (cache[lang]) return cache[lang];
  cache[lang] = (async () => {
    onStatus('Cargando el reconocedor de voz…');
    const { createModel } = await loadVosk();
    // Si el modelo no arranca (descarga cortada, archivo dañado), Vosk no avisa: pongo un límite de tiempo.
    const model = await Promise.race([
      createModel(absUrl(modelInfo(lang).url)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('El reconocedor tardó demasiado en cargar')), 120000)),
    ]);
    onStatus('Reconocedor listo');
    return model;
  })();
  try { return await cache[lang]; } catch (e) { delete cache[lang]; throw e; }
}

// Sesión en vivo: entrega las últimas palabras oídas (finales + parciales) cada vez que cambian.
export class LiveRecognizer {
  constructor(model, sampleRate, grammar, onWords) {
    // Vosk trabaja a 16 kHz: bajo el audio aquí para mandarle 3 veces menos datos (menos retraso en el celular).
    this.inRate = sampleRate; this.carry = 0;
    this.rec = new model.KaldiRecognizer(16000, grammar ? JSON.stringify(grammar) : undefined);
    this.finals = []; this.partial = []; this.onWords = onWords; this.alive = true;
    this.rec.on('result', (m) => {
      const t = (m.result && m.result.text) || '';
      if (t) this.finals.push(...t.split(/\s+/).filter((w) => w && w !== '[unk]'));
      if (this.finals.length > 60) this.finals = this.finals.slice(-30);
      this.partial = [];
      this.emit(true);
    });
    this.rec.on('partialresult', (m) => {
      const p = (m.result && m.result.partial) || '';
      const ws = p.split(/\s+/).filter((w) => w && w !== '[unk]');
      if (ws.join(' ') === this.partial.join(' ')) return;
      this.partial = ws; this.emit(false);
    });
  }
  emit(final) { if (this.alive) this.onWords([...this.finals.slice(-8), ...this.partial].slice(-10), final); }
  push(pcm, sampleRate = this.inRate) {
    if (!this.alive) return;
    if (sampleRate === 16000) return this.rec.acceptWaveformFloat(pcm, 16000);
    const step = sampleRate / 16000; // p. ej. 3 a 48 kHz, 2,756 a 44,1 kHz
    const n = Math.floor((pcm.length - this.carry) / step);
    const out = new Float32Array(Math.max(0, n));
    for (let i = 0; i < n; i++) {
      const a = this.carry + i * step, i0 = Math.floor(a), i1 = Math.min(pcm.length - 1, Math.floor(a + step));
      let acc = 0, c = 0; for (let k = i0; k <= i1 && k < pcm.length; k++) { acc += pcm[k]; c++; }
      out[i] = c ? acc / c : 0;
    }
    this.carry = this.carry + n * step - pcm.length; if (this.carry < 0) this.carry = 0;
    if (out.length) this.rec.acceptWaveformFloat(out, 16000);
  }
  stop() { this.alive = false; try { this.rec.remove(); } catch (e) { /* nada */ } }
}

// Reconoce un audio completo (mono 16 kHz) con tiempos por palabra. onProgress(0..1).
export function recognizeOffline(model, pcm16k, grammar, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const rec = new model.KaldiRecognizer(16000, grammar ? JSON.stringify(grammar) : undefined);
    rec.setWords(true);
    const words = [];
    const dur = pcm16k.length / 16000;
    let finished = false, finalAsked = false, deb = 0;
    const finish = () => { if (finished) return; finished = true; clearTimeout(guard); clearTimeout(deb); onProgress(1); setTimeout(() => { try { rec.remove(); } catch (e) { /* nada */ } }, 50); resolve(words); };
    const guard = setTimeout(finish, Math.max(90000, dur * 5000));
    rec.on('result', (m) => {
      const list = (m.result && m.result.result) || [];
      for (const w of list) if (w.word !== '[unk]') words.push({ word: w.word, start: w.start, end: w.end, conf: w.conf });
      const last = list[list.length - 1];
      if (last) onProgress(Math.min(0.99, last.end / dur));
    });
    rec.on('error', (e) => { if (!finished) { finished = true; clearTimeout(guard); reject(e); } });
    // enviar en trozos de 1 s, cediendo el hilo para no congelar la pantalla
    const CH = 16000; let off = 0;
    const pump = () => {
      for (let k = 0; k < 8 && off < pcm16k.length; k++, off += CH) rec.acceptWaveformFloat(pcm16k.slice(off, off + CH), 16000);
      if (off < pcm16k.length) setTimeout(pump, 0);
      else {
        finalAsked = true; rec.retrieveFinalResult();
        // El trabajador atiende los mensajes en orden: un reconocedor "testigo" responde después del último resultado.
        const sentinel = new model.KaldiRecognizer(16000);
        sentinel.on('result', () => { try { sentinel.remove(); } catch (e) { /* nada */ } deb = setTimeout(finish, 60); });
        sentinel.retrieveFinalResult();
      }
    };
    pump();
  });
}
