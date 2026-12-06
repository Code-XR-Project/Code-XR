// #483: the Code-XR analysis of the opened folder runs in the IDE and its
// scene opens in the right-hand column, served by the IDE's own analysis
// server; the same scene answers in a browser ("Open in browser").
import assert from 'node:assert/strict';
import { ideLayerUnavailable, ideOnDemoLab } from './ideSession.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';

export default {
    id: 'ide-open-project-scene',
    title: 'IDE: opening a folder analyses it and shows its XR scene beside the code',
    layer: 'ide',
    issues: [483],
    manual: [
        { name: 'Enter XR on a headset from the scene pane', why: 'needs a WebXR headset; the cloud webview has no WebXR' },
        { name: 'The scene pane is interactive with mouse and keyboard on Windows (WebView2)', why: 'the run covers Linux WebKitGTK only' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await ideOnDemoLab(context);
        const header = await evidence.check('The analysis finishes and the scene header names the project analysis and its 24 files', () => ide.waitFor(() => {
            const kind = document.querySelector('[data-testid="scene-kind"]')?.textContent || '';
            const files = document.querySelector('[data-testid="scene-files"]')?.textContent || '';
            return /project/i.test(kind) && /\d+ files/.test(files) ? { kind, files } : null;
        }, { timeout: 120000, what: 'the scene header' }).then((value) => {
            assert.match(value.files, new RegExp(`${project.analyse().length} files`));
            return value;
        }));
        const address = await evidence.check('The scene is served on a local address shown in the header', async () => {
            const text = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
            assert.match(text, /^https?:\/\/(localhost|127\.0\.0\.1):\d+/);
            return text;
        });
        await evidence.check('The status bar says the analysis is ready', () => ide.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout: 60000, what: '"Analysis ready"' }).then(() => true));
        await evidence.shot(ide.screenTarget(), 'ide-window', 'The IDE window: chats on the left, the scene of the demo lab on the right');
        if (address && header) {
            const browser = await launchChromium();
            try {
                const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
                await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
                await evidence.check('"Open in browser": the same server answers with the A-Frame scene', async () => {
                    await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded, undefined, { timeout: 90000 });
                    return page.title();
                });
                await page.waitForTimeout(4000);
                await evidence.shot(page, 'scene-in-browser', 'The IDE\'s analysis server opened in a browser');
            } finally {
                await browser.close();
            }
        }
    },
};
