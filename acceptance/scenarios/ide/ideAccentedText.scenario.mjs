// #664 in the Code-XR IDE (N34 port). The scene the IDE serves loads the
// scenes' text font (codexrTextFontRuntime.js, Latin-1 + Latin Extended-A
// MSDF) before any runtime that creates text, so an accented author name is
// printed as written in 3D. The lab's history is written by "Adrián Núñez"
// (plus two ASCII authors); the IDE runs in Spanish; the Code forecast's
// Knowledge layer, with names shown, draws the names in the panel and on the
// truck-factor banner. The scene is read in Chromium on the IDE's local
// server, and the IDE's own window is captured beside it.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { closeToasts, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const ACCENTED = 'Adrián Núñez';
const AUTHORS = [
    { name: ACCENTED, email: 'adrian@code-xr.invalid' },
    { name: 'Ada Demo', email: 'ada@code-xr.invalid' },
    { name: 'Linus Demo', email: 'linus@code-xr.invalid' },
];

/** Every text value the scene draws (a-text and the text component). */
// Headless Chromium renders WebGL through SwiftShader, whose fwidth() garbles
// A-Frame's MSDF text (glyph boxes, doubled strokes; #660). The forecast and
// Agent Flow harnesses patch the shader for the screenshots; this run does the
// same on the browser copy only: an init script catches the assignment of
// window.AFRAME and patches the shader once the A-Frame script has finished
// (a microtask), before any scene compiles it. The IDE's own pane (WebKitGTK)
// is untouched.
const MSDF_PATCH = `(function () {
  var value;
  Object.defineProperty(window, 'AFRAME', {
    configurable: true,
    get: function () { return value; },
    set: function (next) {
      value = next;
      Promise.resolve().then(function () {
        var shader = value && value.shaders && value.shaders.msdf && value.shaders.msdf.Shader.prototype;
        if (!shader || typeof shader.fragmentShader !== 'string') { return; }
        shader.fragmentShader = shader.fragmentShader.replace(
          'float alpha = clamp(sigDist / fwidth(sigDist) + 0.5, 0.0, 1.0);',
          'float alpha = smoothstep(-0.06, 0.06, sigDist);');
      });
    }
  });
})();`;

/** Puts the camera rig in front of the first drawn text containing `name` (screenshots only). */
function closeUpOn(name) {
    const target = [...document.querySelectorAll('a-text, [text]')]
        .find((el) => ((el.getAttribute('text') || {}).value || el.getAttribute('value') || '').includes(name) && el.object3D?.visible !== false);
    const camera = document.querySelector('[camera]');
    const rig = document.querySelector('#rig') || camera?.parentElement;
    if (!target || !camera || !rig) { return false; }
    const THREE = window.AFRAME.THREE;
    const at = target.object3D.getWorldPosition(new THREE.Vector3());
    const facing = target.object3D.getWorldDirection(new THREE.Vector3());
    const eye = at.clone().add(facing.multiplyScalar(1.1)).add(new THREE.Vector3(0.6, 0.35, 0));
    const look = camera.components['look-controls'];
    if (look) { look.pause(); }
    const cameraOffset = camera.object3D.position.clone();
    rig.object3D.position.copy(eye.clone().sub(cameraOffset));
    rig.object3D.rotation.set(0, 0, 0);
    // An entity's lookAt turns its +Z to the point; a camera looks down -Z, so aim at the mirror point.
    const aim = at.clone().add(new THREE.Vector3(0.6, 0, 0));
    camera.object3D.lookAt(eye.clone().multiplyScalar(2).sub(aim));
    return true;
}

const drawnTexts = () => [...document.querySelectorAll('a-text, [text]')]
    .filter((el) => el.object3D?.visible !== false)
    .map((el) => (el.getAttribute('text') || {}).value || el.getAttribute('value'))
    .filter(Boolean);

export default {
    id: 'ide-accented-text',
    title: 'IDE: the scene\'s text font prints accented names as written ("Adrián Núñez" in the Code forecast\'s Knowledge layer), loaded before any runtime that creates text',
    layer: 'ide',
    issues: [664],
    manual: [
        { name: 'The accented glyphs look right in the IDE\'s own scene pane (á, ñ, ú sharp, same weight as the rest)', why: 'a judgement of type quality; the run checks the drawn strings and the font in the scene runtime and takes screenshots' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await context.shared('ide:accented-text', async () => {
            const lab = new DemoProject(scratchDir('ide-accented-text'));
            extendDemoHistory(lab.root, { commits: 240, authors: AUTHORS });
            const driver = await IdeDriver.launch({
                folder: lab.root,
                settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark', locale: 'es' },
            });
            try {
                await driver.trustFolder('Confiar en la carpeta');
                return { project: lab, ide: driver, close: () => driver.close() };
            } catch (error) {
                await driver.close();
                throw error;
            }
        });
        await setWindowSize(ide, 1280, 1000).catch(() => undefined);

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ (files|archivos)/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            return ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
        });
        if (!address) { return; }

        const browser = await launchChromium();
        try {
            const browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'es-ES' });
            const page = await browserContext.newPage();
            await page.addInitScript(MSDF_PATCH);
            const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            const html = await response.text();

            await evidence.check('The scene page the IDE serves loads codexrTextFontRuntime.js before every other Code-XR runtime, and the font is A-Frame\'s default text font', async () => {
                const scripts = [...html.matchAll(/<script[^>]*\bsrc="\.?\/?([^"?]+)/g)].map((match) => match[1]);
                const font = scripts.indexOf('codexrTextFontRuntime.js');
                assert.ok(font >= 0, `the page loads the text font (${scripts.join(', ')})`);
                const firstRuntime = scripts.findIndex((src) => /^(codexr|virtualScreen|dependency|forecast|projectEvolution|guide|logo)/i.test(src));
                assert.equal(firstRuntime, font, `the text font comes first among the runtimes (${scripts.join(', ')})`);
                await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && typeof window.CodeXRForecastRuntime?.getState === 'function', undefined, { timeout: 90000 });
                const installed = await page.evaluate(() => ({ installed: window.CodeXRTextFont?.isInstalled?.() === true, sample: window.CodeXRTextFont?.displayText?.('¿Qué tal, Adrián Núñez?'), screenshotShaderPatch: /smoothstep\(-0\.06, 0\.06, sigDist\)/.test(window.AFRAME.shaders.msdf.Shader.prototype.fragmentShader) }));
                assert.equal(installed.installed, true);
                assert.equal(installed.sample, '¿Qué tal, Adrián Núñez?', 'the font keeps Spanish as written');
                return { scripts: scripts.slice(0, font + 3), ...installed };
            });
            await closeToasts(ide).catch(() => undefined);

            const drawn = await evidence.check(`The Code forecast's Knowledge layer, with names shown, draws "${ACCENTED}" as written in 3D (panel rows and banner)`, async () => {
                assert.equal((await ide.exec(() => window.codexr.codexr.switchSceneMode('forecast')))?.ok, true);
                await page.waitForFunction(() => window.CodeXRForecastRuntime?.getState?.().entity?.status === 'ready' && window.CodeXRForecastRuntime.getState().buildings > 0, undefined, { timeout: 300000 });
                await page.evaluate(() => { window.CodeXRForecastRuntime.setLayer('knowledge'); window.CodeXRForecastRuntime.setShowNames(true); });
                const texts = await page.waitForFunction((name) => {
                    const all = [...document.querySelectorAll('a-text, [text]')].map((el) => (el.getAttribute('text') || {}).value || el.getAttribute('value')).filter(Boolean);
                    return all.some((value) => value.includes(name)) ? all : null;
                }, ACCENTED, { timeout: 30000 }).then((handle) => handle.jsonValue());
                const withName = texts.filter((value) => value.includes(ACCENTED));
                assert.ok(withName.length > 0);
                assert.ok(!texts.some((value) => /Adrin|Nez\b|Adrian Nunez/.test(value)), 'no folded or dropped accents');
                return { withName: withName.slice(0, 6) };
            });
            if (!drawn) { return; }
            await page.waitForTimeout(1500);
            await evidence.shot(page, 'forecast-knowledge-overview', `The Code forecast in the IDE's scene (opened in a browser), Knowledge layer with names: the legend under the city and the panel list "${ACCENTED}"`);
            if (await page.evaluate(closeUpOn, ACCENTED)) {
                await page.waitForTimeout(1200);
                await evidence.shot(page, 'forecast-knowledge-accents-close', `Close up on the drawn name: "${ACCENTED}" with á, ñ and ú, in the scene's MSDF text font`);
            }

            await evidence.check('No drawn text with accents falls back to the "?" replacement: every accented character is in the font', async () => {
                const texts = await page.evaluate(drawnTexts);
                const replaced = texts.filter((value) => value.includes('?') && /[À-ſ]/.test(value));
                assert.deepEqual(replaced, []);
                return { drawn: texts.length };
            });

            await sleep(3000);
            await evidence.shot(ide.screenTarget(), 'ide-forecast', 'The IDE in Spanish with its scene pane on the Code forecast (the same scene, served by the IDE)');
        } finally {
            await browser.close();
        }
    },
};
