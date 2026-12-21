import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { ChatSearchResult, ProjectSessions, SessionSummary } from '../src/shared/agentSession.ts';
import { createChatSearchController, searchProjects, searchStatus, type ChatSearchState } from '../src/renderer/agentFirst/chatSearch.ts';
import { exportLabels, exportTarget, formatExportDate } from '../src/main/agentSessions/chatExport.ts';
import { renderTranscriptMarkdown } from '@codexr/core/agent-transcript/transcriptMarkdown';
import { setLocale } from '../src/shared/i18n/i18n.ts';

const AT = '2026-12-01T10:00:00.000Z';

function summary(id: string, title: string, agentName = 'Claude Code'): SessionSummary {
    return { id, title, agentRef: 'acp:claude', agentName, workspaceRoot: '/p', createdAt: AT, updatedAt: AT, status: 'idle', unread: false, pendingChanges: 0 };
}

const projects: ProjectSessions[] = [
    { root: '/shop', name: 'shop', current: true, sessions: [summary('a', 'Arreglar la canción'), summary('b', 'Write tests')] },
    { root: '/blog', name: 'blog', current: false, sessions: [summary('c', 'Draft post', 'Codex'), summary('d', 'Other')] },
];

/** A manual clock: timers run only when the test says so. */
function fakeTimers() {
    const pending = new Map<number, () => void>();
    let next = 1;
    return {
        setTimer: (run: () => void, _ms: number) => {
            const id = next++;
            pending.set(id, run);
            return id;
        },
        clearTimer: (id: number) => {
            pending.delete(id);
        },
        fire(): void {
            const runs = [...pending.values()];
            pending.clear();
            for (const run of runs) {
                run();
            }
        },
        get size() {
            return pending.size;
        },
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const result = (query: string, ids: string[], extra: Partial<ChatSearchResult> = {}): ChatSearchResult => ({
    query,
    hits: ids.map((sessionId) => ({ sessionId, titleMatches: [], snippet: { text: `…${query}…`, match: { start: 1, end: 1 + query.length } } })),
    cancelled: false,
    truncated: false,
    ...extra,
});

describe('Chats view search (#538)', () => {
    it('filters by title, agent and project name without case or accents, and adds transcript hits with their snippet', () => {
        const byTitle = searchProjects(projects, 'CANCION', null);
        assert.deepEqual(byTitle.projects.map((project) => project.sessions.map((session) => session.id)), [['a']]);
        assert.deepEqual(byTitle.matches.get('a')?.titleRanges, [{ start: 12, end: 19 }]);
        assert.deepEqual(searchProjects(projects, 'codex', null).projects.map((project) => project.sessions.map((session) => session.id)), [['c']]);
        assert.equal(searchProjects(projects, 'blog', null).projects[0]?.sessions.length, 2, 'a matching project keeps all its chats');
        const hits = new Map([['d', result('needle', ['d']).hits[0]!]]);
        const withText = searchProjects(projects, 'needle', hits);
        assert.deepEqual(withText.projects.map((project) => project.name), ['blog']);
        assert.equal(withText.matches.get('d')?.snippet?.text, '…needle…');
        assert.equal(searchProjects(projects, '  ', null).projects.length, 2);
    });

    it('debounces the transcript search, drops overtaken and cancelled answers, and clears with an empty query', async () => {
        const timers = fakeTimers();
        const calls: { query: string; answer: ReturnType<typeof deferred<ChatSearchResult>> }[] = [];
        const states: ChatSearchState[] = [];
        const controller = createChatSearchController({
            search: (query) => {
                const answer = deferred<ChatSearchResult>();
                calls.push({ query, answer });
                return answer.promise;
            },
            onChange: (state) => states.push(state),
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        controller.input('lo');
        controller.input('log');
        assert.equal(timers.size, 1, 'only the last keystroke waits');
        assert.equal(controller.state().pending, true);
        timers.fire();
        assert.deepEqual(calls.map((call) => call.query), ['log']);
        controller.input('login');
        timers.fire();
        calls[0]!.answer.resolve(result('log', ['x']));
        await Promise.resolve();
        assert.equal(controller.state().hits, null, 'the answer to an older query is dropped');
        calls[1]!.answer.resolve(result('login', ['a', 'b']));
        await Promise.resolve();
        assert.deepEqual([...controller.state().hits!.keys()], ['a', 'b']);
        assert.equal(controller.state().pending, false);

        controller.refresh();
        timers.fire();
        assert.deepEqual([...controller.state().hits!.keys()], ['a', 'b'], 'a refresh keeps the hits shown until its answer');
        calls[2]!.answer.resolve(result('login', [], { cancelled: true }));
        await Promise.resolve();
        assert.deepEqual([...controller.state().hits!.keys()], ['a', 'b'], 'a cancelled answer changes nothing');

        controller.input('');
        assert.deepEqual({ ...controller.state(), hits: controller.state().hits }, { query: '', hits: null, pending: false, truncated: false, error: null });
        controller.refresh();
        assert.equal(timers.size, 0, 'no query, nothing to refresh');
        controller.dispose();
    });

    it('reports a failed search and words the status line', async () => {
        const timers = fakeTimers();
        const controller = createChatSearchController({ search: () => Promise.reject(new Error('disk')), onChange: () => undefined, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
        controller.input('x');
        assert.deepEqual(searchStatus(controller.state(), 0), { key: 'searching', count: 0 });
        timers.fire();
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(searchStatus(controller.state(), 2), { key: 'failed', count: 2, error: 'disk' });
        assert.deepEqual(searchStatus({ query: '', hits: null, pending: false, truncated: false, error: null }, 5), { key: 'none', count: 0 });
        assert.equal(searchStatus({ query: 'a', hits: new Map(), pending: false, truncated: true, error: null }, 200).key, 'truncated');
    });

    it('keeps the Chats list roving focus and highlights as text nodes (no markup)', () => {
        const view = fs.readFileSync(new URL('../src/renderer/agentFirst/sessionsView.ts', import.meta.url), 'utf8');
        assert.match(view, /el\('mark', \{ className: 'af-match', text: part\.text \}\)/);
        assert.match(view, /applyRoving\(\);/);
        assert.doesNotMatch(view, /innerHTML/);
    });
});

describe('Chat export (#538)', () => {
    it('labels the document in the display language and keeps the core\'s placeholders', () => {
        setLocale('es');
        try {
            const labels = exportLabels();
            assert.equal(labels.you, 'Tú');
            assert.equal(labels.images, '{count} imagen(es)');
            assert.equal(labels.turnEnded, 'El turno terminó: {reason}.');
            const text = renderTranscriptMarkdown({ title: 'T', agentName: 'Codex', createdAt: AT, updatedAt: AT, workspaceRoot: null, items: [{ kind: 'turn-end', stopReason: 'cancelled' }] }, { labels });
            assert.match(text, /_El turno terminó: detenido\._/);
            assert.match(text, /## Archivos editados/);
        } finally {
            setLocale('en');
        }
    });

    it('formats dates for the reader and adds .md to a name typed without an extension', () => {
        assert.match(formatExportDate(AT, 'en'), /2026/);
        assert.equal(formatExportDate('not a date', 'en'), 'not a date');
        assert.equal(exportTarget('/tmp/notes', () => false), '/tmp/notes.md');
        assert.equal(exportTarget('/tmp/notes', () => true), '/tmp/notes');
        assert.equal(exportTarget('C:\\Users\\me\\chat.markdown', () => false), 'C:\\Users\\me\\chat.markdown');
    });
});
