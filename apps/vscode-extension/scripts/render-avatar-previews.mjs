#!/usr/bin/env node
// Renders the avatar previews the avatar pickers show (Code-XR IDE Settings
// section and the VS Code extension's "Choose Avatar" panel) and writes them
// into src/core/collaboration/avatarPreviews.ts as data URIs.
//
// It loads the avatar model the scene uses (resources/avatars/robot-expressive.glb),
// plays its Idle clip and tints it exactly like codexrAvatarRuntime.js does
// (material colour lerped towards the palette colour at DEFAULT_TINT_STRENGTH),
// so a preview is what the other people in the room will see.
//
// Run by hand when the model, the palette or the tint changes:
//   npm i --no-save three@0.170   (from the repository root; three is not a dependency)
//   node apps/vscode-extension/scripts/render-avatar-previews.mjs
import { createServer } from 'node:http';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(here, '..');
// three's exports map hides package.json; its main entry sits in build/.
const threeRoot = path.resolve(path.dirname(require.resolve('three')), '..');
const { chromium } = require('playwright');

const TINT_STRENGTH = 0.55; // codexrAvatarRuntime.js DEFAULT_TINT_STRENGTH
const RENDER = 512;
const OUTPUT = 192; // shown at 96 CSS px, so sharp on 2x screens
const PALETTE = [
    ['avatar-1', '#38bdf8'], ['avatar-2', '#f59e0b'], ['avatar-3', '#22c55e'],
    ['avatar-4', '#a78bfa'], ['avatar-5', '#fb7185'], ['avatar-6', '#94a3b8'],
];

const page = `<!doctype html><html><head><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(${RENDER}, ${RENDER}); renderer.setPixelRatio(1); renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.6));
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(2, 4, 3); scene.add(key);
const rim = new THREE.DirectionalLight(0xffffff, 0.9); rim.position.set(-3, 2, -2); scene.add(rim);
const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
camera.position.set(0, 1.0, 3.9); camera.lookAt(0, 0.79, 0);
const gltf = await new GLTFLoader().loadAsync('/model.glb');
const model = gltf.scene;
const mixer = new THREE.AnimationMixer(model);
mixer.clipAction(gltf.animations.find((clip) => /idle/i.test(clip.name)) || gltf.animations[0]).play();
mixer.update(0.6);
const box = new THREE.Box3().setFromObject(model);
model.scale.setScalar(1.55 / (box.max.y - box.min.y));
model.updateMatrixWorld(true);
model.position.y -= new THREE.Box3().setFromObject(model).min.y;
model.rotation.y = 0.4;
scene.add(model);
const originals = new Map();
model.traverse((node) => { if (node.isMesh) originals.set(node, node.material); });
const small = document.createElement('canvas'); small.width = small.height = ${OUTPUT};
const ctx = small.getContext('2d');
window.shot = (hex, silhouette) => {
  model.traverse((node) => {
    if (!node.isMesh) return;
    const original = originals.get(node);
    const list = (Array.isArray(original) ? original : [original]).map((material) => {
      if (!hex || !material.color) return material;
      const tinted = material.clone(); tinted.color.lerp(new THREE.Color(hex), ${TINT_STRENGTH}); return tinted;
    });
    node.material = Array.isArray(original) ? list : list[0];
  });
  renderer.render(scene, camera);
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, ${OUTPUT}, ${OUTPUT});
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(renderer.domElement, 0, 0, ${OUTPUT}, ${OUTPUT});
  if (silhouette) {
    // "Automatic": the shape alone, flat grey, until the room picks a colour.
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.fillRect(0, 0, ${OUTPUT}, ${OUTPUT});
  }
  return small.toDataURL('image/webp', 0.82);
};
window.ready = true;
</script></body></html>`;

const server = createServer((request, response) => {
    const url = decodeURIComponent((request.url || '/').split('?')[0]);
    if (url === '/') {
        response.setHeader('content-type', 'text/html');
        response.end(page);
        return;
    }
    const file = url === '/model.glb'
        ? path.join(extensionRoot, 'resources', 'avatars', 'robot-expressive.glb')
        : url.startsWith('/three/') ? path.join(threeRoot, url.slice('/three/'.length)) : '';
    if (!file || !file.startsWith(url === '/model.glb' ? extensionRoot : threeRoot) || !existsSync(file)) {
        response.statusCode = 404;
        response.end();
        return;
    }
    response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
    createReadStream(file).pipe(response);
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

const browser = await chromium.launch({
    // A Chromium other than the one this Playwright pins: CODEXR_CHROMIUM=/path/to/chrome.
    ...(process.env.CODEXR_CHROMIUM ? { executablePath: process.env.CODEXR_CHROMIUM } : {}),
    args: ['--headless', '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
    const tab = await browser.newPage();
    await tab.goto(`http://127.0.0.1:${port}/`);
    await tab.waitForFunction('window.ready === true', null, { timeout: 120_000 });
    const previews = { auto: await tab.evaluate(() => globalThis.shot(null, true)) };
    for (const [id, hex] of PALETTE) {
        previews[id] = await tab.evaluate(([colour]) => globalThis.shot(colour, false), [hex]);
    }
    const lines = Object.entries(previews).map(([id, uri]) => `    '${id}': '${uri}',`);
    const source = [
        '// GENERATED by scripts/render-avatar-previews.mjs: do not edit by hand.',
        '// The avatar model (resources/avatars/robot-expressive.glb, CC0) in its Idle',
        '// pose, tinted per palette colour like codexrAvatarRuntime.js; `auto` is its',
        `// silhouette. WebP, ${OUTPUT} x ${OUTPUT} px.`,
        '',
        'export const AVATAR_PREVIEWS: Readonly<Record<string, string>> = {',
        ...lines,
        '};',
        '',
    ].join('\n');
    const target = path.join(extensionRoot, 'src', 'core', 'collaboration', 'avatarPreviews.ts');
    writeFileSync(target, source);
    console.log(`Wrote ${path.relative(process.cwd(), target)} (${Object.keys(previews).length} previews, ${source.length} bytes).`);
} finally {
    await browser.close();
    server.close();
}
