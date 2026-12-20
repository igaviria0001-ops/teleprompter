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

// Pide los permisos con el aviso del navegador, uno por uno (solo los que faltan),
// para saber exactamente cuál falló y por qué. Devuelve {ok, failed:[{kind, error, silent}]}
// silent = el navegador no mostró ningún aviso (respondió al instante y el permiso sigue "sin decidir"):
// casi siempre significa que el teléfono o el sistema lo tiene bloqueado para la app.
export async function request({ video = true, audio = true } = {}) {
  const before = await states();
  const want = [];
  if (video && before.camera !== 'granted') want.push(['camera', { video: true }]);
  if (audio && before.microphone !== 'granted') want.push(['microphone', { audio: true }]);
  if (!want.length) want.push(['both', { video, audio }]);
  const failed = [];
  for (const [kind, c] of want) {
    const t0 = performance.now();
    try {
      const st = await navigator.mediaDevices.getUserMedia(c);
      st.getTracks().forEach((t) => t.stop());
    } catch (e) {
      const ms = performance.now() - t0;
      const after = kind === 'both' ? 'unknown' : await permState(kind);
      failed.push({ kind, error: (e && e.name) || 'Error', silent: e && e.name === 'NotAllowedError' && after !== 'denied' && ms < 1500, state: after });
    }
  }
  return { ok: !failed.length, failed, error: failed[0] && failed[0].error };
}

// Pasos cuando el navegador ni siquiera preguntó: el bloqueo está en el teléfono, no en la página.
export function systemSteps(kind) {
  const p = platform();
  const what = kind === 'camera' ? 'Cámara' : kind === 'microphone' ? 'Micrófono' : 'Cámara y Micrófono';
  if (p.os === 'android' && p.standalone) return {
    title: 'Tu teléfono tiene bloqueado el ' + (kind === 'camera' ? 'acceso a la cámara' : 'micrófono') + ' para esta app',
    steps: ['Sal de la app y <b>mantén presionado</b> el ícono de <b>Teleprompter</b>.', 'Toca <b>Información de la app</b> (la <b>ⓘ</b>).', 'Entra a <b>Permisos</b> → <b>' + what + '</b>.', 'Elige <b>Permitir solo mientras la app está en uso</b>.', 'Vuelve, cierra la app del todo y ábrela otra vez. Luego toca <b>Probar de nuevo</b>.'],
    alt: 'Revisa también que no esté apagado el interruptor general: baja la barra de notificaciones dos veces y mira que <b>Acceso al micrófono</b> (y a la cámara) esté activado. Y que ninguna otra app (llamada, WhatsApp, grabadora) esté usando el micrófono.',
  };
  if (p.os === 'android') return {
    title: 'Tu teléfono tiene bloqueado el ' + (kind === 'camera' ? 'acceso a la cámara' : 'micrófono') + ' para ' + (p.samsung ? 'Samsung Internet' : 'Chrome'),
    steps: ['Abre <b>Ajustes</b> del teléfono → <b>Apps</b>.', 'Busca <b>' + (p.samsung ? 'Samsung Internet' : 'Chrome') + '</b> → <b>Permisos</b> → <b>' + what + '</b>.', 'Elige <b>Permitir solo mientras la app está en uso</b>.', 'Vuelve aquí y toca <b>Probar de nuevo</b>.'],
    alt: 'Revisa también que no esté apagado el interruptor general: baja la barra de notificaciones dos veces y mira que <b>Acceso al micrófono</b> (y a la cámara) esté activado.',
  };
  if (p.os === 'ios') return {
    title: 'Tu iPhone tiene bloqueado el ' + (kind === 'camera' ? 'acceso a la cámara' : 'micrófono'),
    steps: ['Abre <b>Ajustes</b> → <b>Safari</b>.', 'En <b>' + what + '</b> elige <b>Preguntar</b> o <b>Permitir</b>.', 'Vuelve aquí y toca <b>Probar de nuevo</b>.'],
    alt: 'Si usas Chrome en el iPhone: Ajustes → Chrome → activa ' + what + '.',
  };
  return {
    title: 'Tu computador tiene bloqueado el ' + (kind === 'camera' ? 'acceso a la cámara' : 'micrófono') + ' para el navegador',
    steps: ['En Windows: <b>Configuración</b> → <b>Privacidad y seguridad</b> → <b>' + what + '</b> → activa el acceso para las apps de escritorio.', 'En Mac: <b>Ajustes del Sistema</b> → <b>Privacidad y seguridad</b> → <b>' + what + '</b> → activa tu navegador.', 'Cierra el navegador del todo, ábrelo y toca <b>Probar de nuevo</b>.'],
    alt: 'Si el micrófono está conectado por cable o Bluetooth, revisa que esté encendido.',
  };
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
