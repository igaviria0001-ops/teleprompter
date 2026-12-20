# Teleprompter de discursos

App web instalable para grabar discursos mirando a la cámara.

- **Ritmo:** modo voz (sigue tu lectura con reconocimiento en el propio equipo y te espera en pausas o improvisaciones), ritmo con marcas, ritmo aprendido de un ensayo, al tiempo de un audio de guía, o manual.
- **Audio de guía (opcional):** cualquier archivo con sonido; se escucha sin quedar en el video y sus tiempos se alinean con la letra.
- **Video siempre bien:** WebCodecs + Mediabunny graban un MP4 (H.264 + AAC) con la duración correcta; se guarda en disco mientras grabas.
- **Exportar:** guardar o compartir, comprimir a un peso máximo, calidad alta/equilibrada/ligera, dividir en partes, solo audio, enlace por Drive, reparar videos viejos.
- **Mirada (beta):** calibración en la cuenta regresiva y corrección del iris con MediaPipe + WebGL.

## Desarrollo

```
npm install
node build.mjs        # construye dist/ (con mapas de código)
node build.mjs --prod # versión para publicar
```

Para probar en local sirve cualquier servidor estático sobre `dist/` (la cámara funciona en `localhost`).
Los modelos (`models/`) no van en el repositorio: el flujo de GitHub Actions los descarga al publicar
(Vosk español e inglés, detector de rostro de MediaPipe).

## Publicar

El flujo `.github/workflows/deploy.yml` construye y publica en GitHub Pages en cada push a `main`.
En el repositorio: Settings → Pages → Source: **GitHub Actions**.

## Estructura

- `src/main.js` interfaz y flujo · `src/prompter.js` motor del texto · `src/script.js` marcas y plan de tiempos
- `src/align.js` seguimiento en vivo y alineación de la guía · `src/voice.js` Vosk · `src/audio.js` micrófono y detector de voz
- `src/recorder.js` grabación · `src/exporter.js` exportación · `src/guide.js` audio de guía · `src/gaze.js` mirada
- `src/storage.js` OPFS e IndexedDB · `public/` archivos estáticos · `src/sw.js` funcionamiento sin internet
