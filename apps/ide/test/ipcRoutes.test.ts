import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'vite';
// @ts-expect-error -- a script in plain JavaScript, no declarations
import { IDE_ROOT, nodeTargetConfig } from '../scripts/viteConfigs.mjs';
import type * as Host from '../src/sidecar/tauriHost.ts';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import type { registerIpcHandlers } from '../src/main/ipc.ts';
import type { setWorkspace } from '../src/main/workspace/workspaceWindows.ts';
import type { showScene } from '../src/main/analysis/sceneView.ts';
import type { pendingSceneNotes } from '@codexr/core/server/analysis/sceneNotes';
import type { pendingRefactors } from '@codexr/core/server/analysis/handsRefactor';
import { ALLOWED_IPC_CHANNELS, IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import { LAUNCH_PATH, LAUNCH_TEMPLATE, RESTRICTED_DEBUG_MESSAGE } from '../src/shared/debug.ts';
import { RESTRICTED_TASKS_MESSAGE, USER_TASKS_PATH, USER_TASKS_TEMPLATE } from '../src/shared/tasks.ts';
import { NATIVE_IPC_CHANNELS } from '../src/shared/nativeChannels.ts';
import { EXTENSION_IPC_CHANNELS } from '../src/shared/extensions.ts';

/**
 * What `ipc.ts` registers and where each of its own channels goes: every
 * service is a recorder, so a test reads the call a channel ends in, with its
 * arguments. The handlers of a domain with its own `register…Handlers` (Git,
 * agents, tasks…) are tested with that domain.
 */
const ORIGIN = 'codexr://app';
const calls: string[] = [];

function show(value: unknown): string {
    if (typeof value === 'function') { return 'fn'; }
    if (value instanceof tauriHost.TauriWebContents) { return '<contents>'; }
    if (value instanceof tauriHost.TauriBrowserWindow) { return '<window>'; }
    return JSON.stringify(value, (_key, item: unknown) => (typeof item === 'function' ? 'fn' : typeof item === 'string' ? fromRoot(item) : item)) ?? 'undefined';
}

/** A path of the test's folder as `<root>/a.ts`, whatever the platform's separator. */
function fromRoot(text: string): string {
    return text.startsWith(root) ? `<root>${text.slice(root.length).replaceAll(path.sep, '/')}` : text;
}

/** A service that records every call under its path (`core.analysis.closeScene(<window>)`) and answers `answers[path]`. */
function recorder(name: string, answers: Readonly<Record<string, unknown>> = {}): never {
    return new Proxy(() => undefined, {
        get: (_target, key) => (typeof key === 'symbol' || key === 'then' ? undefined : recorder(`${name}.${key}`, answers)),
        apply: (_target, _this, args: unknown[]) => {
            calls.push(`${name}(${args.map(show).join(', ')})`);
            const answer = answers[name];
            return typeof answer === 'function' ? (answer as (...given: unknown[]) => unknown)(...args) : answer;
        },
    }) as never;
}

/** ipc.ts reaches core modules Node cannot load by stripping their types, so it is bundled as the sidecar is. */
async function bundle(outDir: string): Promise<void> {
    const entry = path.join(outDir, 'entry.ts');
    const from = (file: string): string => JSON.stringify(path.join(IDE_ROOT, 'src', file));
    fs.writeFileSync(entry, `export * as tauriHost from ${from('sidecar/tauriHost.ts')};
export { registerIpcHandlers } from ${from('main/ipc.ts')};
export { setWorkspace } from ${from('main/workspace/workspaceWindows.ts')};
export { showScene } from ${from('main/analysis/sceneView.ts')};
export { pendingSceneNotes } from '@codexr/core/server/analysis/sceneNotes';
export { pendingRefactors } from '@codexr/core/server/analysis/handsRefactor';\n`);
    const config = nodeTargetConfig('sidecar');
    await build({ ...config, build: { ...config.build, outDir, emptyOutDir: false, ssr: entry } });
    main = createRequire(import.meta.url)(path.join(outDir, 'index.cjs')) as Bundle;
    tauriHost = main.tauriHost;
}

interface Bundle {
    readonly tauriHost: typeof Host;
    readonly registerIpcHandlers: typeof registerIpcHandlers;
    readonly setWorkspace: typeof setWorkspace;
    readonly showScene: typeof showScene;
    readonly pendingSceneNotes: typeof pendingSceneNotes;
    readonly pendingRefactors: typeof pendingRefactors;
}
let main: Bundle;
let tauriHost: typeof Host;
let base = '';
let root = '';
let win: Host.TauriBrowserWindow;
/** The events the windows were sent, as `<window> <channel>`, and what each carried. */
const sent: string[] = [];
const payloads: unknown[] = [];
const invokeFrom = (window: string, channel: string, ...args: unknown[]): Promise<unknown> => tauriHost.handleInvoke({ window, url: `${ORIGIN}/index.html`, channel, args });
const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => invokeFrom(win.label, channel, ...args);

/** The service calls one invocation made. */
async function route(channel: string, ...args: unknown[]): Promise<string[]> {
    calls.length = 0;
    await invoke(channel, ...args);
    return [...calls];
}

/** The extensions service registers its own channels (extensionsService.ts, extensionHostManager.ts). */
function registerExtensions(handle: (channel: string, handler: () => null) => void): void {
    Object.values(EXTENSION_IPC_CHANNELS).forEach((channel) => handle(channel, () => null));
}

/** A function dropped on another file, as the scene sends it. */
const MOVE = { op: 'move-function', source: { path: 'a.ts', name: 'parse', lineStart: 1, lineEnd: 2 }, target: { path: 'b.ts', after: null, before: null } } as const;
const PREVIEW = { lines: 2 } as never;
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20); });

const report = { effective: {}, errors: [] };

before(async () => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-routes-')));
    await bundle(base);
    root = path.join(base, 'project');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'a.ts'), 'export {};\n');
    const peer: RpcPeer = new RpcPeer({
        write: (line) => {
            const message = JSON.parse(line) as { id?: number; method?: string; params?: { window?: string; channel?: string; payload?: unknown } };
            // The experiment panel's state follows on a timer, whatever the test does.
            if (message.method === 'webview.send' && !message.params?.channel?.startsWith('codexr:experiment:')) {
                sent.push(`${message.params?.window} ${message.params?.channel}`);
                payloads.push(message.params?.payload);
            }
            if (message.id !== undefined) {
                setImmediate(() => peer.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: null })));
            }
        },
    });
    tauriHost.attachCore(peer);
    win = tauriHost.TauriBrowserWindow.adopt('main-routes');
    await main.setWorkspace(win.webContents, root);
    main.registerIpcHandlers({
        origins: new Set([ORIGIN]),
        isDevelopment: false,
        isSmoke: true,
        core: recorder('core', {
            'core.analysis.openFromScene': { path: 'a.ts' },
            'core.analysis.placeSceneNote': { kind: 'file', path: 'a.ts', metrics: [], text: 'why?' },
            'core.analysis.checkSceneRefactor': Promise.resolve({ ok: true, proposal: MOVE, preview: PREVIEW }),
        }),
        terminal: recorder('terminal'),
        settings: recorder('settings', { 'settings.snapshot': Promise.resolve(report), 'settings.update': Promise.resolve(report) }),
        keybindings: recorder('keybindings', { 'keybindings.update': Promise.resolve({ entries: [] }), 'keybindings.writeText': Promise.resolve({ entries: [] }) }),
        output: recorder('output'),
        agents: recorder('agents'),
        lsp: recorder('lsp'),
        agentSessions: recorder('agentSessions'),
        extensions: recorder('extensions', { 'extensions.register': registerExtensions }),
    });
    tauriHost.openIpc();
});
after(() => fs.rmSync(base, { recursive: true, force: true }));

/** Short names of what the calls below pass. */
const WINDOW = '<window>';
const CONTENTS = '<contents>';
const WORKSPACE = '{"root":"<root>","realRoot":"<root>","rules":[]}';

describe('IPC routes', () => {
    it('serves every channel of the contract, here or in the core, and none twice', async () => {
        for (const channel of ALLOWED_IPC_CHANNELS) {
            if (!NATIVE_IPC_CHANNELS.has(channel)) {
                assert.throws(() => tauriHost.ipcMain.handle(channel, () => null), /second handler/, channel);
            }
        }
        for (const channel of NATIVE_IPC_CHANNELS) {
            await assert.rejects(invoke(channel), /No handler registered/, channel);
        }
    });

    it('refuses a call from a page that is not the IDE\'s', async () => {
        calls.length = 0;
        await assert.rejects(tauriHost.handleInvoke({ window: win.label, url: 'https://example.com/', channel: IPC_CHANNELS.pythonRemove, args: [] }), /Refused/);
        assert.deepEqual(calls, []);
    });

    // Channel, arguments, and the service calls it ends in.
    const routes: ReadonlyArray<readonly [keyof typeof IPC_CHANNELS, readonly unknown[], readonly string[]]> = [
        ['settingsGet', [], [`settings.snapshot(${WORKSPACE})`]],
        ['settingsUpdate', ['user', 'editor.fontSize', 14], [`settings.update(${WORKSPACE}, "user", "editor.fontSize", 14)`]],
        ['settingsUpdate', ['user', 'analysis.excludedFolders', []], [`settings.update(${WORKSPACE}, "user", "analysis.excludedFolders", [])`, 'settings.snapshot(null)']],
        ['settingsFolderFile', [], [`settings.ensureFolderFile(${WORKSPACE})`]],
        ['keybindingsGet', [], ['keybindings.snapshot()']],
        ['keybindingsUpdate', [[]], ['keybindings.update([])']],
        ['keybindingsReadText', [], ['keybindings.text()']],
        ['keybindingsWriteText', ['[]'], ['keybindings.writeText("[]")']],
        ['outputLines', ['ide'], ['output.lines("ide")']],
        ['outputClear', ['ide'], ['output.clear("ide")']],
        ['problemsFunctionMetrics', [], [`core.metrics.snapshot(${CONTENTS})`]],
        ['problemsFileFunctions', ['a.ts'], [`core.metrics.fileFunctions(${CONTENTS}, "<root>", "a.ts", "<root>/a.ts")`]],
        ['pythonStatus', [], ['core.python.status()']],
        ['pythonSetUp', [], ['core.python.setUp()']],
        ['pythonRemove', [], ['core.python.remove()']],
        ['analysisAnalyse', ['directory-xr-deep', { path: 'a.ts' }, { auto: true }], [`core.analysis.analyse(${WINDOW}, "<root>", "directory-xr-deep", {"path":"a.ts"}, {"auto":true})`]],
        ['analysisAnalyse', ['directory-xr-deep', { path: 'a.ts' }], [`core.analysis.analyse(${WINDOW}, "<root>", "directory-xr-deep", {"path":"a.ts"}, {"auto":false})`]],
        ['analysisGetAutoStart', [], ['core.analysis.autoStart()']],
        ['analysisSetAutoStart', ['xr-deep'], ['core.analysis.setAutoStart("xr-deep")']],
        ['analysisSetSceneNoteMarkers', [['a.ts']], [`core.analysis.setSceneNoteMarkers(${WINDOW}, "<root>", ["a.ts"])`]],
        ['analysisCloseScene', [], [`core.analysis.closeScene(${WINDOW})`]],
        ['analysisShareScene', [], [`core.analysis.shareScene(${WINDOW})`]],
        ['analysisStopSharingScene', [], [`core.analysis.stopSharingScene(${WINDOW})`]],
        ['analysisCopySceneAddress', ['local'], [`core.analysis.copySceneAddress(${WINDOW}, "local")`]],
        ['analysisRevealInScene', ['a.ts', {}], [`core.analysis.revealInScene(${CONTENTS}, "<root>/a.ts", {"fly":true})`]],
        ['analysisRiskOf', ['a.ts'], [`core.analysis.outputDirectory(${CONTENTS})`]],
        ['analysisProjectBriefing', ['dark'], [`core.analysis.outputDirectory(${CONTENTS})`]],
        ['analysisHighlightInScene', [{ files: [{ path: 'a.ts' }, { path: '../b.ts' }] }], [`core.analysis.highlightInScene(${CONTENTS}, [{"absolutePath":"<root>/a.ts"}])`]],
        ['analysisClearSceneHighlight', [], [`core.analysis.clearSceneHighlight(${CONTENTS})`]],
        ['analysisAnalyzeInScene', ['a.ts'], [`core.analysis.analyzeInScene(${CONTENTS}, "<root>/a.ts")`]],
        ['analysisEnterXr', [], [`core.analysis.enterXr(${WINDOW})`]],
        ['analysisOpenSceneInBrowser', [], [`core.analysis.openSceneInBrowser(${WINDOW}, fn)`]],
        ['analysisHeadsetLink', [], [`core.analysis.headsetLink(${WINDOW})`]],
        ['analysisReloadScene', [], [`core.analysis.reloadScene(${WINDOW})`]],
        ['analysisRerunScene', [], [`core.analysis.rerunScene(${WINDOW}, "<root>")`]],
        ['analysisSetFollowsChanges', [true], ['core.analysis.setFollowsChanges(true)']],
    ];
    for (const [name, args, expected] of routes) {
        it(`${name}(${JSON.stringify(args).slice(1, -1)})`, async () => {
            assert.deepEqual(await route(IPC_CHANNELS[name], ...args), expected);
        });
    }

    // What the renderer may not send.
    const refused: ReadonlyArray<readonly [keyof typeof IPC_CHANNELS, readonly unknown[], RegExp]> = [
        ['appWriteClipboard', [3], /must be a string/],
        ['appConfirm', [null], /must be a string/],
        ['workspaceOpenExternalLink', ['file:///etc/passwd'], /Only http/],
        ['workspaceOpenRecent', ['/etc'], /recently opened/],
        ['analysisAnalyse', ['nope', {}], /Unknown analysis kind/],
        ['analysisSetAutoStart', ['nope'], /Unknown auto-start mode/],
        ['analysisCopySceneAddress', ['nope'], /Unknown scene address/],
        ['analysisAskFile', ['a.ts', null], /needs a path and a question/],
        ['analysisHighlightInScene', [null], /Nothing to show/],
        ['analysisSetFollowsChanges', ['yes'], /on or off/],
        ['analysisAnalyzeInScene', ['../b.ts'], /./],
    ];
    for (const [name, args, message] of refused) {
        it(`refuses ${name}(${JSON.stringify(args).slice(1, -1)})`, async () => {
            calls.length = 0;
            await assert.rejects(invoke(IPC_CHANNELS[name], ...args), message);
            assert.deepEqual(calls, []);
        });
    }

    it('tells every window about a user setting or a keybinding, and only its own about a folder setting', async () => {
        const told = async (channel: string, ...args: unknown[]): Promise<string[]> => {
            sent.length = 0;
            await invoke(channel, ...args);
            return [...sent];
        };
        tauriHost.TauriBrowserWindow.adopt('second');
        const both = (event: string): string[] => [`main-routes ${event}`, `second ${event}`];
        assert.deepEqual(await told(IPC_CHANNELS.settingsUpdate, 'user', 'editor.fontSize', 14), both(IPC_EVENTS.settingsChanged));
        assert.deepEqual(await told(IPC_CHANNELS.settingsUpdate, 'folder', 'editor.fontSize', 14), [`main-routes ${IPC_EVENTS.settingsChanged}`]);
        assert.deepEqual(await told(IPC_CHANNELS.keybindingsUpdate, []), both(IPC_EVENTS.keybindingsChanged));
        assert.deepEqual(await told(IPC_CHANNELS.keybindingsWriteText, '[]'), both(IPC_EVENTS.keybindingsChanged));
    });
    it('writes tasks.json and launch.json from their templates once, and only with a folder open', async () => {
        tauriHost.TauriBrowserWindow.adopt('no-folder');
        for (const [channel, file, template, refusal] of [
            [IPC_CHANNELS.tasksConfigure, USER_TASKS_PATH, USER_TASKS_TEMPLATE, 'Open a folder to configure its tasks.'],
            [IPC_CHANNELS.debugConfigure, LAUNCH_PATH, LAUNCH_TEMPLATE, 'Open a folder to configure its debugging.'],
        ] as const) {
            await assert.rejects(invokeFrom('no-folder', channel), { message: refusal });
            assert.equal(await invoke(channel), file);
            const written = path.join(root, ...file.split('/'));
            assert.equal(fs.readFileSync(written, 'utf8'), template);
            fs.writeFileSync(written, '{}');
            assert.equal(await invoke(channel), file);
            assert.equal(fs.readFileSync(written, 'utf8'), '{}', 'the person\'s file is left alone');
        }
    });

    it('runs no task and debugs nothing without a folder, or in one that is not trusted', async () => {
        for (const [channel, noFolder, restricted] of [
            [IPC_CHANNELS.tasksRun, 'Open a folder to run its tasks.', RESTRICTED_TASKS_MESSAGE],
            [IPC_CHANNELS.tasksRunFile, 'Open a folder to run its tasks.', RESTRICTED_TASKS_MESSAGE],
            [IPC_CHANNELS.debugInstallAdapter, 'Open a folder to debug its code.', RESTRICTED_DEBUG_MESSAGE],
        ] as const) {
            await assert.rejects(invokeFrom('no-folder', channel, 'a.ts'), { message: noFolder });
            await assert.rejects(invoke(channel, 'a.ts'), { message: restricted });
        }
    });

    it('takes a scene view\'s messages, and only a scene view\'s, to its own window', async () => {
        await main.showScene(win, 'http://localhost:4321/', 50);
        const from = async (webview: string, message: unknown): Promise<{ calls: string[]; sent: string[]; payload: unknown }> => {
            calls.length = 0; sent.length = 0; payloads.length = 0;
            tauriHost.handleSceneMessage({ webview, url: 'http://localhost:4321/', message });
            await settled();
            return { calls: [...calls], sent: [...sent], payload: payloads[0] };
        };
        const open = { type: 'open-in-editor', target: { path: 'a.ts', line: 3 } };
        assert.deepEqual(await from('scene-1', open), {
            calls: ['core.analysis.openFromScene(<window>, "<root>", {"path":"a.ts","line":3})'],
            sent: [`main-routes ${IPC_EVENTS.analysisOpenInEditor}`], payload: { path: 'a.ts' },
        });
        assert.deepEqual(await from('scene-1', { type: 'scene-note', note: { kind: 'file', path: 'a.ts', text: 'why?' } }), {
            calls: ['core.analysis.placeSceneNote(<window>, "<root>", {"kind":"file","path":"a.ts","metrics":[],"text":"why?"})'],
            sent: [`main-routes ${IPC_EVENTS.analysisSceneNote}`], payload: { kind: 'file', path: 'a.ts', metrics: [], text: 'why?' },
        });
        assert.deepEqual(await from('scene-1', { type: 'scene-refactor', proposal: MOVE }), {
            calls: [`core.analysis.checkSceneRefactor(<window>, "<root>", ${JSON.stringify(MOVE)})`],
            sent: [`main-routes ${IPC_EVENTS.analysisSceneRefactor}`], payload: { proposal: MOVE, preview: PREVIEW },
        });
        for (const label of ['main-routes', 'scene-9']) {
            assert.deepEqual(await from(label, open), { calls: [], sent: [], payload: undefined });
        }
    });

    it('routes a note or a refactor of a scene in a browser to the window whose folder holds the file', async () => {
        const place = (file: string) => ({ absolutePath: path.join(root, file), workspacePath: file });
        const pendingNotes = main.pendingSceneNotes();
        const proposals = main.pendingRefactors();
        const routed = async (add: () => unknown): Promise<unknown[]> => {
            sent.length = 0; payloads.length = 0;
            add();
            await settled();
            return sent.map((event, index) => [event, payloads[index]]);
        };
        const note = { kind: 'file', path: 'a.ts', metrics: ['LOC 3'], text: 'why?' } as const;
        const noteEvent = `main-routes ${IPC_EVENTS.analysisSceneNote}`;
        assert.deepEqual(await routed(() => pendingNotes.add(note, place('sub/a.ts'))), [[noteEvent, { ...note, path: 'sub/a.ts' }]]);
        assert.deepEqual(await routed(() => pendingNotes.add({ ...note, kind: 'folder' }, place('.'))), [[noteEvent, { ...note, kind: 'folder', path: '.' }]]);
        assert.deepEqual(await routed(() => pendingNotes.add(note, place('../other/a.ts'))), []);
        const refactorEvent = `main-routes ${IPC_EVENTS.analysisSceneRefactor}`;
        const places = (file: string) => ({ source: place(file), target: place('b.ts'), workspaceRoot: root });
        assert.deepEqual(await routed(() => proposals.add(MOVE, PREVIEW, places('a.ts'))), [[refactorEvent, { proposal: MOVE, preview: PREVIEW }]]);
        assert.deepEqual(await routed(() => proposals.add(MOVE, PREVIEW, places('../a.ts'))), []);
        assert.deepEqual(await routed(() => proposals.add(MOVE, PREVIEW, places('.'))), []);
        assert.equal(pendingNotes.notes.size + proposals.proposals.size, 0, 'the notes and proposals are taken');
    });
});
