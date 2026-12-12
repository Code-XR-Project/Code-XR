const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');

function readProjectFile(...segments) {
    return fs.readFileSync(path.join(projectRoot, ...segments), 'utf8');
}

test('directory sessions defer recursive discovery and initial hashing until after the first analysis', () => {
    const source = readProjectFile('src', 'core', 'analysis', 'session', 'sessionRegistry.ts');

    assert.equal(source.includes('filterDirectoriesForAnalysis'), false);
    assert.equal(source.includes('discoverDirectoriesToAnalyze'), false);
    assert.equal(source.includes('discoverFilesToAnalyze'), false);
    assert.match(source, /Directory session will populate tracked files after initial analysis/);
});

test('directory python execution avoids passing large --files argument lists', () => {
    const source = readProjectFile('src', 'core', 'analysis', 'python', 'executePython.ts');

    // #946: the one exception is the functions mode on an explicit, capped set of files
    // (the two versions of a branch's changed files, core/metrics/fileVersionMeasure).
    const withFiles = source.split('\n').filter((line) => line.includes("'--files'"));
    assert.equal(withFiles.length, 1);
    assert.match(withFiles[0], /'--mode', 'functions'/);
    const bounded = source.slice(source.indexOf('executeFunctionMetricsForFiles('));
    assert.equal(bounded.slice(bounded.indexOf('\n    public ', 1)).includes("'--files'"), false);
    assert.match(source, /Python coordinator will scan and filter directory contents internally/);
});

test('directory analysis bootstrap hydrates filesToHash after the initial analysis for XR and LivePanel', () => {
    const bootstrapSource = readProjectFile('src', 'core', 'analysis', 'processors', 'analysisBootstrap.ts');
    const xrSource = readProjectFile('src', 'core', 'analysis', 'parsers', 'directoryXRParser.ts');

    assert.match(bootstrapSource, /const trackedFiles = await this\.buildTrackedFiles\(session, payload\);/);
    assert.match(bootstrapSource, /session\.filesToHash = trackedFiles/);
    assert.match(bootstrapSource, /resolveTrackedSystemPath\(session\.targetPath, entry\)/);
    assert.match(xrSource, /bootstrap\?\.trackedFiles/);
    assert.match(xrSource, /session\.filesToHash = await this\.buildTrackedFiles\(session, payload\);/);
});
