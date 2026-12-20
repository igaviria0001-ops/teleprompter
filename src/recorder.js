// Grabación: WebCodecs + Mediabunny a disco (OPFS). Respaldo: MediaRecorder.
import { Output, Mp4OutputFormat, StreamTarget, BufferTarget, MediaStreamVideoTrackSource, MediaStreamAudioTrackSource, canEncodeVideo, canEncodeAudio } from 'mediabunny';
import { newFile, canWritable, uid } from './storage.js';

let aacReady = null;
export async function ensureAac() {
  if (!aacReady) aacReady = (async () => {
    if (await canEncodeAudio('aac')) return 'native';
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
    return 'wasm';
  })();
  return aacReady;
}

export async function capabilities() {
  const hasWC = 'VideoEncoder' in window && 'MediaStreamTrackProcessor' in window;
  const avc = hasWC ? await canEncodeVideo('avc').catch(() => false) : false;
  const opfs = await canWritable();
  return { webcodecs: hasWC && avc, opfs, aac: hasWC ? await canEncodeAudio('aac').catch(() => false) : false };
}

export const QUALITY = {
  alta: { label: 'Alta', height: 1080, vbr: 8e6 },
  equilibrada: { label: 'Equilibrada', height: 1080, vbr: 5e6 },
  ligera: { label: 'Ligera', height: 720, vbr: 2.5e6 },
};

export class Recorder {
  constructor() { this.state = 'idle'; this.onError = null; }

  // stream: cámara + micrófono; audioTrack: pista de audio a grabar (puede ser una mezcla con la guía).
  async start(stream, audioTrack, { quality = 'equilibrada', fps = 30 } = {}) {
    this.id = uid();
    this.startedAt = performance.now();
    const caps = this.caps || (this.caps = await capabilities());
    const vtrack = stream.getVideoTracks()[0];
    const q = QUALITY[quality] || QUALITY.equilibrada;
    const s = vtrack.getSettings();
    const pixels = (s.width || 1280) * (s.height || 720);
    // tasa ajustada a la resolución real de la cámara
    const vbr = Math.round(q.vbr * Math.min(1.2, Math.max(0.35, pixels / (1920 * 1080))));
    this.meta = { id: this.id, created: Date.now(), width: s.width, height: s.height, fps, quality, engine: caps.webcodecs ? 'webcodecs' : 'mediarecorder' };
    if (caps.webcodecs) return this.startWebCodecs(vtrack, audioTrack, vbr, fps, caps);
    return this.startMediaRecorder(new MediaStream([vtrack, audioTrack].filter(Boolean)), vbr);
  }

  async startWebCodecs(vtrack, atrack, vbr, fps, caps) {
    await ensureAac();
    this.rawName = `toma-${this.id}.raw.mp4`;
    if (caps.opfs) {
      this.handle = await newFile(this.rawName);
      this.writable = await this.handle.createWritable();
      this.target = new StreamTarget(this.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
    } else {
      this.target = new BufferTarget();
    }
    // Fragmentado mientras graba: se escribe en orden y sobrevive a un cierre inesperado.
    this.output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 2 }), target: this.target });
    // Cuadros reales de la cámara con su tiempo real (sin rellenar repitiendo el último cuadro, que hacía que la imagen saltara)
    this.vsrc = new MediaStreamVideoTrackSource(vtrack, { codec: 'avc', bitrate: vbr, keyFrameInterval: 2, sizeChangeBehavior: 'contain', latencyMode: 'realtime' });
    this.output.addVideoTrack(this.vsrc, { frameRate: fps });
    if (atrack) {
      this.asrc = new MediaStreamAudioTrackSource(atrack, { codec: 'aac', bitrate: 128000 });
      this.output.addAudioTrack(this.asrc);
    }
    const fail = (e) => { if (this.state === 'recording') { this.state = 'error'; this.onError && this.onError(e); } };
    this.vsrc.errorPromise.catch(fail); this.asrc && this.asrc.errorPromise.catch(fail);
    await this.output.start();
    this.state = 'recording';
  }

  async startMediaRecorder(stream, vbr) {
    const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mimeType = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    this.mime = mimeType;
    this.rawName = `toma-${this.id}.raw.${mimeType.includes('mp4') ? 'mp4' : 'webm'}`;
    this.chunks = [];
    if (await canWritable()) { this.handle = await newFile(this.rawName); this.writable = await this.handle.createWritable(); }
    this.mr = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: vbr, audioBitsPerSecond: 128000 });
    this.writeChain = Promise.resolve();
    this.mr.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      if (this.writable) this.writeChain = this.writeChain.then(() => this.writable.write(e.data));
      else this.chunks.push(e.data);
    };
    this.mr.start(1000);
    this.state = 'recording';
  }

  elapsed() { return this.state === 'recording' ? (performance.now() - this.startedAt) / 1000 : 0; }

  // Termina y devuelve {rawName | blob, meta}
  async stop() {
    if (this.state !== 'recording' && this.state !== 'error') return null;
    this.meta.seconds = (performance.now() - this.startedAt) / 1000;
    this.state = 'stopping';
    if (this.output) {
      await this.output.finalize();
      if (this.target instanceof BufferTarget) { this.state = 'idle'; return { blob: new Blob([this.target.buffer], { type: 'video/mp4' }), meta: this.meta }; }
      this.state = 'idle';
      return { rawName: this.rawName, meta: this.meta };
    }
    await new Promise((res) => { this.mr.onstop = res; this.mr.stop(); });
    await this.writeChain;
    if (this.writable) { await this.writable.close(); this.state = 'idle'; return { rawName: this.rawName, meta: this.meta, mime: this.mime }; }
    this.state = 'idle';
    return { blob: new Blob(this.chunks, { type: this.mime || 'video/webm' }), meta: this.meta, mime: this.mime };
  }

  async cancel() { try { await this.output?.cancel(); } catch (e) { /* nada */ } try { this.mr?.stop(); } catch (e) { /* nada */ } this.state = 'idle'; }
}
