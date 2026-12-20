import { createStdioTransport } from '@codexr/core/agent-context/mcpStdioTransport';
import { PythonEnvStorage } from '@codexr/core/python-env/pythonEnvStorage';
import { parseCommandLine, USAGE, type CommandLine } from './cli/args';
import { HeadlessHost, openWithSystem } from './host/headlessHost';
import { projectPaths, resolveInstallRoot, storageDirOf } from './host/kitPaths';
import { createKitMcpServer } from './mcp/kitMcp';
import { KitRuntime, readSceneRecord } from './runtime/kitRuntime';

/**
 * `codexr` (#1102, epic #1100): the Code-XR analysis from a terminal or from
 * an AI agent's MCP connection, with no VS Code extension and no IDE.
 * stdout carries the answer (or the MCP protocol); everything else goes to
 * stderr.
 */

export const KIT_VERSION = '0.1.0';

const log = (line: string): void => {
    process.stderr.write(`${line}\n`);
};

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

async function analyze(line: CommandLine): Promise<number> {
    const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY;
    const { host, paths } = createHost(line, interactive);
    const runtime = new KitRuntime({ root: line.root, host, paths, lan: line.lan, verbose: line.verbose });
    if (!runtime.pythonReady()) {
        const agreed = line.yes || (interactive && await host.notifier.confirm(
            'Code-XR needs its Python environment. Creating it needs Python 3.9+ and downloads the analysis packages from PyPI (about 50 MB, once).',
            { actions: ['Create it'] },
        ) === 'Create it');
        if (!agreed) {
            log('Not created. Run `codexr setup` (or pass --yes) to create the Python environment.');
            await runtime.dispose();
            return 2;
        }
    }
    const started = Date.now();
    const scene = await runtime.analyze({ path: line.target, depth: line.depth, setupPython: true, open: line.open });
    log(`Analysed ${scene.target}: ${scene.files ?? '?'} files in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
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
    const report = { project: line.root, storage: paths.workspaceStorageDir, pythonReady: python, scene };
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

async function mcp(line: CommandLine): Promise<number> {
    const { host, paths } = createHost(line, false);
    const runtime = line.readOnly ? null : new KitRuntime({ root: line.root, host, paths, verbose: line.verbose });
    const server = createKitMcpServer({ root: line.root, stateFile: paths.stateFile, runtime });
    await server.connect(createStdioTransport());
    await new Promise<void>((resolve) => {
        process.stdin.once('end', resolve);
        process.stdin.once('close', resolve);
        process.once('SIGTERM', resolve);
        process.once('SIGINT', resolve);
    });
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
