/**
 * Where Claude Code and Codex keep their sessions on this computer:
 *
 * - `<Claude Code's config folder>/projects/<encoded cwd>/<session id>.jsonl`;
 * - `<Codex's home>/sessions/YYYY/MM/DD/rollout-*.jsonl`.
 *
 * The one place that knows: Agent Flow, the chat sync, `/code-xr turn` and the
 * open chats of a folder all ask here. Folder names only, no file is read.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSameOrInside } from '../common/containment';
import { encodeClaudeProjectDir } from './claudeCodeTranscript';

export interface StoreLocationOptions {
    /** Defaults to os.homedir(); tests point it at a fixture. */
    readonly home?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Claude Code's config folder: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export function claudeConfigDir(options: StoreLocationOptions = {}): string {
    return (options.env ?? process.env)['CLAUDE_CONFIG_DIR'] || path.join(options.home ?? os.homedir(), '.claude');
}

/** Codex's home: `$CODEX_HOME`, else `~/.codex`. */
export function codexHomeDir(options: StoreLocationOptions = {}): string {
    return (options.env ?? process.env)['CODEX_HOME'] || path.join(options.home ?? os.homedir(), '.codex');
}

/** Claude Code cuts the encoded name of a very long folder here, and adds a `-` and a hash of its own. */
const ENCODED_MAX = 200;

/** A folder as it is named and, when that goes through a link, as the disk names it: agents write the second one in their chats. */
export function namesOfRoot(root: string): string[] {
    const named = path.resolve(root);
    try {
        return [...new Set([named, fs.realpathSync(named)])];
    } catch {
        return [named];
    }
}

/** A chat that ran in `cwd` is of `root`: the same folder or one inside it, by either of its names. */
export function isChatOfRoot(root: string, cwd: string): boolean {
    return isSameOrInside(root, cwd) || namesOfRoot(root).some((name) => isSameOrInside(name, cwd));
}

/**
 * The project folders of `root` and of the folders inside it. The encoded name
 * is lossy (`a-b` and `a/b` collide): who reads a chat confirms its cwd.
 * Letter case does not count: on Windows an editor's terminal starts in `c:\`
 * and another one in `C:\`, and whichever came first named the folder.
 */
export function claudeProjectFolders(configDir: string, root: string): string[] {
    const projects = path.join(configDir, 'projects');
    const names = namesOfRoot(root).map((name) => encodeClaudeProjectDir(name).toLowerCase());
    try {
        return fs.readdirSync(projects)
            .filter((name) => names.some((encoded) => name.toLowerCase() === encoded || name.toLowerCase().startsWith(`${encoded.slice(0, ENCODED_MAX)}-`)))
            .map((name) => path.join(projects, name));
    } catch {
        return [];
    }
}

/** A chat's transcript, or null while Claude Code has not written it. */
export function claudeCodeTranscriptFile(sessionId: string, configDir: string = claudeConfigDir()): string | null {
    const projects = path.join(configDir, 'projects');
    try {
        return fs.readdirSync(projects)
            .map((folder) => path.join(projects, folder, `${sessionId}.jsonl`))
            .find((file) => fs.existsSync(file)) ?? null;
    } catch {
        return null;
    }
}

/** Numeric sub-folders of `dir` (YYYY, MM or DD), highest first; none when unreadable. */
function sortedNumericDirs(dir: string): string[] {
    try {
        return fs.readdirSync(dir).filter((name) => /^\d+$/.test(name)).sort().reverse().map((name) => path.join(dir, name));
    } catch {
        return [];
    }
}

/** The newest day folders of a Codex home, newest first: whole months until there are `atLeast` days. */
export function newestCodexDays(codexHome: string, atLeast: number): string[] {
    const days: string[] = [];
    for (const year of sortedNumericDirs(path.join(codexHome, 'sessions'))) {
        for (const month of sortedNumericDirs(year)) {
            days.push(...sortedNumericDirs(month));
            if (days.length >= atLeast) {
                return days;
            }
        }
    }
    return days;
}
