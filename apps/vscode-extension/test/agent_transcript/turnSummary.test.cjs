const test = require('node:test');
const assert = require('node:assert/strict');
const { turnSummaries, turnSummaryLine, formatTurnDuration } = require('../../out/core/agent-transcript/turnSummary.js');
const { renderTranscriptMarkdown } = require('../../out/core/agent-transcript/transcriptMarkdown.js');

const edit = (path, status = 'completed') => ({ kind: 'tool', toolKind: 'edit', status, locations: [{ path }], content: [{ type: 'diff', path }] });
const read = (path) => ({ kind: 'tool', toolKind: 'read', status: 'completed', locations: [{ path }], content: [] });

// #952 (M12): the "Worked for" summary is shared by the IDE's turn header and this extension's Markdown export.
test('a finished turn has its duration, steps, files and the final message kept visible (#952)', () => {
    const items = [
        { kind: 'user', at: '2026-12-12T10:00:00.000Z' },
        { kind: 'thought' },
        { kind: 'assistant' },
        read('/repo/src/a.ts'),
        edit('/repo/src/a.ts'),
        edit('/repo/src/b.ts'),
        edit('/repo/src/c.ts', 'failed'),
        { kind: 'assistant' },
        { kind: 'turn-end', at: '2026-12-12T10:02:14.400Z' },
    ];
    const [turn] = turnSummaries(items, '/repo');
    assert.equal(turn.finished, true);
    assert.equal(turn.hasTurnEnd, true);
    assert.equal(turn.durationMs, 134400);
    assert.equal(turn.steps, 4);
    assert.deepEqual(turn.files, ['src/a.ts', 'src/b.ts']);
    assert.equal(turn.finalMessage, 7);
    assert.deepEqual(turn.collapsible, [1, 2, 3, 4, 5, 6]);
    assert.equal(turnSummaryLine(turn), 'Worked for 2m 14s · 4 steps · 2 files');
});

test('the running turn is unfinished and a turn without timestamps has no duration (#952)', () => {
    const summaries = turnSummaries([
        { kind: 'user', at: '2026-12-12T10:00:00.000Z' },
        read('/r/a.ts'),
        { kind: 'user', at: '2026-12-12T10:00:00.000Z' },
        { kind: 'turn-end', at: 'not a time' },
        { kind: 'user', at: '2026-12-12T11:00:00.000Z' },
        read('/r/b.ts'),
    ], '/r');
    assert.equal(summaries.length, 3);
    assert.deepEqual([summaries[0].finished, summaries[0].hasTurnEnd, summaries[0].durationMs, summaries[0].end], [true, false, null, 2]);
    assert.equal(turnSummaryLine(summaries[0]), '1 step');
    assert.equal(summaries[1].durationMs, null);
    assert.equal(turnSummaryLine(summaries[1]), '0 steps');
    assert.deepEqual([summaries[2].finished, summaries[2].end], [false, 6]);
    // The agent's message before its last tool call is a step, not the final message.
    assert.equal(turnSummaries([{ kind: 'user' }, { kind: 'assistant' }, read('/x'), { kind: 'turn-end' }])[0].finalMessage, null);
});

test('durations read as two units at most, in the host language (#952)', () => {
    assert.equal(formatTurnDuration(200), '1s');
    assert.equal(formatTurnDuration(45_000), '45s');
    assert.equal(formatTurnDuration(120_000), '2m');
    assert.equal(formatTurnDuration(3_780_000), '1h 3m');
    assert.equal(formatTurnDuration(134_000, { hours: ' h', minutes: ' min', seconds: ' s' }), '2 min 14 s');
});

test('the Markdown export writes the summary under each finished turn heading (#952)', () => {
    const markdown = renderTranscriptMarkdown({
        title: 'T', agentName: 'Claude Code', createdAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:05:00.000Z', workspaceRoot: '/repo',
        items: [
            { kind: 'user', text: 'Fix it', at: '2026-12-12T10:00:00.000Z' },
            edit('/repo/src/a.ts'),
            { kind: 'assistant', text: 'Done.' },
            { kind: 'turn-end', stopReason: 'end_turn', at: '2026-12-12T10:00:05.000Z' },
            { kind: 'user', text: 'Again', at: '2026-12-12T10:01:00.000Z' },
            { kind: 'assistant', text: 'Working' },
        ],
    }, { labels: { turnSummary: { workedFor: 'Trabajó durante {duration}' } } });
    assert.match(markdown, /### Claude Code\n\n_Trabajó durante 5s · 1 step · 1 file_\n\n- \*\*Edit\*\*/);
    assert.equal(markdown.match(/Trabajó/g).length, 1);
});
