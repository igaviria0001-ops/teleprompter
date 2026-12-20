// Construye la app en dist/ (lo que se publica).
import * as esbuild from 'esbuild';
import fs from 'fs';
const prod = process.argv.includes('--prod');
fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('public', 'dist', { recursive: true });
await esbuild.build({ entryPoints: { app: 'src/main.js' }, bundle: true, splitting: true, format: 'esm', outdir: 'dist', chunkNames: 'chunks/[name]-[hash]', minify: prod, sourcemap: !prod, target: ['chrome110', 'safari16.4', 'firefox115'], logLevel: 'warning' });
fs.copyFileSync('src/app.css', 'dist/app.css');
fs.mkdirSync('dist/fonts', { recursive: true });
for (const f of ['@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2', '@fontsource-variable/fraunces/files/fraunces-latin-wght-italic.woff2', '@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2']) fs.copyFileSync('node_modules/' + f, 'dist/fonts/' + f.split('/').pop());
fs.writeFileSync('dist/sw.js', fs.readFileSync('src/sw.js', 'utf8').replace('__VERSION__', Date.now().toString(36)));
fs.mkdirSync('dist/mediapipe', { recursive: true });
for (const f of fs.readdirSync('node_modules/@mediapipe/tasks-vision/wasm')) if (f.startsWith('vision_')) fs.copyFileSync('node_modules/@mediapipe/tasks-vision/wasm/' + f, 'dist/mediapipe/' + f);
if (fs.existsSync('models')) fs.cpSync('models', 'dist/models', { recursive: true });
if (!prod && fs.existsSync('testdata')) for (const f of fs.readdirSync('testdata')) fs.copyFileSync('testdata/' + f, 'dist/' + f);
console.log('ok');
