const test = require('node:test');
const assert = require('node:assert/strict');
const { findMatches, makeSnippet, normalizeQuery, searchChat, highlightParts, textMatches } = require('../../out/core/agent-transcript/transcriptSearch.js');
const { renderTranscriptMarkdown, markdownFileName, toolSummaryLine } = require('../../out/core/agent-transcript/transcriptMarkdown.js');
const { editedFiles, displayPath } = require('../../out/core/agent-transcript/turnSummary.js');

// #538: chat search and Markdown export live in the core so this extension's agents view can reuse them (the IDE tests them in depth).
test('the core matches chats without case, accents or whitespace differences (#538)', () => {
    assert.equal(normalizeQuery('  Canción  DE '), 'cancion de');
    const text = 'Arreglar la Canción  de\nprueba';
    const [range] = findMatches(text, 'cancion de prueba');
    assert.equal(text.slice(range.start, range.end), 'Canción  de\nprueba');
    assert.equal(textMatches('Ação', 'acao'), true);
    assert.deepEqual(findMatches('anything', '   '), []);
    assert.deepEqual(highlightParts('Fix login', findMatches('Fix login', 'LOG')).map((part) => part.match), [false, true, false]);
});

test('the core cuts a one-line snippet around a transcript match (#538)', () => {
    const text = `${'word '.repeat(40)}the MÍNIMA change ${'tail '.repeat(40)}`;
    const snippet = makeSnippet(text, findMatches(text, 'minima')[0]);
    assert.equal(snippet.text.slice(snippet.match.start, snippet.match.end), 'MÍNIMA');
    assert.ok(snippet.text.startsWith('\u2026') && snippet.text.endsWith('\u2026'));
    assert.ok(snippet.text.length < 110);
    const hit = searchChat({ id: 'c1', title: 'Login', items: [{ kind: 'thought', text: 'login form' }, { kind: 'user', text: 'fix the\n\nLogin form' }] }, 'login form');
    assert.equal(hit.sessionId, 'c1');
    assert.equal(hit.titleMatches.length, 0);
    assert.equal(hit.snippet.text, 'fix the Login form');
    assert.equal(searchChat({ id: 'c2', title: 'Other', items: [] }, 'login'), null);
});

test('the core writes a chat as Markdown with tool calls in one line and the edited files (#538)', () => {
    const markdown = renderTranscriptMarkdown({
        title: 'Fix *login*', agentName: 'Claude Code', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T11:00:00.000Z', workspaceRoot: '/repo',
        items: [
            { kind: 'user', text: 'Fix it', at: '2026-12-01T10:00:00.000Z' },
            { kind: 'thought', text: 'secret thinking' },
            { kind: 'tool', title: 'Edit /repo/src/a.ts', toolKind: 'edit', status: 'completed', locations: [{ path: '/repo/src/a.ts' }], content: [] },
            { kind: 'assistant', text: 'Done.' },
        ],
    });
    assert.match(markdown, /^# Fix \\\*login\\\*\n/);
    assert.match(markdown, /- \*\*Agent:\*\* Claude Code/);
    assert.match(markdown, /- \*\*Edit\*\* src\/a\.ts\n/);
    assert.match(markdown, /## Edited files\n\n- `src\/a\.ts`/);
    assert.doesNotMatch(markdown, /secret thinking/);
    assert.deepEqual(editedFiles([{ kind: 'tool', toolKind: 'read', status: 'completed', locations: [{ path: '/repo/b.ts' }] }], '/repo'), []);
    assert.equal(displayPath('C:\\Repo\\src\\a.ts', 'c:\\repo'), 'src/a.ts');
    assert.equal(toolSummaryLine({ kind: 'tool', title: 'Run tests', toolKind: 'execute', status: 'failed' }, null), '- **Execute** Run tests _(failed)_');
    assert.equal(markdownFileName('a/b: c?'), 'a-b- c.md');
    assert.equal(markdownFileName('CON'), 'CON-chat.md');
});
