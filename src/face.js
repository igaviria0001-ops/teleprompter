// Medidas de los ojos, la cabeza y la boca a partir de los puntos de MediaPipe (sin DOM: sirve también en un trabajador).
// Índices de MediaPipe Face Mesh (478 puntos, con iris).
const EYES = [
  { name: 'R', outer: 33, inner: 133, up: 159, down: 145, iris: 468, ring: [469, 470, 471, 472], blink: 'eyeBlinkRight' },
  { name: 'L', outer: 263, inner: 362, up: 386, down: 374, iris: 473, ring: [474, 475, 476, 477], blink: 'eyeBlinkLeft' },
];

// Medidas de un cuadro en píxeles de la imagen analizada (w × h).
export function measure(result, w, h) {
  const lm = result.faceLandmarks && result.faceLandmarks[0];
  if (!lm) return null;
  const P = (i) => ({ x: lm[i].x * w, y: lm[i].y * h });
  const bs = {};
  const cats = result.faceBlendshapes && result.faceBlendshapes[0] && result.faceBlendshapes[0].categories;
  if (cats) for (const c of cats) bs[c.categoryName] = c.score;
  const eyes = EYES.map((E) => {
    const o = P(E.outer), n = P(E.inner), u = P(E.up), d = P(E.down), c = P(E.iris);
    const cx = (o.x + n.x) / 2, cy = (o.y + n.y) / 2;
    let ax = n.x - o.x, ay = n.y - o.y; const width = Math.hypot(ax, ay) || 1; ax /= width; ay /= width;
    if (E.name === 'L') { ax = -ax; ay = -ay; } // eje x siempre hacia la derecha de la imagen
    const nx = -ay, ny = ax; // eje y hacia abajo en la imagen
    const rel = (p) => ({ x: ((p.x - cx) * ax + (p.y - cy) * ay) / width, y: ((p.x - cx) * nx + (p.y - cy) * ny) / width });
    const iris = rel(c);
    const ringR = E.ring.reduce((a, i) => a + Math.hypot(P(i).x - c.x, P(i).y - c.y), 0) / E.ring.length;
    const up = rel(u), down = rel(d);
    return { cx, cy, ax, ay, width, iris, irisR: ringR / width, up: up.y, down: down.y, blink: bs[E.blink] ?? 0 };
  });
  // posición de la cabeza aproximada: nariz respecto al centro de los ojos, en anchos de cara
  const nose = P(1), le = P(33), re = P(263);
  const faceW = Math.hypot(re.x - le.x, re.y - le.y) || 1;
  const head = { x: (nose.x - (le.x + re.x) / 2) / faceW, y: (nose.y - (le.y + re.y) / 2) / faceW };
  // boca: apertura entre labios internos (13 arriba, 14 abajo) en anchos de cara, y jawOpen del modelo
  const mouth = { gap: Math.hypot(P(14).x - P(13).x, P(14).y - P(13).y) / faceW, jaw: bs.jawOpen ?? 0 };
  return { eyes, head, mouth };
}

