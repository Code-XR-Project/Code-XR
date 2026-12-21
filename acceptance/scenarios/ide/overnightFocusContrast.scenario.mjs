// #515 (O13): a visible keyboard focus ring everywhere, and text colour tokens
// that reach 4.5:1 on every surface they are used on, in both themes. Read
// from the running IDE window: the computed tokens of each theme and the
// focus ring of each element the Tab key reaches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { assertUnitTests, focusWorkbench, launchIsolated, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const TEXT = ['--fg', '--muted', '--accent', '--ok', '--crit', '--warn', '--symbol'];
const SURFACES = ['--chrome', '--panel', '--editor', '--raised', '--hover', '--active'];
const FILLED = [['--on-accent', '--button-bg'], ['--on-accent', '--button-hover'], ['--on-warn', '--warn'], ['--status-fg', '--status'], ['--status-fg', '--status-debug']];

function rgb(value) {
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value.trim());
    if (short) { return short.slice(1).map((digit) => Number.parseInt(digit + digit, 16)); }
    const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
    if (hex) { return [0, 2, 4].map((i) => Number.parseInt(hex[1].slice(i, i + 2), 16)); }
    const fn = /rgba?\(([^)]+)\)/.exec(value);
    if (fn) { return fn[1].split(/[ ,/]+/).slice(0, 3).map(Number); }
    throw new Error(`not a colour: ${value}`);
}
function luminance(colour) {
    const [r, g, b] = rgb(colour).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

export default {
    id: 'ide-overnight-focus-contrast',
    title: 'IDE: a visible focus ring for keyboard users and 4.5:1 text tokens in both themes',
    layer: 'ide',
    issues: [515, 578],
    manual: [
        { name: 'The focus ring is easy to see on a real screen (thickness, colour)', why: 'a 1 px ring\'s visibility is a judgement; the run proves it is drawn in the accent colour', issues: [515] },
        { name: 'Windows / macOS rendering of the ring and colours', why: 'the run covers Linux WebKitGTK only', issues: [515] },
        { name: 'Windows / macOS: opening the scene keeps the keyboard in the workbench, and clicking the scene still focuses it', why: 'the run covers Linux WebKitGTK only, and a click into the native scene view cannot be driven here', issues: [578] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        // One window per theme, chosen in Settings before the start (switching themes in one
        // window and then walking with Tab again loses :focus-visible under WebDriver).
        for (const theme of ['dark', 'light']) {
            const { ide } = await launchIsolated({ settings: { 'workbench.startupAnimation': false, 'workbench.colorTheme': theme } });
            try {
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="side-bar"]')?.offsetParent), { timeout: 60000, what: 'the workbench' });
                // The scene pane (a native child view) opens; walk once it is up.
                await waitAnalysisReady(ide);
                await sleep(4000);
                await evidence.check(`${theme} theme: the scene pane opening leaves the keyboard focus in the workbench (no click made)`, async () => {
                    assert.equal(await ide.exec(() => document.hasFocus()), true, 'document.hasFocus() in the workbench');
                    return true;
                }, { issues: [578] });
                focusWorkbench(ide);
                await sleep(500);
                await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));
                await ide.waitFor((value) => window.matchMedia('(prefers-color-scheme: light)').matches === (value === 'light'), { timeout: 10000, what: `the ${theme} theme`, args: [theme] });
                await sleep(800);
                const tokens = await ide.exec((names) => Object.fromEntries(names.map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(name).trim()])),
                    [...new Set([...TEXT, ...SURFACES, ...FILLED.flat()])]);
                await evidence.check(`${theme} theme: every text token reaches 4.5:1 on every surface, and filled controls on their fill (as rendered)`, () => {
                    const pairs = [...TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface])), ...FILLED];
                    const low = pairs.map(([fg, bg]) => ({ pair: `${fg} on ${bg}`, ratio: Math.round(ratio(tokens[fg], tokens[bg]) * 100) / 100 })).filter((entry) => entry.ratio < 4.5);
                    assert.deepEqual(low, [], `below 4.5:1 with ${JSON.stringify(tokens)}`);
                    const worst = pairs.map(([fg, bg]) => [`${fg} on ${bg}`, ratio(tokens[fg], tokens[bg])]).sort((a, b) => a[1] - b[1])[0];
                    return { pairs: pairs.length, lowest: `${worst[0]} ${worst[1].toFixed(2)}:1` };
                });

                // Keyboard focus: Tab through the workbench; every element reached draws a ring (or a documented substitute).
                await ide.exec(() => { document.activeElement?.blur(); document.querySelector('.activity-bar button')?.focus(); return true; });
                const stops = [];
                for (let i = 0; i < 14; i += 1) {
                    stops.push(await ide.exec(() => {
                        const node = document.activeElement;
                        if (!node || node === document.body) { return null; }
                        const style = getComputedStyle(node);
                        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
                        const box = node.getBoundingClientRect();
                        return {
                            what: `${node.tagName.toLowerCase()}${node.className ? `.${String(node.className).split(' ')[0]}` : ''} ${(node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 30)}`,
                            outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
                            drawn: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1,
                            accent, box: [box.left, box.top, box.width, box.height].map(Math.round),
                            border: style.borderColor,
                            visible: node.matches(':focus-visible'),
                            focused: document.hasFocus(),
                        };
                    }));
                    await ide.keys('Tab');
                    await sleep(150);
                }
                const reached = stops.filter(Boolean);
                await evidence.check(`${theme} theme: each element the Tab key reaches shows a focus ring in the accent colour`, () => {
                    assert.ok(reached.length >= 8, `only ${reached.length} focus stops`);
                    const missing = reached.filter((stop) => !stop.drawn);
                    assert.deepEqual(missing.map((stop) => `${stop.what}: ${stop.outline}${stop.focused ? '' : ' (the page had lost the keyboard focus)'}`), [], 'no ring');
                    // #705: form fields show focus as an accent border plus a soft ring, with a transparent outline kept for forced-colours mode.
                    const fieldFocus = (stop) => /rgba\(0, 0, 0, 0\)$/.test(stop.outline) && ratio(stop.border, stop.accent) <= 1.05;
                    const wrong = reached.filter((stop) => stop.drawn && !fieldFocus(stop) && ratio(stop.outline.split(' ').slice(2).join(' '), stop.accent) > 1.05);
                    assert.deepEqual(wrong.map((stop) => `${stop.what}: ${stop.outline}`), [], 'ring not in the accent colour');
                    return reached.map((stop) => `${stop.what.trim()} [${stop.outline}]`);
                });
                // A close-up of the ring on one control (the Tab stop on a button), in this theme.
                await ide.exec(() => { document.querySelector('[data-testid="af-new-chat"], .activity-bar button')?.blur(); return true; });
                await ide.exec(() => { document.querySelector('.activity-bar button')?.focus(); return true; });
                await ide.keys('Tab');
                await sleep(300);
                const target = await ide.exec(() => { const box = document.activeElement.getBoundingClientRect(); return { box: [box.left, box.top, box.width, box.height], what: document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim().slice(0, 30) }; });
                const full = path.join(evidence.dir, `full-${theme}.png`);
                await ide.screenshot(full);
                const scale = 3;
                const [x, y, w, h] = target.box.map((v) => Math.max(0, Math.round(v)));
                const crop = path.join(evidence.dir, `crop-${theme}.png`);
                const pad = 24;
                const made = spawnSync('convert', [full, '-crop', `${w + 2 * pad}x${h + 2 * pad}+${Math.max(0, x - pad)}+${Math.max(0, y - pad)}`, '+repage', '-filter', 'point', '-resize', `${scale * 100}%`, crop]).status === 0;
                evidence.addShot(full, `focus-${theme}`, `${theme} theme: keyboard focus on "${target.what}" (ring drawn by the global :focus-visible rule)`);
                if (made) { evidence.addShot(crop, `focus-${theme}-zoom`, `${theme} theme: the same focus ring, 3x`); }
                fs.rmSync(full, { force: true });
                fs.rmSync(crop, { force: true });
            } finally {
                await ide.close();
            }
        }
        {
            await evidence.check('designTokens test: contrast >= 4.5:1 for text roles in both themes and no bare outline:none', () => assertUnitTests(['designTokens']));
        }
    },
};
