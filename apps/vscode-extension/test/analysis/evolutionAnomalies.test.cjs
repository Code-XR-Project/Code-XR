const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const projectRoot = path.resolve(__dirname, '..', '..');
const historyRoot = path.join(projectRoot, 'src', 'core', 'history');

function loadTs(fileName) {
    const sourcePath = path.join(historyRoot, fileName);
    const previousLoader = require.extensions['.ts'];
    require.extensions['.ts'] = function compileTypeScript(module, filename) {
        const source = fs.readFileSync(filename, 'utf8');
        module._compile(ts.transpileModule(source, {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
            fileName: filename,
        }).outputText, filename);
    };
    try {
        delete require.cache[sourcePath];
        return require(sourcePath);
    } finally {
        if (previousLoader) { require.extensions['.ts'] = previousLoader; } else { delete require.extensions['.ts']; }
    }
}

const { detectEvolutionAnomalies, robustScale, zScore, formatInt } = loadTs('evolutionAnomalies.ts');

function row(filePath, totalLines, complexity = 2, functionCount = 4) {
    return { filePath, fileName: filePath.split('/').pop(), totalLines, cyclomaticComplexityNumber: complexity, functionCount };
}

// A steady project: 20 files, every frame a couple of files grow a little.
function steadyFrames(count) {
    const frames = [];
    for (let index = 0; index < count; index += 1) {
        const rows = [];
        for (let file = 0; file < 20; file += 1) {
            const touched = file === index % 20 || file === (index + 7) % 20;
            rows.push(row(`/repo/src/pkg${file % 4}/module${file}.ts`, 100 + file * 3 + index * 4 + (touched ? 6 : 0)));
        }
        frames.push({ commit: `c${index}`, rows });
    }
    return frames;
}

test('a flat series yields no anomaly', () => {
    const frame = { rows: [row('/r/a.ts', 100), row('/r/b.ts', 200)] };
    assert.deepEqual(detectEvolutionAnomalies(Array.from({ length: 12 }, () => frame)), []);
    // Steady, noisy growth is not an anomaly either.
    assert.deepEqual(detectEvolutionAnomalies(steadyFrames(16)), []);
});

test('too few transitions give no statistics', () => {
    const frames = steadyFrames(4);
    frames[3].rows = frames[3].rows.concat([row('/repo/src/huge.ts', 9000, 30, 80)]);
    assert.deepEqual(detectEvolutionAnomalies(frames), []);
});

test('a planted churn and complexity spike is found on its frame, with its files', () => {
    const frames = steadyFrames(16);
    frames[9].rows = frames[9].rows.map((entry) => (entry.filePath.endsWith('module3.ts')
        ? row(entry.filePath, entry.totalLines + 1500, 9, 40)
        : entry));
    // Later frames keep the grown file, so only the transition into 9 spikes.
    for (let index = 10; index < 16; index += 1) {
        frames[index].rows = frames[index].rows.map((entry) => (entry.filePath.endsWith('module3.ts')
            ? row(entry.filePath, entry.totalLines + 1500, 9, 40)
            : entry));
    }
    const anomalies = detectEvolutionAnomalies(frames);
    const kinds = anomalies.filter((a) => a.frameIndex === 9).map((a) => a.kind).sort();
    assert.deepEqual(kinds, ['churn-burst', 'complexity-spike', 'file-growth']);
    assert.ok(anomalies.every((a) => a.frameIndex === 9), JSON.stringify(anomalies, null, 2));
    const growth = anomalies.find((a) => a.kind === 'file-growth');
    assert.equal(growth.files[0], '/repo/src/pkg3/module3.ts');
    assert.match(growth.explanation, /^module3\.ts grew [\d,]+ -> [\d,]+ LOC \(\+1,50\d\)$/);
    const churn = anomalies.find((a) => a.kind === 'churn-burst');
    assert.equal(churn.commit, 'c9');
    assert.equal(churn.files[0], '/repo/src/pkg3/module3.ts');
    assert.match(churn.explanation, /LOC across \d+ files, [\d.]+x the usual frame$/);
    assert.ok(churn.severity >= 3.5);
    assert.ok(['notable', 'strong', 'extreme'].includes(churn.level));
});

test('mass delete, file-count jump and a directory rename are told apart', () => {
    const frames = steadyFrames(14);
    const extra = Array.from({ length: 12 }, (_, i) => row(`/repo/src/feature/new${i}.ts`, 60));
    for (let index = 5; index < 14; index += 1) { frames[index].rows = frames[index].rows.concat(extra); }
    // Frame 8: the feature folder moves wholesale.
    for (let index = 8; index < 14; index += 1) {
        frames[index].rows = frames[index].rows.map((entry) => (entry.filePath.startsWith('/repo/src/feature/')
            ? row(entry.filePath.replace('/feature/', '/features/core/'), entry.totalLines)
            : entry));
    }
    // Frame 11: ten files are deleted.
    for (let index = 11; index < 14; index += 1) {
        frames[index].rows = frames[index].rows.filter((entry) => !/module1\d\.ts$/.test(entry.filePath));
    }
    const anomalies = detectEvolutionAnomalies(frames);
    const at = (frame) => anomalies.filter((a) => a.frameIndex === frame).map((a) => a.kind);
    assert.ok(at(5).includes('file-count-jump'), JSON.stringify(anomalies, null, 2));
    assert.deepEqual(at(8), ['mass-rename']);
    assert.ok(at(11).includes('mass-delete'));
    const rename = anomalies.find((a) => a.kind === 'mass-rename');
    assert.match(rename.explanation, /^12 files moved or renamed \(e\.g\. src\/feature\/new0\.ts -> features\/core\/new0\.ts\)$/);
    assert.ok(rename.files.every((file) => file.includes('/features/core/')));
    const removed = anomalies.find((a) => a.kind === 'mass-delete');
    assert.match(removed.explanation, /^10 files deleted \(-[\d,]+ LOC\)$/);
    const jump = anomalies.find((a) => a.kind === 'file-count-jump');
    assert.match(jump.explanation, /^\+12 new files \(20 -> 32 in total\)/);
});

test('detection is deterministic and capped', () => {
    const frames = steadyFrames(30);
    [6, 12, 18, 24].forEach((frame, n) => {
        for (let index = frame; index < 30; index += 1) {
            frames[index].rows = frames[index].rows.concat([row(`/repo/src/big${n}.ts`, 2000 + n * 100, 6, 30)]);
        }
    });
    const first = detectEvolutionAnomalies(frames);
    const second = detectEvolutionAnomalies(JSON.parse(JSON.stringify(frames)));
    assert.deepEqual(first, second);
    assert.ok(first.length >= 4);
    const capped = detectEvolutionAnomalies(frames, { maxAnomalies: 2 });
    assert.equal(capped.length, 2);
    assert.ok(capped.every((a) => a.severity >= Math.min(...first.map((b) => b.severity))));
    for (let index = 1; index < first.length; index += 1) {
        assert.ok(first[index - 1].frameIndex <= first[index].frameIndex, 'sorted by frame');
    }
    assert.ok(first.every((a) => a.frameIndex > 0));
});

test('robust statistics ignore the spike they are looking for', () => {
    const stats = robustScale([10, 12, 9, 11, 10, 500]);
    assert.ok(stats.median > 9 && stats.median < 12);
    assert.ok(zScore(500, stats) > 100);
    // MAD = 0: the mean absolute deviation stands in.
    const sparse = robustScale([0, 0, 0, 0, 0, 0, 40]);
    assert.ok(sparse.scale > 0);
    assert.ok(zScore(40, sparse) > 3.5);
    assert.equal(robustScale([5, 5, 5]).scale, 0);
    assert.equal(formatInt(1240), '1,240');
    assert.equal(formatInt(1234567), '1,234,567');
});

test('writeEvolutionRevision ships the anomalies in the result and the manifest', async () => {
    const { writeEvolutionRevision } = loadTs('projectEvolutionArtifacts.ts');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-anomalies-'));
    try {
        const frames = steadyFrames(10);
        for (let index = 6; index < 10; index += 1) {
            frames[index].rows = frames[index].rows.concat([row('/repo/src/vendor.ts', 5000, 8, 60)]);
        }
        const valid = frames.map((frame, index) => ({
            payload: { payload: frame.rows, missingTarget: false, warnings: [] },
            source: { id: `s${index}`, kind: 'gitRef', refType: 'commit', refName: frame.commit, commitSha: `sha${index}`, label: frame.commit, live: false, revisionType: 'commit', parentCount: 1 },
        }));
        const result = await writeEvolutionRevision(1, path.join(directory, 'revision-1'), valid, []);
        assert.ok(result.anomalies.length > 0);
        assert.ok(result.anomalies.every((a) => a.frameIndex === 6 && a.commit === 'sha6'));
        const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'revision-1', 'manifest.json'), 'utf8'));
        assert.deepEqual(manifest.anomalies, result.anomalies);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
