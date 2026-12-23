import type { SceneInfo } from '@codexr/core/agent-context/agentActions';
import { createStdioTransport } from '@codexr/core/agent-context/mcpStdioTransport';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { parseCommandLine, USAGE, type CommandLine } from './cli/args';
import { HeadlessHost, openWithSystem } from './host/headlessHost';
import { projectPaths, resolveInstallRoot, storageDirOf } from './host/kitPaths';
import { cleanChats, describeCleanChats } from './mcp/cleanChats';
import { createKitMcpServer } from './mcp/kitMcp';
import { answerOtherChats } from './mcp/launcherCommand';
import { KitRuntime, readSceneRecord } from './runtime/kitRuntime';
import { defaultExportFolder } from './runtime/sceneExport';
import { readStoredSettings } from './settings/applySettings';
import { settingsFromEnv } from './settings/kitSettings';
import { ownedBySession, processAncestors, stopSceneProcess } from './runtime/sceneStop';

/**
 * `codexr` (#1102, epic #1100): the Code-XR analysis from a terminal or from
 * an AI agent's MCP connection, with no VS Code extension and no IDE.
 * stdout carries the answer (or the MCP protocol); everything else goes to
 * stderr.
 */

export const KIT_VERSION = '0.1.0';

/** The session id Claude Code gives the processes it starts (its Bash tool, its MCP servers). */
function envSessionId(env: NodeJS.ProcessEnv = process.env): string | null {
    return env['CLAUDE_CODE_SESSION_ID'] || env['CLAUDE_SESSION_ID'] || null;
}

const log = (line: string): void => {
    process.stderr.write(`${line}\n`);
};

/** The person's settings of Code-XR in Claude Code (#1154): from it, or the last ones it gave. */
const personSettings = (): ReturnType<typeof settingsFromEnv> => settingsFromEnv(process.env) ?? readStoredSettings(storageDirOf());

function createHost(line: CommandLine, interactive: boolean): { host: HeadlessHost; paths: ReturnType<typeof projectPaths> } {
    const { installRoot, mode } = resolveInstallRoot(__dirname);
    const storageDir = storageDirOf();
    const paths = projectPaths(storageDir, line.root);
    const openUrl = process.env['CODEXR_NO_BROWSER'] === '1' ? async (): Promise<boolean> => false : openWithSystem;
    const host = new HeadlessHost({
        installRoot,
        mode,
        storageDir,
        workspaceStorageDir: paths.workspaceStorageDir,
        root: line.root,
        log,
        interactive,
        openUrl,
    });
    return { host, paths };
}

function waitForExit(runtime: KitRuntime): Promise<void> {
    return new Promise((resolve) => {
        let stopping = false;
        const stop = (): void => {
            if (stopping) {
                return;
            }
            stopping = true;
            log('Stopping the Code-XR scene…');
            void runtime.dispose().finally(resolve);
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        process.once('SIGHUP', stop);
    });
}

/** A runtime for a terminal command that analyses; null when the Python environment is missing and nobody agreed to create it. */
async function analysisRuntime(line: CommandLine): Promise<KitRuntime | null> {
    const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY;
    const { host, paths } = createHost(line, interactive);
    const runtime = new KitRuntime({
        root: line.root, host, paths, lan: line.lan, verbose: line.verbose, settings: personSettings(),
        // Run from Claude Code's Bash tool, "current" is that session.
        followContext: () => ({ clientName: process.env['CLAUDECODE'] === '1' ? 'claude-code' : null, envSessionId: envSessionId() }),
    });
    runtime.setAnswerOthers(answerOtherChats({ root: line.root, runtime }));
    if (!runtime.pythonReady()) {
        const agreed = line.yes || (interactive && await host.notifier.confirm(
            'Code-XR needs its Python environment. Creating it needs Python 3.9+ and downloads the analysis packages from PyPI (about 50 MB, once).',
            { actions: ['Create it'] },
        ) === 'Create it');
        if (!agreed) {
            log('Not created. Run `codexr setup` (or pass --yes) to create the Python environment.');
            await runtime.dispose();
            return null;
        }
    }
    return runtime;
}

async function runAnalysis(line: CommandLine, runtime: KitRuntime): Promise<SceneInfo> {
    const started = Date.now();
    const scene = await runtime.analyze({
        path: line.target, depth: line.depth, setupPython: true, open: line.open,
        ...(line.agentFlow ? { view: 'agent-flow' as const, follow: line.follow } : {}),
    });
    log(`Analysed ${scene.target}: ${scene.files ?? '?'} files in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    return scene;
}

/** `codexr export` (#1148, #1108): analyses, saves the scene and exits. */
async function exportCommand(line: CommandLine): Promise<number> {
    const runtime = await analysisRuntime(line);
    if (!runtime) {
        return 2;
    }
    try {
        const scene = await runAnalysis(line, runtime);
        process.stdout.write(`${await runtime.exportScene(line.out ?? defaultExportFolder(scene.target))}\n`);
        log('Open it through any static web server (README-EXPORT.md inside says how).');
        return 0;
    } finally {
        await runtime.dispose();
    }
}

async function analyze(line: CommandLine): Promise<number> {
    const runtime = await analysisRuntime(line);
    if (!runtime) {
        return 2;
    }
    const scene = await runAnalysis(line, runtime);
    if (scene.agentFlow) {
        log(scene.agentFlow.summary);
    }
    process.stdout.write(`${scene.url}\n`);
    log(line.lan
        ? 'Serving on every network interface (--lan): a headset on this network can open it with this computer\'s address.'
        : 'Serving on this computer only. Press Ctrl+C to stop.');
    await waitForExit(runtime);
    return 0;
}

async function setup(line: CommandLine): Promise<number> {
    const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY;
    const { host, paths } = createHost(line, interactive);
    const runtime = new KitRuntime({ root: line.root, host, paths, verbose: line.verbose });
    try {
        const agreed = line.yes || (interactive && await host.notifier.confirm(
            'Create the Code-XR Python environment? It needs Python 3.9+ and downloads the analysis packages from PyPI (about 50 MB).',
            { actions: ['Create it'] },
        ) === 'Create it');
        if (!agreed) {
            log('Nothing was created.');
            return 2;
        }
        await runtime.setupPython();
        log(runtime.pythonReady() ? 'The Code-XR Python environment is ready.' : 'The Python environment could not be created; see the messages above.');
        return runtime.pythonReady() ? 0 : 1;
    } finally {
        await runtime.dispose();
    }
}

function status(line: CommandLine): number {
    const storageDir = storageDirOf();
    const paths = projectPaths(storageDir, line.root);
    const scene = readSceneRecord(paths.sceneFile);
    const python = new PythonEnvStorage({ globalStorageUri: { fsPath: storageDir } }).isVenvValid();
    const { link: _link, ...shown } = scene ?? {};
    const report = { project: line.root, storage: paths.workspaceStorageDir, pythonReady: python, scene: scene && shown };
    if (line.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
        process.stdout.write([
            `Project: ${line.root}`,
            `Python environment: ${python ? 'ready' : 'not created (codexr setup)'}`,
            scene ? `Scene: ${scene.url} (${scene.files ?? '?'} files of ${scene.target}, served by process ${scene.pid})` : 'Scene: none running (codexr analyze)',
        ].join('\n') + '\n');
    }
    return 0;
}

async function open(line: CommandLine): Promise<number> {
    const scene = readSceneRecord(projectPaths(storageDirOf(), line.root).sceneFile);
    if (!scene) {
        log('No Code-XR scene is served for this project. Run `codexr analyze` first.');
        return 1;
    }
    process.stdout.write(`${scene.url}\n`);
    if (process.env['CODEXR_NO_BROWSER'] !== '1') {
        await openWithSystem(scene.url);
    }
    return 0;
}

/** The JSON a Claude Code hook gets on stdin; {} when there is none (a terminal) or it is not JSON. */
async function readHookInput(timeoutMs = 300): Promise<{ session_id?: unknown; cwd?: unknown }> {
    if (process.stdin.isTTY) {
        return {};
    }
    const text = await new Promise<string>((resolve) => {
        let data = '';
        const done = (): void => resolve(data);
        const timer = setTimeout(done, timeoutMs);
        timer.unref();
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (chunk: string) => { data += chunk; });
        process.stdin.once('end', () => { clearTimeout(timer); done(); });
        process.stdin.once('error', () => { clearTimeout(timer); done(); });
    });
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed as { session_id?: unknown; cwd?: unknown } : {};
    } catch {
        return {};
    }
}

async function stop(line: CommandLine): Promise<number> {
    const sceneFile = projectPaths(storageDirOf(), line.root).sceneFile;
    if (line.hook) {
        // SessionEnd hooks share a 1.5 s budget: SIGTERM, a short wait, never a kill,
        // and only the scene this session started (another chat may use the project's).
        const input = await readHookInput();
        const sessionId = typeof input.session_id === 'string' ? input.session_id : null;
        const ancestors = processAncestors(process.pid, 8);
        const result = await stopSceneProcess(sceneFile, {
            selfPid: process.pid, timeoutMs: 700, force: false,
            accept: (record) => ownedBySession(record.owner, sessionId, ancestors),
        });
        if (result.stopped) {
            log(`Code-XR: stopped the scene ${result.url} of this session.`);
        }
        return 0;
    }
    const result = await stopSceneProcess(sceneFile, { selfPid: process.pid });
    if (line.json) {
        process.stdout.write(`${JSON.stringify({ project: line.root, ...result }, null, 2)}\n`);
    } else if (result.stopped) {
        process.stdout.write(`Stopped the Code-XR scene ${result.url} (process ${result.pid}${result.forced ? ', killed after it did not exit in time' : ''}).\n`);
    } else {
        process.stdout.write('No Code-XR scene is running for this project.\n');
    }
    return 0;
}

/** A y/N question on stderr; false unless the person types y or yes. */
async function askYesNo(question: string): Promise<boolean> {
    const readline = await import('node:readline/promises');
    const prompt = readline.createInterface({ input: process.stdin, output: process.stderr });
    try {
        return /^(y|yes)$/i.test((await prompt.question(`${question} [y/N] `)).trim());
    } finally {
        prompt.close();
    }
}

/** `codexr clean-chats` (#1139): counts, asks (unless --yes), deletes. */
async function cleanChatsCommand(line: CommandLine): Promise<number> {
    const exceptSessionId = envSessionId();
    const preview = cleanChats({ root: line.root, exceptSessionId, confirm: false });
    if (!preview.deleted.length) {
        process.stdout.write(`${describeCleanChats(preview, line.root, false)}\n`);
        return 0;
    }
    if (!line.yes) {
        const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY;
        log(describeCleanChats(preview, line.root, false));
        if (!interactive) {
            log('Not deleted: run it in a terminal to answer, or pass --yes.');
            return 2;
        }
        if (!await askYesNo(`Delete ${preview.deleted.length === 1 ? 'it' : `these ${preview.deleted.length}`}?`)) {
            log('Nothing was deleted.');
            return 2;
        }
    }
    const result = cleanChats({ root: line.root, exceptSessionId, confirm: true });
    if (line.json) {
        process.stdout.write(`${JSON.stringify({ project: line.root, ...result }, null, 2)}\n`);
    } else {
        process.stdout.write(`${describeCleanChats(result, line.root, true)}\n`);
    }
    return result.skipped.some((skip) => skip.reason === 'failed' || skip.reason === 'unsafe') ? 1 : 0;
}

/** How long the MCP server may take to close its scene before it exits anyway (ms). */
const MCP_SHUTDOWN_GRACE_MS = 5000;

async function mcp(line: CommandLine): Promise<number> {
    const { host, paths } = createHost(line, false);
    let server: ReturnType<typeof createKitMcpServer> | null = null;
    const runtime = line.readOnly ? null : new KitRuntime({
        root: line.root, host, paths, verbose: line.verbose, settings: personSettings(),
        followContext: () => ({ clientName: server?.clientInfo()?.name ?? null, envSessionId: envSessionId() }),
    });
    runtime?.setAnswerOthers(answerOtherChats({ root: line.root, runtime }));
    server = createKitMcpServer({ root: line.root, stateFile: paths.stateFile, runtime, sessionId: () => envSessionId(), launcher: line.launcher, settings: personSettings() });
    await server.connect(createStdioTransport());
    // The client went away: it closed stdin, closed the terminal (SIGHUP),
    // stopped us (SIGTERM/SIGINT), or stdout broke under a write (EPIPE).
    // Every path stops the scene and its servers, so nothing outlives the chat (#1126).
    await new Promise<void>((resolve) => {
        process.stdin.once('end', resolve);
        process.stdin.once('close', resolve);
        process.stdout.once('error', () => resolve());
        process.once('SIGTERM', resolve);
        process.once('SIGINT', resolve);
        process.once('SIGHUP', resolve);
    });
    const grace = setTimeout(() => process.exit(0), MCP_SHUTDOWN_GRACE_MS);
    grace.unref();
    await runtime?.dispose();
    return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
    const line = parseCommandLine(argv, process.cwd(), process.env);
    if ('error' in line) {
        log(`${line.error}\n\n${USAGE}`);
        return 64;
    }
    switch (line.command) {
        case 'version':
            process.stdout.write(`${KIT_VERSION}\n`);
            return 0;
        case 'help':
            process.stdout.write(`${USAGE}\n`);
            return 0;
        case 'analyze':
        case 'serve':
            return analyze(line);
        case 'setup':
            return setup(line);
        case 'status':
            return status(line);
        case 'open':
            return open(line);
        case 'stop':
            return stop(line);
        case 'export':
            return exportCommand(line);
        case 'clean-chats':
            return cleanChatsCommand(line);
        case 'mcp':
            return mcp(line);
    }
}

main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
        log(`codexr: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    },
);
