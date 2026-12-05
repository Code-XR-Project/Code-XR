// #518: the Monaco contributions the IDE never uses, dropped from the renderer
// bundle by a `pre` plugin (scripts/viteConfigs.mjs), like the LSP client (#499).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import { MONACO_CONTRIBUTION_HOSTS, MONACO_UNUSED_CONTRIBUTIONS, stripUnusedMonacoContributions } from '../scripts/viteConfigs.mjs';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const MONACO_VS = path.resolve(IDE_ROOT, '..', '..', 'node_modules', 'monaco-editor', 'esm', 'vs');
const contributions = MONACO_UNUSED_CONTRIBUTIONS as string[];
const strip = stripUnusedMonacoContributions as (code: string, file?: string) => string;

function sources(dir: string): string[] {
    return fs.readdirSync(path.join(IDE_ROOT, dir), { recursive: true }).map(String).filter((name) => name.endsWith('.ts')).map((name) => path.join(dir, name));
}

describe('Unused Monaco contributions (#518)', () => {
    it('strips both files that import every contribution, and only those', () => {
        assert.ok(MONACO_CONTRIBUTION_HOSTS.test('/repo/node_modules/monaco-editor/esm/vs/index.js'));
        assert.ok(MONACO_CONTRIBUTION_HOSTS.test('C:\\repo\\node_modules\\monaco-editor\\esm\\vs\\internal\\common\\workers.js'));
        assert.ok(!MONACO_CONTRIBUTION_HOSTS.test('/repo/node_modules/monaco-editor/esm/vs/editor/editor.api.js'));
        assert.ok(!MONACO_CONTRIBUTION_HOSTS.test('/repo/node_modules/monaco-editor/esm/vs/languages/definitions/css/register.js'));
    });

    for (const host of ['index.js', path.join('internal', 'common', 'workers.js')]) {
        it(`drops every listed contribution from the installed ${host} and keeps the rest`, () => {
            const code = fs.readFileSync(path.join(MONACO_VS, host), 'utf8').replace(/\r\n/g, '\n');
            const stripped = strip(code, host);
            for (const contribution of contributions) {
                assert.ok(code.includes(contribution), `${host} imports ${contribution}`);
                assert.ok(!stripped.includes(contribution), `${contribution} left in ${host}`);
            }
            // The colour picker (CSS files), suggest, hover and find stay.
            for (const kept of ['colorPicker/browser/colorPickerContribution.js', 'suggest/browser/suggestController.js', 'hover/browser/hoverContribution.js', 'find/browser/findController.js']) {
                assert.ok(stripped.includes(kept), `${kept} kept`);
            }
            const imports = (text: string): number => (text.match(/^import '/gm) ?? []).length;
            assert.equal(imports(code) - imports(stripped), contributions.length);
        });
    }

    it('fails the build when Monaco renames a contribution', () => {
        assert.throws(() => strip("import './editor/contrib/folding/browser/folding.js';\n", 'index.js'), /index\.js no longer imports editor\/contrib\/floatingMenu/);
    });

    it('drops nothing the IDE uses: no inline completion provider and no option turning a dropped one on', () => {
        for (const file of [...sources('src/renderer'), ...sources('src/extensionHost')]) {
            const code = fs.readFileSync(path.join(IDE_ROOT, file), 'utf8').replace(/\r\n/g, '\n');
            assert.doesNotMatch(code, /registerInlineCompletion|inlineSuggest\s*:|experimentalGpuAcceleration|mouseMiddleClickAction|showMarkSectionHeaders|showRegionSectionHeaders/, file);
        }
    });
});
