import fs from 'node:fs';
import path from 'node:path';
import type { HostAiAnswer, HostAiRequest } from '@codexr/core/host/codeXRHost';
import { claudeOnPath, type ClaudeCodeLaunch } from '@codexr/core/agent-cli/claudeCli';
import { interpretWithClaudeCode } from '@codexr/core/voice/claudeCodeInterpreter';

/**
 * #682: the IDE adapter of `CodeXRHost.interpretWithAi` (the extension's is
 * app/host/vscodeAiInterpreter.ts). The request, the Claude Code call and
 * the check of the answer are the shared core's; this only finds Claude Code.
 *
 * Project rule: the IDE's agent features rely on Claude Code. It is looked
 * for as the `claude` command on PATH, else as the Claude Code binary that
 * came with the IDE's own install of the Claude Code agent for its chat
 * (`<userData>/agent-packages`, agentInstaller.ts): the Agent SDK ships it
 * as `@anthropic-ai/claude-agent-sdk-<platform>-<arch>[-musl]/claude`.
 * Either way it is the person's own Claude Code and sign-in; nothing here
 * downloads or installs anything.
 */

const NOT_FOUND = 'Claude Code was not found: install it (the claude command) or add the Claude Code agent in the Agents view';

export interface IdeClaudeLookup {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    /** `<userData>/agent-packages`, or undefined when the IDE has none (the smoke run). */
    readonly packagesDir: string | undefined;
    readonly isFile?: (file: string) => boolean;
    readonly listDir?: (dir: string) => readonly string[];
}

function isFileOnDisk(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

function listDirOnDisk(dir: string): readonly string[] {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
}

/** The Agent SDK's Claude Code binary inside the IDE's agent packages, hoisted or nested under the ACP adapter. */
export function bundledClaudeBinary(lookup: IdeClaudeLookup): string | null {
    if (!lookup.packagesDir) {
        return null;
    }
    const isFile = lookup.isFile ?? isFileOnDisk;
    const listDir = lookup.listDir ?? listDirOnDisk;
    const prefix = `claude-agent-sdk-${lookup.platform}-${lookup.arch}`;
    const binary = lookup.platform === 'win32' ? 'claude.exe' : 'claude';
    const scopes = [
        path.join(lookup.packagesDir, 'node_modules', '@anthropic-ai'),
        path.join(lookup.packagesDir, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'node_modules', '@anthropic-ai'),
    ];
    for (const scope of scopes) {
        const candidates = listDir(scope).filter((name) => name === prefix || name === `${prefix}-musl`);
        for (const name of candidates) {
            const file = path.join(scope, name, binary);
            if (isFile(file)) {
                return file;
            }
        }
    }
    return null;
}

/** How to start Claude Code in the IDE, or null. */
export function findIdeClaude(lookup: IdeClaudeLookup): ClaudeCodeLaunch | null {
    const onPath = claudeOnPath({ ...lookup.env } as NodeJS.ProcessEnv, lookup.platform);
    if (onPath) {
        return onPath;
    }
    const bundled = bundledClaudeBinary(lookup);
    return bundled ? { command: bundled } : null;
}

/** `CodeXRHost.interpretWithAi` for the IDE. */
export async function interpretInIde(
    request: HostAiRequest,
    lookup: IdeClaudeLookup,
    run: typeof interpretWithClaudeCode = interpretWithClaudeCode,
): Promise<HostAiAnswer> {
    const launch = findIdeClaude(lookup);
    if (!launch) {
        return { ok: false, reason: 'unavailable', detail: NOT_FOUND };
    }
    return run(launch, request);
}
