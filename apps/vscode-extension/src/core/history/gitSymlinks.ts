import * as childProcess from 'child_process';
import { gitOfflineEnvironment } from './gitOfflineEnvironment';

/** The blob a symbolic link of a revision ends at. */
export interface GitLinkTarget {
    blobSha: string;
    size: number;
}

/** The tree mode of a symbolic link; its blob is the text of the link. */
export const GIT_SYMLINK_MODE = '120000';

const LINK_TIMEOUT_MS = 60_000;

function runWithInput(repositoryRoot: string, args: string[], input: string): Promise<string> {
    return new Promise((resolve) => {
        const child = childProcess.execFile(
            'git',
            ['-C', repositoryRoot, ...args],
            { windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: gitOfflineEnvironment(), timeout: LINK_TIMEOUT_MS },
            // Links that cannot be read are reported as skipped, like a dangling one.
            (_error, stdout) => resolve(stdout),
        );
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(input);
    });
}

/**
 * Whether the checkout has real symbolic links. With `core.symlinks=false`
 * (Git for Windows' default) a link is a small text file on disk, and its
 * blob is that same text: revision and working copy agree as they are.
 */
export async function checksOutSymlinks(repositoryRoot: string): Promise<boolean> {
    return (await runWithInput(repositoryRoot, ['config', '--type=bool', '--get', 'core.symlinks'], '')).trim() !== 'false';
}

/**
 * The files the symbolic links of one revision point at, by the link's path
 * from the repository root. A link that leaves the repository, points at
 * nothing or at a folder has no entry: what it showed then is not in Git.
 */
export async function resolveGitSymlinks(
    repositoryRoot: string,
    commitSha: string,
    linkPaths: readonly string[],
): Promise<Map<string, GitLinkTarget>> {
    const targets = new Map<string, GitLinkTarget>();
    // The protocol is one path per line.
    const asked = linkPaths.filter((linkPath) => !linkPath.includes('\n'));
    if (asked.length === 0) {
        return targets;
    }
    const answer = await runWithInput(
        repositoryRoot,
        ['cat-file', '--batch-check', '--follow-symlinks'],
        `${asked.map((linkPath) => `${commitSha}:${linkPath}`).join('\n')}\n`,
    );
    const lines = answer.split('\n');
    let line = 0;
    for (const linkPath of asked) {
        const header = lines[line++] ?? '';
        const found = /^([0-9a-f]{40,64}) (\w+) (\d+)$/.exec(header);
        if (found?.[2] === 'blob') {
            targets.set(linkPath, { blobSha: found[1], size: Number(found[3]) });
        } else if (/^(?:symlink|dangling|loop|notdir) \d+$/.test(header)) {
            // The place the link stopped at follows on its own line.
            line += 1;
        }
    }
    return targets;
}
