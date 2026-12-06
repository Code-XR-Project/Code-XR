import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { TranscriptItem, TurnMetricDeltaView } from '../src/shared/agentSession.ts';
import { MIN_RAIL_TURNS, marksSignature, nextMarkIndex, turnMarks } from '../src/renderer/agentFirst/turnRailModel.ts';
import { findReviewGuidelines } from '../src/renderer/agentFirst/reviewGuidelinesModel.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';

const AT = '2026-12-01T10:00:00.000Z';
const read = (path: string): string => fs.readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function worse(): TurnMetricDeltaView {
    return { summary: '1 file changed', totals: [{ metric: 'maxComplexity', before: 4, after: 9 }], files: [], moreFiles: 0 };
}

const items: TranscriptItem[] = [
    { kind: 'user', id: 'u1', text: 'Add a cache to the router', at: AT },
    { kind: 'assistant', id: 'a1', text: 'Done.' },
    { kind: 'turn-end', id: 't1', stopReason: 'end_turn', at: AT, metricDelta: worse() },
    { kind: 'user', id: 'u2', text: 'Now   explain it', at: AT },
    { kind: 'turn-end', id: 't2', stopReason: 'end_turn', at: AT },
    { kind: 'user', id: 'u3', text: 'Simplify it', at: AT },
    { kind: 'turn-end', id: 't3', stopReason: 'end_turn', at: AT, metricDelta: { summary: 's', totals: [], files: [], moreFiles: 0, freshness: 'timeout' } },
];

describe('Turn navigator rail (#589)', () => {
    it('gives each turn a mark whose label says the tone in words', () => {
        const marks = turnMarks(items);
        assert.deepEqual(marks.map((mark) => mark.entry.tone), ['worse', 'unmeasured', 'unmeasured']);
        assert.equal(marks[0]?.label, 'Turn 1: Add a cache to the router. Metrics worse: Complexity max 4 -> 9');
        assert.equal(marks[1]?.label, 'Turn 2: Now explain it. No metric change measured');
        assert.match(marks[2]?.label ?? '', /^Turn 3: Simplify it\. No metric change measured: /);
        assert.equal(MIN_RAIL_TURNS, 2);
        assert.equal(marksSignature(turnMarks(items)), marksSignature(marks));
        assert.notEqual(marksSignature(turnMarks(items.slice(0, 3))), marksSignature(marks));
    });

    it('speaks Spanish', () => {
        setLocale('es');
        try {
            assert.equal(turnMarks(items)[1]?.label, 'Turno 2: Now explain it. No se midió ningún cambio de métricas');
        } finally {
            setLocale('en');
        }
    });

    it('moves between marks with the arrow keys, Home and End', () => {
        assert.equal(nextMarkIndex(0, 'ArrowDown', 3), 1);
        assert.equal(nextMarkIndex(2, 'ArrowDown', 3), 2);
        assert.equal(nextMarkIndex(0, 'ArrowUp', 3), 0);
        assert.equal(nextMarkIndex(1, 'Home', 3), 0);
        assert.equal(nextMarkIndex(0, 'End', 3), 2);
        assert.equal(nextMarkIndex(0, 'a', 3), null);
        assert.equal(nextMarkIndex(0, 'ArrowDown', 0), null);
    });

    it('is wired beside the transcript, with test ids and a narrow-column rule', () => {
        const chat = read('../src/renderer/agentFirst/chatView.ts');
        assert.match(chat, /createTurnRail\(\{ nodeFor: \(itemId\) => rendered\.get\(`user:\$\{itemId\}`\)\?\.node \?\? null \}\)/);
        assert.match(chat, /\[transcript, turnRail\.element, newActivity\]/);
        assert.match(chat, /turnRail\.update\(state\.items\);/);
        const rail = read('../src/renderer/agentFirst/turnRail.ts');
        assert.match(rail, /'data-testid': 'af-turn-rail'/);
        assert.match(rail, /'data-testid': 'af-turn-mark'/);
        assert.match(rail, /'aria-label': mark\.label, title: mark\.label/);
        const css = read('../src/renderer/agentFirst/agentFirst.css');
        assert.match(css, /@container af-chat \(max-width: 360px\) \{\n {2}\.af-turn-rail \{ display: none; \}/);
        for (const tone of ['worse', 'better', 'neutral', 'unmeasured']) {
            assert.match(css, new RegExp(`\\.af-turn-mark\\[data-tone="${tone}"\\]`));
        }
    });
});

describe('Review guidelines in the Changes review (#590)', () => {
    it('lists the folders of the changed files and keeps the nearest REVIEW.md of each', async () => {
        const tree: Record<string, string[]> = { '': ['REVIEW.md', 'src'], src: ['api'], 'src/api': ['REVIEW.md', 'routes.ts'] };
        const listed: string[] = [];
        const result = await findReviewGuidelines(['src/api/routes.ts', 'src/util.ts', 'gone/x.ts'], async (path) => {
            listed.push(path);
            const names = tree[path];
            if (!names) {
                throw new Error('ENOENT');
            }
            return names.map((name) => ({ name, kind: name.includes('.') ? 'file' : 'directory' }));
        });
        assert.deepEqual(result.map((guideline) => [guideline.path, guideline.covers]), [['src/api/REVIEW.md', ['src/api/routes.ts']], ['REVIEW.md', ['src/util.ts', 'gone/x.ts']]]);
        assert.deepEqual([...listed].sort(), ['', 'gone', 'src', 'src/api']);
    });

    it('caps the folders it lists but always reads the root', async () => {
        const listed: string[] = [];
        const result = await findReviewGuidelines(['a/b/c/d.ts'], async (path) => {
            listed.push(path);
            return path === '' ? [{ name: 'REVIEW.md', kind: 'file' }] : [];
        }, 2);
        assert.deepEqual(listed, ['a/b/c', '']);
        assert.deepEqual(result.map((guideline) => guideline.path), ['REVIEW.md']);
    });

    it('is a hidden section of the Changes tab with its test id', () => {
        const view = read('../src/renderer/agentFirst/reviewGuidelinesView.ts');
        assert.match(view, /attrs: \{ hidden: '', 'aria-label': t\('changes\.guidelines\.title'\), 'data-testid': 'af-review-guidelines' \}/);
        assert.match(view, /element\.hidden = guidelines\.length === 0;/);
        const changes = read('../src/renderer/agentFirst/changesView.ts');
        assert.match(changes, /void guidelines\?\.update\(files\.map\(\(file\) => file\.path\)\);/);
        const workbench = read('../src/renderer/agentFirst/agentWorkbench.ts');
        assert.match(workbench, /draftInSession\(sessionId, text\), listDirectory \}\)/);
    });
});
