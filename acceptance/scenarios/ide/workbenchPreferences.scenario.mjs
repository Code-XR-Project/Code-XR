// #712 / #713 / #714: the appearance, chat and voice preferences in the real IDE
// window. Starts with a teal, compact, 110 % workbench (written to the
// profile's settings.json before launch: it must be on <html> once the window
// is up), then changes accent, density and size through the settings API the
// Settings view uses and checks they apply without a reload. Screenshots in
// dark and light, narrow (900 px) and wide (1600 px).
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const ISSUES = [712, 713, 714];

/** What <html> carries, as the #705 stylesheet reads it. */
function htmlState(ide) {
    return ide.exec(() => {
        const root = document.documentElement;
        return {
            accent: root.getAttribute('data-accent'),
            density: root.getAttribute('data-density'),
            reduceMotion: root.hasAttribute('data-reduce-motion'),
            scale: root.style.getPropertyValue('--ui-scale'),
            font: root.style.getPropertyValue('--font-ui'),
            chatFont: root.style.getPropertyValue('--chat-font-size'),
            fsMd: getComputedStyle(root).getPropertyValue('--fs-md').trim(),
        };
    });
}

function expectEqual(actual, expected, what) {
    for (const [key, value] of Object.entries(expected)) {
        if (actual[key] !== value) { throw new Error(`${what}: ${key} is ${JSON.stringify(actual[key])}, expected ${JSON.stringify(value)} (${JSON.stringify(actual)})`); }
    }
    return actual;
}

export default {
    id: 'ide-workbench-preferences',
    title: 'IDE: appearance, chat and voice preferences apply at once and persist',
    layer: 'ide',
    issues: ISSUES,
    manual: [
        { name: 'Settings > Appearance: Accent Color, Density and Interface Size follow at once', why: 'taste: whether each accent and density looks right (the run checks the attributes and takes screenshots)' },
        { name: 'A restart shows no flash of the blue 100 % workbench', why: 'a first-paint flash lasts a frame; the run checks the pre-paint cache only' },
        { name: 'Chat > Send Messages With: Ctrl+Enter; Enter makes a new line, Ctrl+Enter sends', why: 'typing in a real chat needs an installed agent' },
        { name: 'Notifications > Sound When An Agent Finishes: a short chime with the IDE in the background', why: 'there is no audio device in the cloud container' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why, { issues: ISSUES }); return; }
        const outDir = process.env.CODEXR_PREFS_SHOTS || path.join(evidence.dir, 'raw');
        fs.mkdirSync(outDir, { recursive: true });
        const settings = {
            'workbench.colorTheme': 'dark', 'workbench.welcomeTour': false, 'workbench.startupAnimation': false,
            'workbench.accentColor': 'teal', 'workbench.density': 'compact', 'workbench.interfaceSize': '110', 'chat.fontSize': 15,
        };
        const { ide } = await launchIsolated({ settings });
        const shot = async (name, caption) => {
            await sleep(700);
            const file = path.join(outDir, `${name}.png`);
            await ide.screenshot(file);
            evidence.addShot(file, name, caption, { issues: ISSUES });
        };
        const update = (key, value) => ide.exec((k, v) => window.codexr.settings.update('user', k, v).then(() => true), key, value);
        try {
            await skipLaunchAnimation(ide).catch(() => {});
            await ide.trustFolder().catch(() => {});
            await closeToasts(ide);
            await ide.waitFor(() => document.documentElement.getAttribute('data-accent') === 'teal', { timeout: 20000, what: 'the stored accent on <html>' }).catch(() => {});
            await evidence.check('the stored appearance is on <html> at start-up (teal, compact, 110 %, chat 15 px)', async () => expectEqual(await htmlState(ide), {
                accent: 'teal', density: 'compact', scale: '1.1', reduceMotion: false, chatFont: 'calc(15px * var(--ui-scale, 1))',
            }, 'start-up'), { issues: [712, 713] });
            await evidence.check('the pre-paint cache holds it for the next start', () => ide.exec(() => JSON.parse(localStorage.getItem('codexr.appearance') || 'null')).then((cached) => {
                if (!cached || cached.accent !== 'teal' || cached.scale !== 1.1) { throw new Error(`cache: ${JSON.stringify(cached)}`); }
                return cached;
            }), { issues: [712] });

            await setWindowSize(ide, 1600, 1000);
            await ide.exec(() => document.querySelector('button[data-view="chats"]')?.click());
            await shot('712-dark-wide-teal-compact-110', 'Dark, 1600 px: teal accent, compact density, interface at 110 %.');

            // Live: rose, spacious, 125 %, reduce motion on, another interface font.
            await update('workbench.accentColor', 'rose');
            await update('workbench.density', 'spacious');
            await update('workbench.interfaceSize', '125');
            await update('workbench.reduceMotion', 'on');
            await update('workbench.interfaceFont', 'DejaVu Sans, sans-serif');
            await evidence.check('a change applies at once, without a reload', async () => expectEqual(await htmlState(ide), {
                accent: 'rose', density: 'spacious', scale: '1.25', reduceMotion: true, font: 'DejaVu Sans, sans-serif',
            }, 'after the change'), { issues: [712] });
            await ide.exec(() => document.querySelector('button[data-view="settings"]')?.click());
            await ide.exec(() => {
                const heading = [...document.querySelectorAll('h2, h3, .settings-category, [data-category]')].find((node) => /Appearance/.test(node.textContent || ''));
                heading?.scrollIntoView({ block: 'start' });
            });
            await shot('712-dark-wide-rose-spacious-125-settings', 'Dark, 1600 px, live change: rose, spacious, 125 %, DejaVu Sans; the Settings view on Appearance.');

            await setWindowSize(ide, 900, 800);
            await update('workbench.colorTheme', 'light');
            await update('workbench.accentColor', 'green');
            await update('workbench.interfaceSize', '90');
            await update('workbench.density', 'comfortable');
            await update('workbench.interfaceFont', '');
            await update('workbench.reduceMotion', null);
            await ide.exec(() => document.querySelector('button[data-view="chats"]')?.click());
            await shot('712-light-narrow-green-90', 'Light, 900 px: green accent, comfortable density, 90 %.');
            await evidence.check('back to defaults removes what was written', async () => {
                await update('workbench.accentColor', null);
                await update('workbench.interfaceSize', null);
                await update('chat.fontSize', null);
                await update('workbench.density', null);
                return expectEqual(await htmlState(ide), { accent: null, density: null, scale: '', font: '', chatFont: '', reduceMotion: false }, 'defaults');
            }, { issues: [712, 713] });
            await evidence.check('the Voice settings are offered (shared with codeXR.voice.*)', () => ide.exec(() => window.codexr.settings.get().then((report) => ['voice.enabled', 'voice.language', 'voice.engine', 'voice.aiInterpretation'].map((key) => [key, report.effective[key]]))).then((pairs) => {
                const values = Object.fromEntries(pairs);
                expectEqual(values, { 'voice.enabled': true, 'voice.language': 'auto', 'voice.engine': 'auto', 'voice.aiInterpretation': 'ask' }, 'voice defaults');
                return values;
            }), { issues: [714] });
            evidence.needsHuman('the look of each accent and density', 'taste: judge the screenshots, and the theme of the redesign (#705) owns the overrides', { issues: [712] });
        } finally {
            await ide.close();
        }
    },
};
