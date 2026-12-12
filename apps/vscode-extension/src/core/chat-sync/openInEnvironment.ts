import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { codexAppPaths, isClaudeCodeExtensionFolder, VSCODE_EXTENSION_FOLDERS, type LinkAppId } from './openTargets';

/**
 * #984: which apps an "Open in" link can reach on this computer, so the menu
 * lists only the ones that work. The rules (folder names, app paths) are the
 * same module's neighbours'; this one looks at the disk and the OS,
 * for both hosts (the IDE and the VS Code extension).
 *
 * - Claude Code for VS Code: a `anthropic.claude-code-*` folder under the
 *   extensions folder of VS Code or a fork (`~/.vscode/extensions`, the same
 *   on every OS).
 * - The Codex app: `Codex.app` on macOS; on Windows and Linux, whether a
 *   program handles `codex:` links (the registry, `xdg-mime`), since that is
 *   exactly what the link needs.
 */
export interface OpenInProbe {
    readonly home: string;
    readonly platform: NodeJS.Platform;
    /** Lists a folder's entries; [] when it cannot be read. */
    readonly list?: (dir: string) => Promise<string[]>;
    readonly exists?: (file: string) => Promise<boolean>;
    /** Runs a program and resolves with its stdout, or null when it fails. */
    readonly run?: (command: string, args: readonly string[]) => Promise<string | null>;
}

const listDir = (dir: string): Promise<string[]> => fs.promises.readdir(dir).catch(() => []);
const pathExists = (file: string): Promise<boolean> => fs.promises.stat(file).then(() => true, () => false);
const runQuiet = (command: string, args: readonly string[]): Promise<string | null> => new Promise((resolve) => {
    execFile(command, [...args], { timeout: 3000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout)));
});

export async function detectLinkApps(probe: OpenInProbe): Promise<Record<LinkAppId, boolean>> {
    const list = probe.list ?? listDir;
    const exists = probe.exists ?? pathExists;
    const run = probe.run ?? runQuiet;
    const claudeVscode = (await Promise.all(VSCODE_EXTENSION_FOLDERS.map((folder) => list(path.join(probe.home, folder, 'extensions')))))
        .some((names) => names.some(isClaudeCodeExtensionFolder));
    let codexApp = false;
    if (probe.platform === 'darwin') {
        codexApp = (await Promise.all(codexAppPaths(probe.home).map(exists))).some(Boolean);
    } else if (probe.platform === 'win32') {
        codexApp = (await run('reg', ['query', 'HKCU\\Software\\Classes\\codex', '/v', 'URL Protocol'])) !== null
            || (await run('reg', ['query', 'HKCR\\codex', '/v', 'URL Protocol'])) !== null;
    } else {
        codexApp = !!(await run('xdg-mime', ['query', 'default', 'x-scheme-handler/codex']))?.trim();
    }
    return { 'claude-vscode': claudeVscode, 'codex-app': codexApp };
}

/** The probe's answer, kept for `ttlMs` so opening the agents list does not touch the disk each time. */
export function cachedLinkApps(probe: OpenInProbe, ttlMs = 30_000): () => Promise<Record<LinkAppId, boolean>> {
    let cached: { at: number; value: Promise<Record<LinkAppId, boolean>> } | null = null;
    return () => {
        const now = Date.now();
        if (!cached || now - cached.at > ttlMs) {
            cached = { at: now, value: detectLinkApps(probe).catch(() => ({ 'claude-vscode': false, 'codex-app': false })) };
        }
        return cached.value;
    };
}
