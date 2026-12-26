import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutomationService, outcomeOf, projectStorageFile, type AutomationWindow } from '../src/main/automations/automationService.ts';
import { readHead } from '../src/main/automations/headWatcher.ts';
import { runGit } from '../src/main/git/gitRunner.ts';
import type { AgentSessionState } from '../src/shared/agentSession.ts';
import type { AutomationsSnapshot } from '../src/shared/automations.ts';
import { AUTOMATION_IPC_CHANNELS } from '../src/shared/automations.ts';
import { ALLOWED_IPC_CHANNELS } from '../src/shared/api.ts';
import { DEFAULT_KEYBINDING_IDS } from '../src/shared/defaultKeybindings.ts';
import { defaultPrompt, formValuesOf, inputOf, isDefaultPrompt, triggerText } from '../src/renderer/automations/automationsModel.ts';

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-automations-')));
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
}

function repo(name: string): string {
    const root = path.join(base, name);
    fs.mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'calc.py'), 'def total(a):\n    if a:\n        return 1\n    return 0\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'Start');
    return root;
}

/** A stand-in for the backend: each `if` adds one to the complexity of the single function `total`. */
const fakeMeasureFiles = async (root: string, files: readonly string[]): Promise<unknown> => files.map((file) => {
    const text = fs.readFileSync(file, 'utf8');
    const ifs = text.match(/\bif\b/g)?.length ?? 0;
    return { relativePath: path.relative(root, file).replace(/\\/g, '/'), functions: [{ functionName: 'total', lineStart: 1, lineEnd: 10, lineCount: 4, complexity: 1 + ifs, parameters: 1 }] };
});

function chatState(id: string, stopReason: 'end_turn' | 'error' | 'cancelled'): AgentSessionState {
    return { id, items: [{ kind: 'turn-end', id: 't', stopReason, at: '' }] } as unknown as AgentSessionState;
}

function fakeWindow(root: string, trusted = true) {
    const prompts: { sessionId: string; text: string }[] = [];
    const created: string[] = [];
    const snapshots: AutomationsSnapshot[] = [];
    const window: AutomationWindow & { trust: boolean } = {
        id: 1,
        trust: trusted,
        root: () => root,
        trusted: () => window.trust,
        isDestroyed: () => false,
        send: (snapshot) => snapshots.push(snapshot),
        chats: {
            create: async (agentRef) => {
                created.push(agentRef);
                return { id: `chat-${created.length}` } as AgentSessionState;
            },
            rename: async () => undefined,
            prompt: async (sessionId, text) => {
                prompts.push({ sessionId, text });
            },
            get: async (sessionId) => chatState(sessionId, 'end_turn'),
        },
    };
    return { window, prompts, created, snapshots };
}

function service(storageDir: string): AutomationService {
    return new AutomationService({
        storageDir,
        git: runGit,
        measure: { measureFiles: fakeMeasureFiles, dependencyGraph: async () => ({ nodes: [], edges: [] }) },
        runsAllowed: true,
        headIntervalMs: 60_000,
    });
}

async function until(check: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) {
            throw new Error('Timed out.');
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

describe('automations in the IDE (#950)', () => {
    it('declares its IPC channels and a default key for the view', () => {
        for (const channel of Object.values(AUTOMATION_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.ok(DEFAULT_KEYBINDING_IDS.includes('chat.openAutomations'));
    });

    it('reads HEAD from the git directory, loose or packed', async () => {
        const root = repo('head');
        const sha = git(root, 'rev-parse', 'HEAD');
        assert.equal(await readHead(path.join(root, '.git'), path.join(root, '.git')), sha);
        git(root, 'pack-refs', '--all');
        assert.equal(await readHead(path.join(root, '.git'), path.join(root, '.git')), sha);
    });

    it('a commit that crosses a complexity threshold opens a chat with the filled prompt; the log survives a restart', async () => {
        const root = repo('metric');
        const storage = path.join(base, 'storage-metric');
        const automations = service(storage);
        const { window, prompts, created } = fakeWindow(root);
        automations.windowFolderChanged(window);
        const saved = automations.save(window, null, {
            name: 'Complexity watch',
            trigger: { kind: 'metric', metric: 'complexity', threshold: 3 },
            agentRef: 'acp:claude-code',
            target: { kind: 'new-chat' },
            prompt: 'Commit {commit} crossed {metric}:\n{functions}',
        });
        assert.equal(saved.items.length, 1);
        await until(() => automations.snapshot(window).git);
        // Wait for the watcher's baseline HEAD.
        await new Promise((resolve) => setTimeout(resolve, 200));
        fs.writeFileSync(path.join(root, 'calc.py'), 'def total(a):\n    if a:\n        if a > 1:\n            if a > 2:\n                return 3\n    return 0\n');
        git(root, 'commit', '-q', '-am', 'Grow total');
        await automations.pollHead(root);
        await until(() => prompts.length === 1);
        await automations.engineOf(root)?.settled();
        assert.deepEqual(created, ['acp:claude-code']);
        assert.match(prompts[0]?.text ?? '', /^Commit [0-9a-f]{7} Grow total crossed Function cyclomatic complexity above 3:\n- `total\(\)` in `calc\.py` \(line 1\): cyclomatic complexity 2 -> 4 \(\+2\)$/);
        const run = automations.snapshot(window).items[0]?.runs[0];
        assert.equal(run?.outcome, 'done');
        assert.equal(run?.chatId, 'chat-1');
        assert.match(run?.reason ?? '', /^Commit [0-9a-f]{7} Grow total: Function cyclomatic complexity above 3$/);
        // A commit that stays under the threshold does not fire.
        fs.writeFileSync(path.join(root, 'notes.txt'), 'hello\n');
        git(root, 'add', '.');
        git(root, 'commit', '-q', '-m', 'Notes');
        await automations.pollHead(root);
        await automations.engineOf(root)?.settled();
        assert.equal(prompts.length, 1);
        automations.dispose();
        // Stored outside the repository, in the IDE's own folder, and read back.
        assert.ok(fs.existsSync(projectStorageFile(storage, root)));
        assert.ok(!fs.existsSync(path.join(root, '.codexr')));
        // The store writes in the background, one queued rewrite per change: wait
        // for the file to hold the run's chat rather than for a fixed time, which a
        // slow runner can outlast (tauri ubuntu-latest on PR #1023).
        await until(() => fs.readFileSync(projectStorageFile(storage, root), 'utf8').includes('"chatId": "chat-1"'));
        const again = service(storage);
        const second = fakeWindow(root).window;
        again.windowFolderChanged(second);
        const restored = again.snapshot(second).items[0];
        assert.equal(restored?.automation.name, 'Complexity watch');
        assert.equal(restored?.runs[0]?.chatId, 'chat-1');
        again.dispose();
    });

    it('a commit made by the run of an automation does not start it again', async () => {
        const root = repo('own-commit');
        const automations = service(path.join(base, 'storage-own-commit'));
        const { window, prompts } = fakeWindow(root);
        const send = window.chats.prompt;
        window.chats.prompt = async (sessionId, text) => {
            await send(sessionId, text);
            git(root, 'commit', '-q', '--allow-empty', '-m', 'By the agent');
        };
        automations.windowFolderChanged(window);
        automations.save(window, null, { name: 'Tidy', trigger: { kind: 'commit' }, agentRef: 'acp:x', target: { kind: 'new-chat' }, prompt: 'Tidy and commit {commit}' });
        await until(() => automations.snapshot(window).git);
        await new Promise((resolve) => setTimeout(resolve, 200));
        git(root, 'commit', '-q', '--allow-empty', '-m', 'Mine');
        await automations.pollHead(root);
        await until(() => prompts.length > 0);
        await automations.engineOf(root)?.settled();
        await automations.pollHead(root);
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(prompts.length, 1);
        assert.deepEqual(automations.snapshot(window).items[0]?.runs.map((run) => run.outcome), ['skipped', 'done']);
        automations.dispose();
    });

    it('an untrusted folder runs nothing and says why', async () => {
        const root = repo('untrusted');
        const automations = service(path.join(base, 'storage-untrusted'));
        const { window, created } = fakeWindow(root, false);
        automations.windowFolderChanged(window);
        const snapshot = automations.save(window, null, { name: 'Daily', trigger: { kind: 'daily', time: '08:00' }, agentRef: 'acp:x', target: { kind: 'new-chat' }, prompt: 'Hi' });
        const id = snapshot.items[0]?.automation.id ?? '';
        const after = automations.runNow(window, id);
        assert.equal(created.length, 0);
        assert.equal(after.trusted, false);
        assert.equal(after.items[0]?.runs[0]?.outcome, 'skipped');
        assert.match(after.items[0]?.runs[0]?.detail ?? '', /not trusted/);
        automations.dispose();
    });

    it('starts no watcher for a project whose window closed while git was asked about it', async () => {
        const root = repo('closed');
        const storage = path.join(base, 'storage-closed');
        const { window } = fakeWindow(root);
        const first = service(storage);
        first.windowFolderChanged(window);
        first.save(window, null, { name: 'On commit', trigger: { kind: 'commit' }, agentRef: 'acp:x', target: { kind: 'new-chat' }, prompt: 'Hi' });
        await until(() => fs.existsSync(projectStorageFile(storage, root)) && fs.readFileSync(projectStorageFile(storage, root), 'utf8').includes('On commit'));
        first.dispose();
        const asked: string[] = [];
        const automations = new AutomationService({
            storageDir: storage,
            git: (cwd, args, options) => {
                asked.push(args.join(' '));
                return runGit(cwd, args, options);
            },
            measure: { measureFiles: fakeMeasureFiles, dependencyGraph: async () => ({ nodes: [], edges: [] }) },
            runsAllowed: true,
            headIntervalMs: 20,
        });
        automations.windowFolderChanged(window);
        automations.windowClosed(window);
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.deepEqual(asked, ['rev-parse --is-inside-work-tree']);
        automations.dispose();
    });

    it('appends to a chosen chat and refuses bad input', async () => {
        const root = repo('append');
        const automations = service(path.join(base, 'storage-append'));
        const { window, prompts, created } = fakeWindow(root);
        automations.windowFolderChanged(window);
        assert.throws(() => automations.save(window, null, { name: '', trigger: { kind: 'commit' }, agentRef: 'acp:x', prompt: 'p' }), /name/);
        assert.throws(() => automations.save(window, 'missing', { name: 'n', trigger: { kind: 'commit' }, agentRef: 'acp:x', prompt: 'p' }), /no longer exists/);
        const snapshot = automations.save(window, null, { name: 'Append', trigger: { kind: 'interval', every: 2, unit: 'hours' }, agentRef: 'acp:x', target: { kind: 'chat', sessionId: 'existing' }, prompt: 'Check {files}' });
        const id = snapshot.items[0]?.automation.id ?? '';
        automations.runNow(window, id);
        await automations.engineOf(root)?.settled();
        assert.deepEqual(created, []);
        assert.deepEqual(prompts, [{ sessionId: 'existing', text: 'Check (none)' }]);
        assert.equal(automations.setPaused(window, id, true).items[0]?.nextRunAt, null);
        assert.equal(automations.remove(window, id).items.length, 0);
        automations.dispose();
    });

    it('maps a chat turn to a run outcome', () => {
        assert.equal(outcomeOf(chatState('a', 'end_turn')).outcome, 'done');
        assert.equal(outcomeOf(chatState('a', 'cancelled')).outcome, 'cancelled');
        assert.equal(outcomeOf(chatState('a', 'error')).outcome, 'failed');
        assert.equal(outcomeOf({ id: 'a', items: [] } as unknown as AgentSessionState).outcome, 'failed');
    });

    it('the view model builds the input main validates', () => {
        const values = { ...formValuesOf(null, 'acp:claude-code'), name: ' Watch ', kind: 'metric' as const, metric: 'file-lines' as const, threshold: '400' };
        assert.deepEqual(inputOf(values), { name: 'Watch', trigger: { kind: 'metric', metric: 'file-lines', threshold: 400 }, agentRef: 'acp:claude-code', target: { kind: 'new-chat' }, prompt: defaultPrompt('commit'), paused: false });
        assert.equal(isDefaultPrompt(defaultPrompt('metric')), true);
        assert.equal(isDefaultPrompt('Mine'), false);
        assert.equal(triggerText({ kind: 'interval', every: 30, unit: 'minutes' }), 'Every 30 minutes');
        assert.equal(triggerText({ kind: 'metric', metric: 'dependency-cycle', threshold: 0 }), 'After a commit: a new dependency cycle');
    });
});
