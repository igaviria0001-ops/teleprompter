// Permisos de cámara y micrófono: estado claro, pedido amable y pasos exactos para activarlos si se negaron.

export async function permState(name) {
  try { const s = await navigator.permissions.query({ name }); return s.state; } catch { return 'unknown'; }
}
export async function states() { return { camera: await permState('camera'), microphone: await permState('microphone') }; }

// Escucha cambios (cuando la persona los activa en el navegador) y avisa.
export async function watch(onChange) {
  const subs = [];
  for (const name of ['camera', 'microphone']) {
    try { const s = await navigator.permissions.query({ name }); const h = () => onChange(); s.addEventListener('change', h); subs.push(() => s.removeEventListener('change', h)); } catch { /* sin soporte */ }
  }
  return () => subs.forEach((f) => f());
}

// Pide los permisos con el aviso del navegador. Devuelve {ok, error}
export async function request({ video = true, audio = true } = {}) {
  try {
    const st = await navigator.mediaDevices.getUserMedia({ video, audio });
    st.getTracks().forEach((t) => t.stop());
    return { ok: true };
  } catch (e) { return { ok: false, error: e && e.name }; }
}

export function platform() {
  const ua = navigator.userAgent;
  const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
  if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return { os: 'ios', standalone };
  if (/Android/i.test(ua)) return { os: 'android', standalone, samsung: /SamsungBrowser/i.test(ua) };
  return { os: 'desktop', standalone, edge: /Edg\//.test(ua) };
}

// Pasos exactos para activar los permisos que se negaron, según el equipo.
export function guideSteps() {
  const p = platform();
  if (p.os === 'android' && p.standalone) return {
    title: 'En la app instalada (Android)',
    steps: ['Mantén presionado el ícono de <b>Teleprompter</b> en tu pantalla de inicio.', 'Toca <b>Información de la app</b> (la <b>ⓘ</b>).', 'Entra a <b>Permisos</b>.', 'Toca <b>Cámara</b> y elige <b>Permitir solo mientras la app está en uso</b>. Haz lo mismo con <b>Micrófono</b>.', 'Vuelve aquí y toca <b>Ya los activé</b>.'],
    alt: 'Si no aparece ahí: abre Chrome → ⋮ → Configuración → Configuración de sitios → Cámara (y luego Micrófono) → busca esta página en "Bloqueados" y cámbiala a Permitir.',
  };
  if (p.os === 'android') return {
    title: p.samsung ? 'En Samsung Internet' : 'En Chrome (Android)',
    steps: p.samsung
      ? ['Toca el <b>candado</b> a la izquierda de la dirección.', 'Toca <b>Permisos</b>.', 'Activa <b>Cámara</b> y <b>Micrófono</b>.', 'Vuelve aquí y toca <b>Ya los activé</b>.']
      : ['Toca el ícono a la izquierda de la dirección (el <b>candado</b> o los <b>ajustes</b> ☰).', 'Toca <b>Permisos</b>.', 'Activa <b>Cámara</b> y <b>Micrófono</b> (o toca <b>Restablecer permisos</b>).', 'Vuelve aquí y toca <b>Ya los activé</b>.'],
    alt: 'Si Android también los tiene bloqueados para Chrome: Ajustes del teléfono → Apps → Chrome → Permisos → Cámara y Micrófono → Permitir.',
  };
  if (p.os === 'ios') return {
    title: 'En iPhone o iPad (Safari)',
    steps: ['Toca <b>aA</b> (o el ícono de la página) a la izquierda de la dirección.', 'Toca <b>Configuración del sitio web</b>.', 'En <b>Cámara</b> y <b>Micrófono</b> elige <b>Permitir</b>.', 'Vuelve aquí y toca <b>Ya los activé</b>.'],
    alt: 'Si sigue sin dejar: Ajustes del iPhone → Safari → Cámara y Micrófono → Preguntar o Permitir.',
  };
  return {
    title: p.edge ? 'En Edge (computador)' : 'En Chrome (computador)',
    steps: ['Haz clic en el <b>candado</b> o el ícono de ajustes a la izquierda de la dirección.', 'Activa <b>Cámara</b> y <b>Micrófono</b>.', 'Si te lo pide, haz clic en <b>Volver a cargar</b>.'],
    alt: 'Si tu computador los bloquea para todo el navegador: en Windows, Configuración → Privacidad y seguridad → Cámara y Micrófono → permitir a las apps de escritorio. En Mac: Ajustes del Sistema → Privacidad y seguridad → Cámara y Micrófono → activar Chrome.',
  };
}
