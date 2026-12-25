const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  abortExportPackage,
  beginExportPackageTransaction,
  pruneExportPackage,
  publishExportPackage,
  validateExportPackage,
} = require('../../out/core/export/exportPackageTransaction.js');

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-export-transaction-'));
}

function write(root, relative, contents = '') {
  const filePath = path.join(root, relative);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, 'utf8');
}

function selection(overrides = {}) {
  const historicalComparison = overrides.historicalComparison ?? false;
  const projectEvolution = overrides.projectEvolution ?? false;
  return {
    cancelled: false,
    normal: true,
    dependencyGraph: overrides.dependencyGraph ?? false,
    historicalComparison,
    projectEvolution,
    gitTimeline: historicalComparison || projectEvolution,
  };
}

test('export transaction prunes stale unselected modes and publishes atomically', async () => {
  const parent = makeRoot();
  const source = path.join(parent, 'live');
  const destination = path.join(parent, 'published');
  write(source, 'index.html', '<!doctype html>');
  write(source, 'data.json', '[]');
  write(source, 'xrChartMappingUiRuntime.js', '// runtime');
  write(source, 'dependencies/dependency-graph-1.json', '{}');
  write(source, 'dependency-graph.json', '{}');
  write(source, 'comparison/revision-1.json', '{}');
  write(source, 'evolution/revision-1/manifest.json', '{}');
  write(source, 'git-revisions/stale.json', '{}');
  write(source, 'codexr-export-manifest.json', '{"kind":"old"}');
  write(source, 'README-EXPORT.md', 'old');
  write(source, 'agent-flow/agent-flow-1.json', '{"turns":[{"prompt":"private"}]}');

  write(source, 'forecast/forecast-1.json', '{"knowledge":{"authors":[{"name":"A colleague"}]}}');
  write(source, 'futures/futures.json', '{"session":{"task":"private"}}');
  write(source, 'drilldown/drill-1.json', '[{"filePath":"/elsewhere/in/the/workspace.py"}]');

  const transaction = await beginExportPackageTransaction(source, destination);
  assert.equal(fs.existsSync(destination), false, 'final destination stays invisible during preparation');
  assert.equal(fs.existsSync(transaction.stagingPath), true);

  await pruneExportPackage(transaction.stagingPath, selection({
    historicalComparison: true,
  }));
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'data.json')), true);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'comparison')), true);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'dependencies')), false);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'dependency-graph.json')), false);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'evolution')), false);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'git-revisions')), false);
  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'codexr-export-manifest.json')), false);

  assert.equal(fs.existsSync(path.join(transaction.stagingPath, 'agent-flow')), false, 'the chat never travels in an export (#1148)');
  for (const folder of ['forecast', 'futures', 'drilldown']) {
    assert.equal(fs.existsSync(path.join(transaction.stagingPath, folder)), false, `${folder} needs the live session, so its data stays here`);
  }

  await publishExportPackage(transaction);
  assert.equal(fs.existsSync(transaction.stagingPath), false);
  assert.equal(fs.existsSync(path.join(destination, 'comparison/revision-1.json')), true);
});

test('cancelled transaction removes staging and never creates the destination', async () => {
  const parent = makeRoot();
  const source = path.join(parent, 'live');
  const destination = path.join(parent, 'published');
  write(source, 'index.html', '<!doctype html>');

  const transaction = await beginExportPackageTransaction(source, destination);
  await abortExportPackage(transaction);

  assert.equal(fs.existsSync(transaction.stagingPath), false);
  assert.equal(fs.existsSync(destination), false);
});

test('on Windows, a folder another program is still reading is published once it is free', async () => {
  const parent = makeRoot();
  const source = path.join(parent, 'live');
  write(source, 'index.html', '<!doctype html>');
  const { rename } = fs.promises;
  let refused = 0;
  fs.promises.rename = async (...args) => {
    // An antivirus that needs a second for the files just written.
    if (refused < 8) {
      refused += 1;
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    }
    return rename(...args);
  };
  try {
    const destination = path.join(parent, 'published');
    await publishExportPackage(await beginExportPackageTransaction(source, destination), 'win32');
    assert.equal(fs.existsSync(path.join(destination, 'index.html')), true);
    refused = 0;
    await assert.rejects(publishExportPackage(await beginExportPackageTransaction(source, `${destination}-2`), 'linux'), /EPERM/);
    assert.equal(refused, 1, 'elsewhere a refusal is final');
  } finally {
    fs.promises.rename = rename;
  }
});

test('package validation follows every manifest payload before publication', async () => {
  const root = makeRoot();
  write(root, 'index.html', '<!doctype html>');
  write(root, 'data.json', '[]');
  write(root, 'xrChartMappingUiRuntime.js', '// runtime');
  write(root, 'git-revisions/working-copy.json', '[]');
  write(root, 'git-revisions/abc.json', '[]');
  const manifest = {
    schemaVersion: 3,
    kind: 'codexr-export',
    exportedAt: new Date().toISOString(),
    target: { name: 'fixture', type: 'directory', analysisMode: 'XR' },
    selectedModes: {
      normal: true,
      dependencyGraph: false,
      historicalComparison: true,
      projectEvolution: false,
    },
    capabilities: {
      dependencyGraph: false,
      dependencyGraphReason: 'Not selected for this export.',
      historicalComparison: true,
      historicalComparisonReason: '',
      projectEvolution: false,
      projectEvolutionReason: 'Not selected for this export.',
    },
    entities: [],
    historicalComparison: { comparisons: [] },
    gitData: {
      references: {
        targetRelativePath: '.',
        workingTreeDirty: false,
        activeBranch: 'main',
        pageSize: 5,
        sources: [
          { id: 'working-copy', payloadUrl: './git-revisions/working-copy.json', itemCount: 0 },
          { id: 'commit-a', payloadUrl: './git-revisions/abc.json', itemCount: 0 },
        ],
      },
      timelineSourceIds: ['commit-a', 'working-copy'],
      suggestedSourceIds: ['commit-a', 'working-copy'],
      maxFrames: 24,
      workingCopyPayloadUrl: './git-revisions/working-copy.json',
      analyzedRevisionCount: 2,
    },
  };
  write(root, 'codexr-export-manifest.json', JSON.stringify(manifest));

  await validateExportPackage(root, manifest);
  fs.rmSync(path.join(root, 'git-revisions', 'abc.json'));
  await assert.rejects(
    validateExportPackage(root, manifest),
    /missing payload .*abc\.json/,
  );
});
