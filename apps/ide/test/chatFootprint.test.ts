// #525 (O23): the explorer's footprint of the active chat: which files it
// edited and read (from its tool calls and pending changes), the folders the
// filter keeps, and the feed that follows the chat last shown.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AgentSessionMessage, AgentSessionState, ChatChanges, SessionWorktree, ToolKind, ToolStatus, TranscriptItem } from '../src/shared/agentSession.ts';
import {
    chatFootprint, footprintKeeps, footprintMark, footprintMayChange, foldersAbove, foldersToReveal, workspaceRelative,
} from '../src/renderer/chatFootprint.ts';
import { createChatFootprintFeed } from '../src/renderer/chatFootprintFeed.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

let toolId = 0;
function tool(toolKind: ToolKind, paths: readonly string[], status: ToolStatus = 'completed', diff?: string): TranscriptItem {
    return {
        kind: 'tool', id: `t${toolId++}`, title: toolKind, toolKind, status,
        locations: paths.map((path) => ({ path })),
        content: diff ? [{ type: 'diff', path: diff, oldText: 'a', newText: 'b' }] : [],
    };
}

type FootprintState = Pick<AgentSessionState, 'id' | 'title' | 'items' | 'workspaceRoot' | 'worktree'>;
function state(items: readonly TranscriptItem[], extra: Partial<FootprintState> = {}): FootprintState {
    return { id: 'chat-1', title: 'Fix the parser', items, workspaceRoot: '/home/me/project', ...extra };
}

describe('workspaceRelative', () => {
    it('makes an absolute path relative to the first root that holds it', () => {
        assert.equal(workspaceRelative('/home/me/project/src/a.ts', ['/home/me/project']), 'src/a.ts');
        assert.equal(workspaceRelative('/home/me/other/a.ts', ['/home/me/project']), null);
        assert.equal(workspaceRelative('/home/me/project', ['/home/me/project']), null);
        assert.equal(workspaceRelative('/home/me/projectile/a.ts', ['/home/me/project']), null, 'a prefix is not a parent');
    });

    it('accepts Windows paths and compares roots without case', () => {
        assert.equal(workspaceRelative('C:\\Users\\Me\\Project\\src\\a.ts', ['c:\\users\\me\\project\\']), 'src/a.ts');
        assert.equal(workspaceRelative('d:/x/a.ts', ['C:/x']), null);
    });

    it('keeps a relative path, without a leading ./, and refuses one that climbs out', () => {
        assert.equal(workspaceRelative('./src/a.ts', []), 'src/a.ts');
        assert.equal(workspaceRelative('src\\a.ts', []), 'src/a.ts');
        assert.equal(workspaceRelative('../a.ts', []), null);
        assert.equal(workspaceRelative('.', []), null);
    });
});

describe('chatFootprint', () => {
    it('marks edited and read files; an edit wins over a read', () => {
        const footprint = chatFootprint(state([
            tool('read', ['/home/me/project/src/a.ts', '/home/me/project/README.md']),
            tool('edit', ['/home/me/project/src/a.ts']),
            tool('read', ['/home/me/project/src/a.ts']),
        ]), []);
        assert.equal(footprintMark(footprint, 'src/a.ts'), 'edited');
        assert.equal(footprintMark(footprint, 'README.md'), 'read');
        assert.equal(footprintMark(footprint, 'src'), null);
        assert.equal(footprint.chatTitle, 'Fix the parser');
        assert.equal(footprint.sessionId, 'chat-1');
    });

    it('counts deletes, moves, diffs and pending changes as edits, and skips failed calls and other kinds', () => {
        const footprint = chatFootprint(state([
            tool('delete', ['/home/me/project/old.ts']),
            tool('move', ['/home/me/project/lib/b.ts']),
            tool('other', [], 'completed', '/home/me/project/lib/c.ts'),
            tool('edit', ['/home/me/project/failed.ts'], 'failed'),
            tool('search', ['/home/me/project/found.ts']),
            tool('execute', ['/home/me/project/run.sh']),
        ]), ['docs/notes.md']);
        assert.deepEqual([...footprint.files.entries()].sort(), [
            ['docs/notes.md', 'edited'], ['lib/b.ts', 'edited'], ['lib/c.ts', 'edited'], ['old.ts', 'edited'],
        ]);
    });

    it('moves a worktree chat\'s paths onto the project', () => {
        const footprint = chatFootprint(state([tool('edit', ['/data/worktrees/chat-1/app/src/a.ts'])], {
            worktree: { branch: 'codexr/chat-1', path: '/data/worktrees/chat-1', cwd: '/data/worktrees/chat-1/app' } as SessionWorktree,
        }), []);
        assert.equal(footprintMark(footprint, 'src/a.ts'), 'edited');
    });

    it('lists the folders above every touched file, for the filter', () => {
        const footprint = chatFootprint(state([tool('read', ['/home/me/project/a/b/c.ts', '/home/me/project/a/d.ts', '/home/me/project/top.ts'])]), []);
        assert.deepEqual([...footprint.folders].sort(), ['a', 'a/b']);
        assert.equal(footprintKeeps(footprint, 'a', 'directory'), true);
        assert.equal(footprintKeeps(footprint, 'a/b/c.ts', 'file'), true);
        assert.equal(footprintKeeps(footprint, 'a/e.ts', 'file'), false);
        assert.equal(footprintKeeps(footprint, 'z', 'directory'), false);
        assert.equal(footprintKeeps(null, 'a', 'directory'), false);
        assert.deepEqual(foldersToReveal(footprint), ['a', 'a/b']);
        assert.deepEqual(foldersToReveal(null), []);
    });

    it('foldersAbove lists the parents outermost first', () => {
        assert.deepEqual(foldersAbove('a/b/c.ts'), ['a', 'a/b']);
        assert.deepEqual(foldersAbove('top.ts'), []);
    });

    it('changes after tool calls, pending changes and turn ends only', () => {
        assert.equal(footprintMayChange('tool'), true);
        assert.equal(footprintMayChange('pending-changes'), true);
        assert.equal(footprintMayChange('turn-end'), true);
        assert.equal(footprintMayChange('assistant-chunk'), false);
    });
});

describe('createChatFootprintFeed', () => {
    function fakeApi(items: readonly TranscriptItem[], changed: readonly string[] = []) {
        const listeners: ((message: AgentSessionMessage) => void)[] = [];
        let gets = 0;
        const api = {
            get: async (id: string) => {
                gets++;
                if (id === 'gone') {
                    throw new Error('That chat no longer exists.');
                }
                return { ...state(items), id } as AgentSessionState;
            },
            changes: async (): Promise<ChatChanges> => ({ files: changed.map((path) => ({ path, status: 'modified', additions: 1, deletions: 0, binary: false })), disabledReason: null }),
            onMessage: (listener: (message: AgentSessionMessage) => void) => {
                listeners.push(listener);
                return () => listeners.splice(listeners.indexOf(listener), 1);
            },
        };
        const emit = (message: AgentSessionMessage) => listeners.forEach((listener) => listener(message));
        return { api, emit, gets: () => gets, listeners };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

    it('follows the chat shown, and drops it when its tab closes', async () => {
        const fake = fakeApi([tool('edit', ['/home/me/project/a.ts'])], ['b.ts']);
        const applied: (string[] | null)[] = [];
        const feed = createChatFootprintFeed(fake.api, (footprint) => applied.push(footprint ? [...footprint.files.keys()].sort() : null));
        feed.chatShown('chat-1');
        await settle();
        assert.deepEqual(applied.at(-1), ['a.ts', 'b.ts']);
        feed.chatClosed('other');
        assert.deepEqual(applied.at(-1), ['a.ts', 'b.ts'], 'another chat closing changes nothing');
        feed.chatClosed('chat-1');
        assert.equal(applied.at(-1), null);
        feed.dispose();
        assert.equal(fake.listeners.length, 0);
    });

    it('refreshes after the followed chat\'s tool calls only', async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const fake = fakeApi([]);
        const feed = createChatFootprintFeed(fake.api, () => undefined);
        feed.chatShown('chat-1');
        t.mock.timers.tick(0);
        const before = fake.gets();
        fake.emit({ kind: 'event', sessionId: 'chat-2', event: { type: 'pending-changes', count: 1 }, updatedAt: '' });
        fake.emit({ kind: 'event', sessionId: 'chat-1', event: { type: 'read' }, updatedAt: '' });
        t.mock.timers.tick(1000);
        assert.equal(fake.gets(), before);
        fake.emit({ kind: 'event', sessionId: 'chat-1', event: { type: 'pending-changes', count: 1 }, updatedAt: '' });
        fake.emit({ kind: 'event', sessionId: 'chat-1', event: { type: 'pending-changes', count: 2 }, updatedAt: '' });
        t.mock.timers.tick(1000);
        assert.equal(fake.gets(), before + 1, 'a burst is one refresh');
        feed.dispose();
    });

    it('clears the footprint when the chat no longer exists', async () => {
        const fake = fakeApi([]);
        const applied: unknown[] = [];
        const feed = createChatFootprintFeed(fake.api, (footprint) => applied.push(footprint));
        feed.chatShown('gone');
        await settle();
        assert.equal(applied.at(-1), null);
        feed.dispose();
    });
});

describe('wiring and strings', () => {
    it('the explorer draws the marks and the filter; the strings exist in English and Spanish', () => {
        const source = readFileSync(new URL('../src/renderer/explorer.ts', import.meta.url), 'utf8');
        assert.match(source, /setChatFootprint/);
        assert.match(source, /explorer-chat-filter/);
        for (const key of ['explorer.chatFilter', 'explorer.chatFilterOf', 'explorer.chatFilterNoChat', 'explorer.chatFilterEmpty', 'explorer.agentEdited', 'explorer.agentRead'] as const) {
            assert.ok(en[key] && es[key] && en[key] !== es[key], key);
        }
    });
});
