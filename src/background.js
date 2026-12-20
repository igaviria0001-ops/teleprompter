// Trabajos largos (corregir la mirada, comprimir…) que siguen aunque salgas de la app, con aviso al terminar.
// En Android, Chrome congela las páginas que quedan atrás, salvo las que están reproduciendo sonido.
// Mientras trabajo, suena un tono de 30 Hz casi en silencio (los parlantes del teléfono no lo reproducen y no se oye),
// y la notificación de reproducción muestra el avance. Al terminar te mando una notificación.
let el = null, active = 0, lastMeta = 0, wake = null;

function quietWav() {
  const sr = 8000, n = sr * 2; const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 30 * i) / sr) * 100), true); // ≈ −50 dB a 30 Hz
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function setMeta(title, p) {
  const ms = navigator.mediaSession; if (!ms || typeof MediaMetadata === 'undefined') return;
  const now = Date.now(); if (p != null && now - lastMeta < 1500) return; lastMeta = now;
  try {
    ms.metadata = new MediaMetadata({ title: p != null ? `${title} · ${Math.round(p * 100)}%` : title, artist: 'Teleprompter · sigo trabajando aunque salgas', artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
    ms.playbackState = 'playing';
  } catch (e) { /* nada */ }
}

// Empieza un trabajo largo. Llamar dentro del toque del botón (para poder pedir permiso de notificación).
export function beginJob(title) {
  active++;
  if (!el) {
    el = new Audio(quietWav()); el.loop = true; el.preload = 'auto';
    const ms = navigator.mediaSession;
    if (ms) for (const a of ['pause', 'stop']) { try { ms.setActionHandler(a, () => { el && el.play().catch(() => {}); }); } catch (e) { /* nada */ } }
  }
  el.play().catch(() => {});
  setMeta(title, 0);
  // que la pantalla no se apague mientras trabajo (Android frena mucho las apps cuando la pantalla se apaga o sales)
  const lock = () => { if ('wakeLock' in navigator && document.visibilityState === 'visible' && active) navigator.wakeLock.request('screen').then((w) => { wake = w; w.addEventListener('release', () => { if (wake === w) wake = null; }); }).catch(() => {}); };
  lock();
  if (!beginJob.vis) { beginJob.vis = true; document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && active && !wake) lock(); }); }
  if ('Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission().catch(() => {}); } catch (e) { /* nada */ } }
  let titleNow = title;
  return {
    progress: (p) => setMeta(titleNow, p),
    title: (t) => { titleNow = t; setMeta(t, null); },
    end: () => {
      active = Math.max(0, active - 1);
      if (!active) {
        el && el.pause();
        try { navigator.mediaSession.playbackState = 'none'; navigator.mediaSession.metadata = null; } catch (e) { /* nada */ }
        try { wake && wake.release(); } catch (e) { /* nada */ } wake = null;
      }
    },
  };
}

export const notificationsOn = () => 'Notification' in window && Notification.permission === 'granted';

// Aviso al terminar (solo si no estás mirando la app).
export async function notifyDone(title, body, hash = '') {
  if (!notificationsOn() || document.visibilityState === 'visible') return;
  try {
    const reg = await navigator.serviceWorker?.ready;
    const opts = { body, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'trabajo', renotify: true, data: { hash }, vibrate: [120, 60, 120] };
    if (reg && reg.showNotification) await reg.showNotification(title, opts); else new Notification(title, opts);
  } catch (e) { console.warn('notificación', e); }
}
