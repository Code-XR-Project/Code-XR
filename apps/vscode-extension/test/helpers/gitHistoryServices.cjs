/**
 * The Git-history services over a real temporary repository, with the session
 * registry, the Python analyzer and the mapping storage replaced. Shared by the
 * tests of the services and by those of the jumps between files inside them.
 */
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));

const HISTORICAL_MODULE = 'core/history/historicalComparisonService.js';
const EVOLUTION_MODULE = 'core/history/projectEvolutionService.js';

// ------------------------------------------------------------------ fixture repo

function runGit(cwd, args, env = {}) {
    return childProcess.execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
}

/**
 * repo/app/main.js, repo/app/util/helper.js        C1  (2024-01-01)
 * + repo/app/feature.js                             C2  (2024-02-01)
 * ~ repo/app/feature.js                             C3  (2024-03-01)
 */
function createFixtureRepository() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-git-services-'));
    const repo = path.join(root, 'repo');
    const app = path.join(repo, 'app');
    fs.mkdirSync(path.join(app, 'util'), { recursive: true });
    runGit(repo, ['init', '--quiet']);
    runGit(repo, ['config', 'user.name', 'CodeXR Tests']);
    runGit(repo, ['config', 'user.email', 'codexr-tests@example.invalid']);
    runGit(repo, ['config', 'commit.gpgsign', 'false']);
    const commit = (message, date) => {
        runGit(repo, ['add', '.']);
        runGit(repo, ['commit', '--quiet', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
        return runGit(repo, ['rev-parse', 'HEAD']);
    };
    fs.writeFileSync(path.join(app, 'main.js'), 'export const main = 1;\n');
    fs.writeFileSync(path.join(app, 'util', 'helper.js'), 'export const helper = 1;\nexport const two = 2;\n');
    const c1 = commit('first', '2024-01-01T10:00:00Z');
    fs.writeFileSync(path.join(app, 'feature.js'), 'export function run(a) { return a; }\n');
    const c2 = commit('second', '2024-02-01T10:00:00Z');
    fs.writeFileSync(path.join(app, 'feature.js'), 'export function run(a) { return a + 1; }\n');
    const c3 = commit('third', '2024-03-01T10:00:00Z');
    return { root, repo, app, feature: path.join(app, 'feature.js'), shas: { c1, c2, c3 } };
}

const fixture = createFixtureRepository();
test.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

// ------------------------------------------------------------------ harness

function walkFiles(directory) {
    const out = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            out.push(...walkFiles(full));
        } else {
            out.push(full);
        }
    }
    return out;
}

/** The analyzer stand-in: records every call and answers from the materialized target. */
function createAnalyzer() {
    const analyzer = {
        calls: [],
        killed: [],
        respond: null,
        async run(session, options) {
            analyzer.calls.push({
                silent: options?.silent === true,
                id: session.id,
                targetPath: session.targetPath,
                targetName: session.targetName,
                status: session.status,
                metadata: session.metadata,
            });
            if (analyzer.respond) {
                return analyzer.respond(session);
            }
            if (session.targetType === 'directory') {
                return walkFiles(session.targetPath).map((file) => ({
                    filePath: file,
                    fileName: path.basename(file),
                    totalLines: fs.readFileSync(file, 'utf8').split('\n').length - 1,
                }));
            }
            return [
                { functionName: 'run', parameters: 1, ccn: 2 },
                { functionName: 'run', parameters: 1, ccn: 1 },
                { functionName: '  Spaced  ', parameters: 0, ccn: 1 },
                { name: 'NamedOnly', ccn: 1 },
            ].map((row) => ({ ...row, filePath: session.targetPath }));
        },
    };
    return analyzer;
}

function createCatalog() {
    const catalog = {
        filterCalls: [],
        exclusions: [],
        disposed: 0,
        async filterSources(options) {
            catalog.filterCalls.push({
                repositoryRoot: options.repositoryRoot,
                targetRelativePath: options.targetRelativePath,
                ids: options.sources.map((source) => source.id),
            });
            return {
                sources: options.sources,
                eligibility: { scannedSourceCount: options.sources.length, usableSourceCount: options.sources.length, excludedSources: [] },
            };
        },
        recordDeterministicExclusion(source, code, reason) {
            const exclusion = {
                id: source.id,
                label: source.label,
                ...(source.kind === 'gitRef' ? { commitSha: source.commitSha } : {}),
                code,
                stage: 'analysis',
                reason,
            };
            catalog.exclusions.push(exclusion);
            return exclusion;
        },
        async dispose() {
            catalog.disposed += 1;
        },
    };
    return catalog;
}

function makeSession(overrides = {}) {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-git-services-static-'));
    return {
        id: 'sess-1',
        analysisMode: 'XR',
        targetType: 'directory',
        targetPath: fixture.app,
        targetName: 'app',
        isDeep: true,
        savedFilesPath: staticRoot,
        status: 'ready',
        ...overrides,
        staticRoot,
    };
}

function writeWorkingCopy(session, payload) {
    fs.writeFileSync(path.join(session.savedFilesPath, 'data.json'), JSON.stringify(payload));
}

/**
 * Loads the services with the three seams replaced, and hands the test what it
 * needs. Every out/ module loaded here is evicted afterwards (withFakeVscode).
 */
/** Where the services keep what Python reads (`workFolders.ts`: elsewhere on Windows). */
const pythonWorkFolder = (...args) => require('../../out/core/analysis/launch/workFolders.js').pythonWorkFolder(...args);

async function withServices(options, body) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const analyzer = createAnalyzer();
    const sessions = new Map((options.sessions || []).map((session) => [session.id, session]));
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            // Loaded first, so every service shares this signal context and
            // this JobCancelledError class.
            const launch = requireOut('core/analysis/launch/launchControl.js');
            const { JobCancelledError } = requireOut('core/analysis/launch/jobRunner.js');
            const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
            UnifiedSessionRegistry.getInstance = () => ({ getSession: (id) => sessions.get(id) });
            const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
            // Like the real spawner, the stub "kills" its analysis when the
            // job (or revision watchdog) signal it runs under aborts.
            ExecutePython.prototype.executeAnalysis = function stubbedAnalysis(session, options) {
                const work = analyzer.run(session, options);
                const signal = launch.currentLaunchSignal();
                if (!signal) {
                    return work;
                }
                return new Promise((resolve, reject) => {
                    const kill = () => {
                        analyzer.killed.push(session.id);
                        reject(new Error('python-process-killed'));
                    };
                    if (signal.aborted) {
                        kill();
                        return;
                    }
                    signal.addEventListener('abort', kill, { once: true });
                    work.then(resolve, reject);
                });
            };
            const { AnalysisConfigurationStorage } = requireOut('core/analysis/configuration/analysisConfigurationStorage.js');
            AnalysisConfigurationStorage.getInstance = () => ({
                getDimensionMappingFile: async () => ({ height: 'ccn', area: '', color: 7 }),
                getDimensionMappingDirectory: async () => ({ height: 'totalLines', width: 'totalLines', color: '' }),
            });
            const { GitRepositoryService } = requireOut('core/history/gitRepositoryService.js');
            const materialized = [];
            const originalMaterialize = GitRepositoryService.prototype.materialize;
            GitRepositoryService.prototype.materialize = function countedMaterialize(source, options) {
                materialized.push(source.kind === 'gitRef' ? source.commitSha : source.id);
                return originalMaterialize.call(this, source, options);
            };
            const eligibility = requireOut('core/history/gitAnalysisEligibility.js');
            const { HistoricalComparisonService } = requireOut(HISTORICAL_MODULE);
            const { ProjectEvolutionService } = requireOut(EVOLUTION_MODULE);
            await body({
                HistoricalComparisonService,
                ProjectEvolutionService,
                GitAnalysisSourceCatalog: eligibility.GitAnalysisSourceCatalog,
                GitAnalysisSourceError: eligibility.GitAnalysisSourceError,
                context,
                analyzer,
                materialized,
                requireOut,
                JobCancelledError,
            });
        });
    } finally {
        context.cleanup();
        for (const session of options.sessions || []) {
            fs.rmSync(session.staticRoot, { recursive: true, force: true });
        }
    }
}

async function sourcesBySha(service) {
    const references = await service.getReferences();
    const bySha = {};
    for (const source of references.sources) {
        if (source.kind === 'gitRef' && source.refType === 'commit') {
            bySha[source.commitSha] = source;
        }
    }
    return { references, bySha };
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function posix(value) {
    return value.replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '');
}

module.exports = {
    createCatalog, fixture, makeSession, posix, pythonWorkFolder, readJson, runGit, sourcesBySha, walkFiles, withServices, writeWorkingCopy,
};
