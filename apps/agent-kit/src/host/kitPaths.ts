import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HostMode } from '@codexr/core/host/codeXRHost';

/**
 * Where the kit finds what the core needs and where it keeps its files
 * (#1102). The core reads `templates/`, `resources/` and the Python backend
 * (`dist/code_analysis/python`) under an install root, like the extension's
 * folder:
 *
 * - a staged plugin (`dist/claude-plugin`, scripts/stagePlugin.cjs) carries
 *   them in `runtime/` beside `lib/codexr.js`;
 * - run from the repository (`apps/agent-kit/dist/codexr.js`), the root is
 *   `apps/vscode-extension` in development mode, which reads the backend from
 *   `backend/src`;
 * - `CODEXR_INSTALL_ROOT` overrides both (production mode).
 */

export interface InstallRoot {
    readonly installRoot: string;
    readonly mode: HostMode;
}

const hasTemplates = (dir: string, exists: (file: string) => boolean): boolean => exists(path.join(dir, 'templates'));

export function resolveInstallRoot(
    bundleDir: string,
    env: NodeJS.ProcessEnv = process.env,
    exists: (file: string) => boolean = fs.existsSync,
): InstallRoot {
    const override = env['CODEXR_INSTALL_ROOT'];
    if (override) {
        return { installRoot: path.resolve(override), mode: 'production' };
    }
    for (const candidate of [path.join(bundleDir, '..', 'runtime'), path.join(bundleDir, 'runtime')]) {
        if (hasTemplates(candidate, exists)) {
            return { installRoot: path.resolve(candidate), mode: 'production' };
        }
    }
    const repository = path.resolve(bundleDir, '..', '..', 'vscode-extension');
    if (hasTemplates(repository, exists)) {
        return { installRoot: repository, mode: 'development' };
    }
    throw new Error(`Code-XR runtime files not found next to ${bundleDir}. Build the kit (npm run build --workspace=code-xr-agent-kit) or set CODEXR_INSTALL_ROOT.`);
}

/** Per-user storage: `CODEXR_HOME`, else `~/.codexr`. */
export function storageDirOf(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
    return path.resolve(env['CODEXR_HOME'] || path.join(home, '.codexr'));
}

/** A readable, stable folder name for one project: `<name>-<hash of its absolute path>`. */
export function projectKey(root: string): string {
    const absolute = path.resolve(root);
    const name = path.basename(absolute).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'project';
    const hash = createHash('sha256').update(process.platform === 'win32' ? absolute.toLowerCase() : absolute).digest('hex').slice(0, 12);
    return `${name}-${hash}`;
}

export interface ProjectPaths {
    /** Per-project storage: the analyses and the files below. */
    readonly workspaceStorageDir: string;
    /** The live state the MCP read tools follow (analysis folder, refresh state). */
    readonly stateFile: string;
    /** The running scene (URL, server, pid), for `codexr status` / `codexr open` from another process. */
    readonly sceneFile: string;
    /** How the files were at each prompt of a chat (turnSnapshots.ts). */
    readonly turnsDir: string;
}

export function projectPaths(storageDir: string, root: string): ProjectPaths {
    const workspaceStorageDir = path.join(storageDir, 'projects', projectKey(root));
    return {
        workspaceStorageDir,
        stateFile: path.join(workspaceStorageDir, 'agent-context', 'state.json'),
        sceneFile: path.join(workspaceStorageDir, 'agent-context', 'scene.json'),
        turnsDir: path.join(workspaceStorageDir, 'turns'),
    };
}
