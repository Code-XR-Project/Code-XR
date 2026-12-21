// #519: less work while the IDE starts: instruction files found by name, the
// start-up's repeated reads shared while in flight, and Monaco's TypeScript
// worker left alone when a language server serves the file.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findInstructionFiles, instructionEntries, otherRuleFiles, type InstructionDirEntry } from '../src/renderer/agentFirst/instructionsModel.ts';
import { channelFamily, shareInFlightReads, type SharedReadRules } from '../src/bridge/sharedReads.ts';
import { SHARED_READS } from '../src/bridge/codexrApi.ts';
import { IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';

const IDE_ROOT = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(IDE_ROOT, file), 'utf8').replace(/\r\n/g, '\n');

function folders(tree: Record<string, readonly InstructionDirEntry[]>): { list: (path: string) => Promise<readonly InstructionDirEntry[]>; asked: string[] } {
    const asked: string[] = [];
    return {
        asked,
        list: async (dir) => {
            asked.push(dir);
            const entries = tree[dir];
            if (!entries) {
                throw new Error(`ENOENT ${dir}`);
            }
            return entries;
        },
    };
}
const file = (name: string): InstructionDirEntry => ({ name, kind: 'file' });
const dir = (name: string): InstructionDirEntry => ({ name, kind: 'directory' });

describe('Instruction files found by name (#519)', () => {
    it('reads the root only when the project has none of the rule folders', async () => {
        const fake = folders({ '': [file('package.json'), dir('src'), file('AGENTS.md')] });
        const files = await findInstructionFiles(fake.list);
        assert.deepEqual(fake.asked, ['']);
        assert.deepEqual(instructionEntries(files).filter((entry) => entry.exists).map((entry) => entry.path), ['AGENTS.md']);
    });

    it('finds Copilot, Cursor and other rule files in their own folders', async () => {
        const fake = folders({
            '': [file('CLAUDE.md'), file('.cursorrules'), dir('.github'), dir('.cursor'), dir('node_modules')],
            '.github': [file('copilot-instructions.md'), dir('instructions'), dir('workflows')],
            '.github/instructions': [file('tests.md')],
            '.cursor': [dir('rules')],
            '.cursor/rules': [file('style.mdc')],
        });
        const files = await findInstructionFiles(fake.list);
        assert.deepEqual(fake.asked, ['', '.github', '.github/instructions', '.cursor', '.cursor/rules']);
        assert.deepEqual(instructionEntries(files).filter((entry) => entry.exists).map((entry) => entry.path), ['CLAUDE.md', '.github/copilot-instructions.md']);
        assert.deepEqual(otherRuleFiles(files), ['.cursor/rules/style.mdc', '.cursorrules', '.github/instructions/tests.md']);
    });

    it('treats a folder it cannot read as empty, and never walks the folder', async () => {
        const fake = folders({ '': [dir('.github')] });
        assert.deepEqual(await findInstructionFiles(fake.list), []);
        assert.doesNotMatch(read('src/renderer/agentFirst/instructionsView.ts'), /listFiles/);
        assert.match(read('src/renderer/main.ts'), /instructions: \{\n\s*listDirectory: \(path\) => api\.workspace\.listDirectory\(path\),/);
    });
});

function fakeIpc(): { invoke(channel: string, ...args: unknown[]): Promise<any>; on<T>(channel: string, listener: (payload: T) => void): () => void; calls: string[]; answer(channel: string, value: unknown): void; emit(event: string): void } {
    const waiting = new Map<string, Array<(value: unknown) => void>>();
    const listeners = new Map<string, Array<(payload: unknown) => void>>();
    const calls: string[] = [];
    return {
        calls,
        invoke(channel: string) {
            calls.push(channel);
            return new Promise((resolve) => waiting.set(channel, [...(waiting.get(channel) ?? []), resolve]));
        },
        on<T>(channel: string, listener: (payload: T) => void) {
            listeners.set(channel, [...(listeners.get(channel) ?? []), listener as (payload: unknown) => void]);
            return () => undefined;
        },
        answer(channel: string, value: unknown) {
            for (const resolve of waiting.get(channel) ?? []) {
                resolve(value);
            }
            waiting.delete(channel);
        },
        emit(event: string) {
            for (const listener of listeners.get(event) ?? []) {
                listener(null);
            }
        },
    };
}

const RULES: SharedReadRules = {
    reads: { 'x:settings:get': { calls: ['x:workspace:write-file'], events: ['x:settings:changed'] }, 'x:ext:list': {} },
    dropAllOn: ['x:workspace:changed'],
};

describe('Start-up reads shared while in flight (#519)', () => {
    it('makes one call for reads made while one is pending, and a new one once it settled', async () => {
        const ipc = fakeIpc();
        const shared = shareInFlightReads(ipc, RULES);
        const first = shared.invoke('x:settings:get');
        const second = shared.invoke('x:settings:get');
        assert.deepEqual(ipc.calls, ['x:settings:get']);
        const answer = { values: [1] };
        ipc.answer('x:settings:get', answer);
        assert.equal(await first, answer);
        const copy = await second;
        assert.deepEqual(copy, answer);
        assert.notEqual(copy, answer, 'a clone: changing one answer changes no other');
    });

    it('asks again after a write of the family, a named call or an event', async () => {
        for (const stale of [
            (shared: ReturnType<typeof shareInFlightReads>) => void shared.invoke('x:settings:update', 'user', 'a', 1),
            (shared: ReturnType<typeof shareInFlightReads>) => void shared.invoke('x:workspace:write-file', 'a', 'b'),
            (_shared: unknown, ipc: ReturnType<typeof fakeIpc>) => ipc.emit('x:settings:changed'),
            (_shared: unknown, ipc: ReturnType<typeof fakeIpc>) => ipc.emit('x:workspace:changed'),
        ]) {
            const ipc = fakeIpc();
            const shared = shareInFlightReads(ipc, RULES);
            shared.on('x:settings:changed', () => undefined);
            shared.on('x:workspace:changed', () => undefined);
            void shared.invoke('x:settings:get');
            stale(shared, ipc);
            void shared.invoke('x:settings:get');
            assert.equal(ipc.calls.filter((channel) => channel === 'x:settings:get').length, 2, String(stale));
        }
    });

    it('leaves unrelated calls and other reads alone, and never shares a read with arguments', () => {
        const ipc = fakeIpc();
        const shared = shareInFlightReads(ipc, RULES);
        void shared.invoke('x:settings:get');
        void shared.invoke('x:git:status');
        void shared.invoke('x:ext:list');
        void shared.invoke('x:settings:get');
        void shared.invoke('x:ext:list', 'filter');
        assert.deepEqual(ipc.calls, ['x:settings:get', 'x:git:status', 'x:ext:list', 'x:ext:list']);
        assert.equal(channelFamily('codexr:agent-sessions:list-projects'), 'codexr:agent-sessions:');
    });

    it('shares the start-up duplicates through window.codexr', () => {
        assert.deepEqual(Object.keys(SHARED_READS.reads).sort(), ['codexr:agent-sessions:list-projects', 'codexr:agents:list-providers', 'codexr:debug:configurations', 'codexr:extensions:list', 'codexr:settings:get']);
        assert.ok(SHARED_READS.reads[IPC_CHANNELS.settingsGet]?.events?.includes(IPC_EVENTS.settingsChanged));
        assert.ok(SHARED_READS.dropAllOn.includes(IPC_EVENTS.workspaceChanged));
        assert.match(read('src/bridge/codexrApi.ts'), /const ipc = shareInFlightReads\(shell, SHARED_READS\);/);
    });
});

describe('Monaco\'s TypeScript worker (#519)', () => {
    it('is not started by inlay hints, nor by the outline when a language server answered', () => {
        const client = read('src/renderer/lsp/languageClient.ts');
        assert.match(client, /setModeConfiguration\(\{[^}]*inlayHints: false,/s);
        assert.match(client, /return Array\.isArray\(result\) \? toSymbols\(result, uri\) as monaco\.languages\.DocumentSymbol\[\] : null;/);
        assert.match(read('src/renderer/editor/outlineController.ts'), /const symbols = answer \?\? await typeScriptSymbols\(model\)/);
    });
});
