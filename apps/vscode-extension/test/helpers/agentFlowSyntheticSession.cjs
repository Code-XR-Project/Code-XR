/**
 * Small Agent Flow datasets for the browser harness: six files in a row and
 * the steps a scenario needs. `file(i)` overrides fields of file `i`.
 */
const START = 1.7e12;

function syntheticSession({ id = 'synthetic', live = false, revision = 1, actors, steps, file = () => ({}), files = 6 }) {
    return {
        schemaVersion: 1, revision, rootName: 'demo',
        session: { id, source: 'fixture', agent: 'Claude Code', label: 'synthetic', startedAt: START, updatedAt: START, live },
        files: Array.from({ length: files }, (_, i) => ({
            path: `src/f${i}.js`, name: `f${i}.js`, dir: 'src', loc: 100, h: 0.2,
            x: -1.5 + 0.6 * (i % 6), z: -0.6 + 0.5 * Math.floor(i / 6), w: 0.3, d: 0.3,
            created: false, deleted: false, existed: true, touches: { reads: 1, writes: 0, searches: 0 },
            turns: [0], firstStep: 0, lastStep: 0, floors: [], dependents: 0, delta: null, ...file(i),
        })),
        steps: steps.map((step, i) => ({
            seq: i, turn: 0, actor: 0, kind: 'read', tool: 'Read', title: `step ${i}`, files: [], status: 'done', at: START + i * 1000, ...step,
        })),
        turns: [{ index: 0, prompt: 'go', startedAt: START, endedAt: null, stepStart: 0, stepEnd: steps.length - 1 }],
        actors: actors || [MAIN],
        districts: [{ path: 'src', name: 'src', x: 0, z: 0, w: 4, d: 2, depth: 1 }],
        transitions: [], blastRadius: [], mcpServers: [], warnings: [], metrics: {},
    };
}

const MAIN = { index: 0, id: 'main', label: 'Main', kind: 'main', parentActor: null };
const subAgent = (index, spawnStep = 0) => ({ index, id: `s${index}`, label: `Sub ${index}`, kind: 'subagent', parent: 0, spawnStep });

module.exports = { syntheticSession, MAIN, subAgent };
