// #807 in the Code-XR IDE, with real X key events (xdotool): a chord whose
// second stroke is also a menu accelerator completes. Ctrl+K Ctrl+S opens
// Keyboard Shortcuts and saves nothing, though File > Save owns Ctrl+S in the
// native menu; a single Ctrl+S still saves.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ideLayerUnavailable } from './ideSession.mjs';
import { focusWorkbench, launchIsolated, xkey } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';

/** Keyboard Shortcuts on screen: the editor tab (#765) or, before it, the side-bar pane. */
function shortcutsShown() {
    const node = document.querySelector('[data-testid="keybindings-editor"]') ?? document.querySelector('[data-testid="keybindings-view"]');
    return Boolean(node && !node.hidden && node.offsetParent);
}

export default {
    id: 'ide-chord-menu-key',
    title: 'IDE: Ctrl+K Ctrl+S with real keys opens Keyboard Shortcuts instead of saving; a single Ctrl+S still saves',
    layer: 'ide',
    issues: [807],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'files.autoSave': 'off' } });
        try {
            await ide.trustFolder().catch(() => undefined);
            await closeToasts(ide).catch(() => undefined);
            await setWindowSize(ide, 1400, 900).catch(() => undefined);
            const readme = project.abs('README.md');
            const original = fs.readFileSync(readme, 'utf8');

            // README.md open and changed, not saved.
            await ide.exec(() => document.querySelector('.activity-item[data-view="explorer"]')?.click());
            await ide.waitFor(() => Boolean(document.querySelector('[role="treeitem"][data-path="README.md"]')), { timeout: 20000, what: 'README.md in the Explorer' });
            await ide.exec(() => document.querySelector('[role="treeitem"][data-path="README.md"]').click());
            await ide.waitFor(() => { const area = document.querySelector('.monaco-editor textarea'); area?.focus(); return document.activeElement === area; }, { timeout: 15000, what: 'the editor focus' });
            await sleep(800);
            await ide.exec(() => { const area = document.querySelector('.monaco-editor textarea'); area.focus(); return document.execCommand('insertText', false, 'CHORD807\n'); });
            await ide.waitFor(() => document.querySelector('[data-testid="editor-tabs"] .editor-tab[aria-selected="true"]')?.classList.contains('is-dirty'), { timeout: 10000, what: 'the tab marked unsaved' });
            const focusEditor = async () => {
                focusWorkbench(ide);
                await sleep(300);
                await ide.exec(() => { document.querySelector('[data-testid="editor-tabs"] .editor-tab[data-path="README.md"]')?.click(); return true; });
                await ide.waitFor(() => { const area = document.querySelector('.monaco-editor textarea'); area?.focus(); return document.activeElement === area; }, { timeout: 10000, what: 'the editor focus' });
            };

            await evidence.check('Ctrl+K Ctrl+S (real keys, the editor focused) opens Keyboard Shortcuts and does not save', async () => {
                await focusEditor();
                xkey(ide, 'ctrl+k', 'ctrl+s');
                await sleep(1500);
                const shown = await ide.exec(shortcutsShown);
                const saved = fs.readFileSync(readme, 'utf8') !== original;
                assert.equal(saved, false, 'the file was saved: the menu took Ctrl+S');
                assert.equal(shown, true, 'Keyboard Shortcuts did not open');
                return { shown, saved };
            });
            await evidence.shot(ide.page(), 'chord', 'After Ctrl+K Ctrl+S with real keys');

            await evidence.check('A single Ctrl+S (real keys) still saves', async () => {
                await focusEditor();
                xkey(ide, 'ctrl+s');
                await sleep(1500);
                const text = fs.readFileSync(readme, 'utf8');
                assert.ok(text.startsWith('CHORD807\n'), text.slice(0, 60));
                return { saved: true };
            });

            await evidence.check('Ctrl+K then a plain key that is no chord, then Ctrl+S: the chord has ended and Ctrl+S saves', async () => {
                await ide.exec(() => { const area = document.querySelector('.monaco-editor textarea'); area.focus(); return document.execCommand('insertText', false, 'AGAIN\n'); });
                await sleep(300);
                await focusEditor();
                xkey(ide, 'ctrl+k', 'Escape');
                await sleep(200);
                xkey(ide, 'ctrl+s');
                await sleep(1500);
                const text = fs.readFileSync(readme, 'utf8');
                assert.ok(text.includes('AGAIN\n'), text.slice(0, 60));
                return { saved: true };
            });
        } finally {
            await ide.close();
        }
    },
};
