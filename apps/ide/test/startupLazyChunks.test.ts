// #518: what the page loads on demand instead of at start-up: the Markdown
// preview, the extensions' language side, the QR encoder, the launch animation
// and the guided tour.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { needsEditorLanguages } from '../src/renderer/extensions/languageModel.ts';
import { lazyGuidedTour, type LazyTour } from '../src/renderer/tour/lazyTour.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const staticImports = (file: string): string[] => [...read(file).matchAll(/^import (?!type)[^;]* from '([^']+)';$/gm)].map((match) => match[1] ?? '');

const summary = { themes: [], iconThemes: [], languages: [] as string[], grammars: 0, snippets: 0, commands: [], views: [], settings: 0, keybindings: 0, localizations: [] };

describe('Start-up chunks loaded on demand (#518)', () => {
    it('loads the extensions\' language side only for an enabled extension with code, languages or grammars', () => {
        assert.equal(needsEditorLanguages([]), false);
        assert.equal(needsEditorLanguages([{ state: 'enabled', hasCode: false, contributes: { ...summary, themes: [] } }]), false, 'a theme alone');
        assert.equal(needsEditorLanguages([{ state: 'enabled', hasCode: true, contributes: summary }]), true, 'code: onLanguage, document sync, LSP-like features');
        assert.equal(needsEditorLanguages([{ state: 'enabled', hasCode: false, contributes: { ...summary, grammars: 1 } }]), true);
        assert.equal(needsEditorLanguages([{ state: 'enabled', hasCode: false, contributes: { ...summary, languages: ['toml'] } }]), true);
        assert.equal(needsEditorLanguages([{ state: 'disabled', hasCode: true, contributes: summary }]), false);
        const wiring = read('src/renderer/extensions/extensionsWiring.ts');
        assert.match(wiring, /if \(!editorLoaded \|\| languagesStarted \|\| !needsEditorLanguages\(installed\)\)/);
        // Re-checked when the extensions are listed and whenever they change.
        assert.equal(wiring.match(/installed = (?:list|event\.installed);\n\s*(?:view\.setInstalled\(event\.installed\);\n\s*)?startLanguages\(\);/g)?.length, 2);
    });

    it('imports the preview, the QR encoder, the animation and the tour dynamically', () => {
        assert.ok(!staticImports('src/renderer/editor/editorGroup.ts').includes('./markdownPreview.ts'));
        assert.match(read('src/renderer/editor/lazyMarkdownPreview.ts'), /import\('\.\/markdownPreview\.ts'\)/);
        for (const file of ['src/renderer/sceneXrControls.ts', 'src/renderer/codexr/sceneSection.ts']) {
            assert.ok(!staticImports(file).some((source) => /headsetQr|sceneQr|sceneXrControls/.test(source)), file);
        }
        assert.ok(!staticImports('src/renderer/startup/launchController.ts').some((source) => /launchAnimation|launchModel/.test(source)));
        assert.ok(!staticImports('src/renderer/main.ts').some((source) => /tourView/.test(source)));
    });

    it('creates the tour on its first start, handing it a hold from the animation', async () => {
        const calls: string[] = [];
        const fake: LazyTour = {
            start: () => calls.push('start'),
            get isOpen() { return calls.includes('start'); },
            hold: () => calls.push('hold'),
            release: () => calls.push('release'),
        };
        let loads = 0;
        const tour = lazyGuidedTour({}, async () => {
            loads += 1;
            return { createGuidedTour: () => fake };
        });
        tour.hold();
        tour.release();
        tour.hold();
        assert.equal(loads, 0, 'nothing loaded before it opens');
        assert.equal(tour.isOpen, false);
        tour.start();
        tour.start();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(loads, 1);
        assert.deepEqual(calls, ['hold', 'start', 'start']);
        assert.equal(tour.isOpen, true);
        tour.release();
        assert.deepEqual(calls.at(-1), 'release');
    });
});
