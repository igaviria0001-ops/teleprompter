// Cancelar un trabajo largo desde la X de la pantalla de progreso.
// El trabajo en curso registra cómo detenerse (onCancel) y los bucles largos preguntan (checkCancel).
let cur = null;

export class Cancelled extends Error { constructor() { super('Cancelado'); this.name = 'Cancelled'; } }

export function newToken() { cur = { cancelled: false, hooks: new Set() }; return cur; }
export function clearToken(t) { if (cur === t) cur = null; }
export function cancelToken(t) { if (!t || t.cancelled) return; t.cancelled = true; for (const f of t.hooks) { try { f(); } catch (e) { /* nada */ } } }
export function onCancel(fn) { const t = cur; if (!t) return () => {}; if (t.cancelled) fn(); t.hooks.add(fn); return () => t.hooks.delete(fn); }
export function checkCancel() { if (cur && cur.cancelled) throw new Cancelled(); }
export const isCancelled = (e) => e && (e.name === 'Cancelled' || e.name === 'ConversionCanceledError' || /cancel/i.test(e.message || ''));
