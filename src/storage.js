// Almacén local: archivos de video en OPFS y datos (guiones, ajustes, tomas) en IndexedDB.

let dirP = null;
export function opfsSupported() { return !!(navigator.storage && navigator.storage.getDirectory); }
async function dir() {
  if (!dirP) dirP = navigator.storage.getDirectory().then((root) => root.getDirectoryHandle('tomas', { create: true }));
  return dirP;
}
export async function newFile(name) {
  const d = await dir();
  return d.getFileHandle(name, { create: true });
}
export async function getFile(name) {
  const d = await dir();
  const h = await d.getFileHandle(name);
  return h.getFile();
}
export async function removeFile(name) {
  try { const d = await dir(); await d.removeEntry(name); } catch (e) { /* ya no existe */ }
}
export async function listFiles() {
  const d = await dir(); const out = [];
  for await (const [name, h] of d.entries()) { if (h.kind === 'file') { const f = await h.getFile(); out.push({ name, size: f.size, lastModified: f.lastModified }); } }
  return out;
}
export async function canWritable() {
  if (!opfsSupported()) return false;
  try { const h = await newFile('.prueba'); const w = await h.createWritable(); await w.write(new Uint8Array([1])); await w.close(); await removeFile('.prueba'); return true; } catch { return false; }
}
export async function storageEstimate() {
  try { const e = await navigator.storage.estimate(); return { free: (e.quota || 0) - (e.usage || 0), usage: e.usage || 0 }; } catch { return null; }
}
export async function persist() { try { return await navigator.storage.persist(); } catch { return false; } }

// ---------------- IndexedDB ----------------
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => {
    const r = indexedDB.open('teleprompter', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('scripts', { keyPath: 'id' });
      d.createObjectStore('takes', { keyPath: 'id' });
      d.createObjectStore('kv');
      d.createObjectStore('blobs');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
function tx(store, mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : out); t.onerror = () => rej(t.error);
  }));
}
export const idb = {
  all: (store) => tx(store, 'readonly', (s) => s.getAll()),
  get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
  put: (store, val, key) => tx(store, 'readwrite', (s) => (key !== undefined ? s.put(val, key) : s.put(val))),
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
