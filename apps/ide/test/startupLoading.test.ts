// #499: start-up loading. The idle wait the editor's and the terminal's chunks
// load after, the Monaco LSP client left out of the renderer, and the sidecar's
// split (the services out of its entry chunk).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterIdle, IDLE_TIMEOUT_MS, type IdleHost } from '../src/renderer/startup/idle.ts';
// @ts-expect-error -- a build script in plain JavaScript, no declarations
import { MONACO_LSP_CLIENT } from '../scripts/viteConfigs.mjs';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8');

function fakeHost(idle: boolean): IdleHost & { timers: Array<{ ms: number; run: () => void }>; idleCalls: Array<{ timeout: number | undefined; run: () => void }> } {
    const timers: Array<{ ms: number; run: () => void }> = [];
    const idleCalls: Array<{ timeout: number | undefined; run: () => void }> = [];
    return {
        timers,
        idleCalls,
        setTimeout: (run, ms) => timers.push({ ms, run }),
        ...(idle ? { requestIdleCallback: (run: () => void, options?: { timeout: number }) => idleCalls.push({ timeout: options?.timeout, run }) } : {}),
    };
}

describe('Start-up loading (#499)', () => {
    it('waits for the delay, then for an idle period where the engine has one', async () => {
        const host = fakeHost(true);
        let done = false;
        const waiting = afterIdle(200, host).then(() => { done = true; });
        assert.deepEqual(host.timers.map((timer) => timer.ms), [200]);
        host.timers[0]?.run();
        await Promise.resolve();
        assert.equal(done, false, 'not before the idle callback');
        assert.equal(host.idleCalls[0]?.timeout, IDLE_TIMEOUT_MS, 'never put off for long');
        host.idleCalls[0]?.run();
        await waiting;
        assert.equal(done, true);
    });

    it('goes on after the delay on WebKit, which has no requestIdleCallback', async () => {
        const host = fakeHost(false);
        const waiting = afterIdle(50, host);
        host.timers[0]?.run();
        await waiting;
        assert.equal(host.idleCalls.length, 0);
    });

    it('loads the editor and the terminal ahead without creating either', () => {
        const main = read('src/renderer/main.ts');
        const warmUp = main.slice(main.indexOf('// #499: what the first file and the first terminal need'), main.indexOf('// scripts/bench.mjs'));
        assert.ok(warmUp.length > 0 && warmUp.length < 2000);
        assert.match(warmUp, /editorModules\(\)/);
        assert.match(warmUp, /terminal\.preload\(\)/);
        assert.doesNotMatch(warmUp, /editorGroup\(\)|newTerminal|toggle\(\)/, 'modules only: no editor, model, worker or shell');
    });

    it('leaves only Monaco\'s LSP client out of the renderer', () => {
        assert.ok(MONACO_LSP_CLIENT.test('/repo/node_modules/monaco-editor/esm/external/monaco-lsp-client/out/index.js'));
        assert.ok(MONACO_LSP_CLIENT.test('C:\\repo\\node_modules\\monaco-editor\\esm\\external\\monaco-lsp-client\\out\\index.js'));
        assert.ok(!MONACO_LSP_CLIENT.test('/repo/node_modules/monaco-editor/esm/vs/editor/editor.main.js'));
        assert.ok(!MONACO_LSP_CLIENT.test('/repo/node_modules/vscode-languageserver-types/lib/esm/main.js'));
        // The IDE's own language client never uses it.
        for (const dir of ['src/renderer', 'src/shared']) {
            for (const file of fs.readdirSync(path.join(IDE_ROOT, dir), { recursive: true }).map(String).filter((name) => name.endsWith('.ts'))) {
                assert.doesNotMatch(read(path.join(dir, file)), /monaco\.lsp\b|monaco-lsp-client/, file);
            }
        }
    });

    it('sends the window\'s policy before the sidecar loads its services', () => {
        const entry = read('src/sidecar/index.ts');
        const imports = [...entry.matchAll(/^import (?!type).* from '([^']+)';$/gm)].map((match) => match[1]);
        for (const heavy of ['../main/boot.ts', './session.ts', './smokeRun.ts', './nativeWorkspace.ts', './nativeTerminal.ts', './profileMigration.ts']) {
            assert.ok(!imports.includes(heavy), `${heavy} is loaded after the policy, not with the entry`);
        }
        assert.ok(entry.indexOf('win.attach(csp)') < entry.indexOf("import('./session.ts')"), 'the policy first');
        // The core holds the page's calls to its own channels until the services are up (native.rs).
        assert.match(read('src/sidecar/tauriHost.ts'), /hostNotify\('ipc\.open'\)/);
        assert.match(read('src-tauri/src/host.rs'), /"ipc\.open" =>/);
        assert.match(read('src-tauri/src/main.rs'), /native\.wait_for_ipc\(\);\s*\/\/ Handed on once its handler runs/);
        // The start-up folder's own change event, which can now arrive before the page's first read, reloads nothing.
        assert.match(read('src/renderer/main.ts'), /if \(\(current\?\.root \?\? null\) !== \(workspace\?\.root \?\? null\)\) \{\s*workspaceChanged\(workspace\);/);
    });
});
