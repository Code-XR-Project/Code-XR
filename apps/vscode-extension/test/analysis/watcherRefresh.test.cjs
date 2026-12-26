'use strict';

/**
 * What the watchers do around a refresh (core/analysis/watchers), pinned
 * before ANA-12 shared their helpers: the delay each one waits, what a new
 * data.json publishes, and how a session's watcher stops.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

async function withWatchers(body) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const folder = path.join(context.globalStorageUri.fsPath, 'project');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'a.ts'), 'const a = 1;\n');
    try {
        await withFakeVscode(fake, ({ requireOut }) => body({ fake, context, folder, requireOut }));
    } finally {
        context.cleanup();
    }
}

const session = (folder, extra = {}) => ({
    id: 'session-1', targetPath: path.join(folder, 'a.ts'), targetType: 'file', analysisMode: 'XR', savedFilesPath: folder,
    hash256: 'x', filesToHash: [], metadata: {}, ...extra,
});

test('both watchers wait the configured delay, do not run when auto-analysis is off, and fall back to 3 seconds', async () => {
    await withWatchers(async ({ context, folder, requireOut }) => {
        const { AnalysisConfigurationStorage } = requireOut('core/analysis/configuration/analysisConfigurationStorage.js');
        let read;
        AnalysisConfigurationStorage.getInstance = () => ({
            getAutoAnalysisEnabled: async () => (await read()).enabled,
            loadConfiguration: async () => ({ autoAnalysisDelay: (await read()).delay }),
        });
        const { FileWatcherOrchestrator } = requireOut('core/analysis/watchers/fileWatcherOrchestrator.js');
        const { DirectoryWatcherOrchestrator } = requireOut('core/analysis/watchers/directoryWatcherOrchestrator.js');
        for (const Watcher of [FileWatcherOrchestrator, DirectoryWatcherOrchestrator]) {
            const watcher = new Watcher(session(folder), context);
            const seen = [];
            watcher.debounceManager = { cancel: () => seen.push('cancel'), updateDelay: (ms) => seen.push(ms), dispose() {} };
            for (const answer of [
                { enabled: true, delay: { type: 'RealTime' } },
                { enabled: true, delay: { type: '5s' } },
                { enabled: true, delay: { type: 'Custom', customMs: 1234 } },
                { enabled: false, delay: { type: '5s' } },
            ]) {
                read = async () => answer;
                await watcher.updateDebounceConfiguration();
            }
            read = async () => { throw new Error('unreadable'); };
            await watcher.updateDebounceConfiguration();
            assert.deepEqual(seen, [0, 5000, 1234, 'cancel', 3000], Watcher.name);
            await watcher.stopWatching();
        }
    });
});

test('a new data.json is stored, announced once, and told to the page of its session', async () => {
    await withWatchers(async ({ context, folder, requireOut }) => {
        const { liveChannelHub } = requireOut('core/server/live/liveChannelHub.js');
        const { analysisUpdateEvents } = requireOut('core/analysis/refresh/analysisUpdateEvents.js');
        requireOut('core/analysis/refresh/publishAnalysisData.js'); // bound to the two above
        const { ReAnalysisManager } = requireOut('core/analysis/watchers/reAnalysisManager.js');
        const told = [];
        liveChannelHub.publishDataRefresh = (id) => { told.push(['data', id]); return 1; };
        liveChannelHub.publishAnalysisUpdated = (id) => { told.push(['analysis', id]); return 1; };
        const off = analysisUpdateEvents.on((event) => {
            assert.ok(Date.parse(event.updatedAt));
            told.push(['event', event.sessionId, event.targetPath]);
        });
        const manager = new ReAnalysisManager(context);
        manager.executePython = { executeAnalysis: async (_session, options) => [{ silent: options.silent }] };
        const event = ['event', 'session-1', path.join(folder, 'a.ts')];
        for (const [analysisMode, options, expected] of [
            ['XR', {}, [event, ['data', 'session-1']]],
            ['LivePanel', { silent: true }, [event, ['analysis', 'session-1']]],
            ['XR', { notifyClients: false }, [event]],
        ]) {
            told.length = 0;
            const target = session(folder, { analysisMode });
            assert.equal(await manager.executeDataJsonRegeneration(target, options), true);
            assert.deepEqual(told, expected);
            assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'data.json'), 'utf8')), [{ silent: options.silent === true }]);
        }
        told.length = 0;
        assert.equal(await manager.executeDataJsonRegeneration(session(folder, { targetPath: path.join(folder, 'gone.ts') })), false);
        assert.equal(await manager.executeDataJsonRegeneration(session(folder, { savedFilesPath: undefined })), false);
        assert.deepEqual(told, []);
        off();
    });
});

test('a session has one watcher: a second start replaces it, and it stops once', async () => {
    await withWatchers(async ({ context, folder, requireOut }) => {
        const { FileWatcherOrchestrator } = requireOut('core/analysis/watchers/fileWatcherOrchestrator.js');
        const { SessionWatcherManager } = requireOut('core/analysis/watchers/sessionWatcherManager.js');
        const events = [];
        FileWatcherOrchestrator.prototype.startWatching = async function start() { events.push('start'); return 'w'; };
        FileWatcherOrchestrator.prototype.stopWatching = function stop() { events.push('stop'); };
        const manager = new SessionWatcherManager(context);
        assert.equal(await SessionWatcherManager.stopSession('session-1'), false);
        assert.equal(await manager.startWatchingSession(session(folder)), 'w');
        assert.equal(await manager.startWatchingSession(session(folder)), 'w');
        assert.equal(await SessionWatcherManager.stopSession('session-1'), true);
        assert.equal(await SessionWatcherManager.stopSession('session-1'), false);
        assert.deepEqual(events, ['start', 'stop', 'start', 'stop']);
    });
});

test('a folder that Python cannot analyse again says so, as a file does, once for each change', async () => {
    await withWatchers(async ({ fake, context, folder, requireOut }) => {
        const { analysisRefreshCoordinator } = requireOut('core/analysis/refresh/analysisRefreshCoordinator.js');
        const refresh = {};
        analysisRefreshCoordinator.registerHandler = (_id, mode, handler) => { refresh[mode] = handler; return () => {}; };
        const { DirectoryWatcherOrchestrator } = requireOut('core/analysis/watchers/directoryWatcherOrchestrator.js');
        const watcher = new DirectoryWatcherOrchestrator(session(folder, { targetPath: folder, targetType: 'directory' }), context);
        watcher.reAnalyzer.executePython.executeFileReanalysis = async () => { throw new Error('No module named tree_sitter'); };
        const batch = (sourceRevision) => ({ sourceRevision, changedFiles: [path.join(folder, 'a.ts')], addedFiles: [], removedFiles: [] });
        const told = () => fake.messages.map(({ kind, message }) => [kind, message]);
        await new Promise((resolve) => setTimeout(resolve, 60)); // the file is older than the refresh
        await assert.rejects(refresh.single(batch(1)));
        await assert.rejects(refresh['historical-compare'](batch(1)));
        assert.deepEqual(told(), [['error', 'Failed to update analysis for project']]);
        await assert.rejects(refresh.single(batch(2)));
        assert.equal(told().length, 2);
        await watcher.stopWatching();
        await assert.rejects(refresh.single(batch(3)));
        assert.equal(told().length, 2, 'closed: nothing to tell');
    });
});

for (const [where, told] of [['here', true], ['in another window', false]]) {
  test(`what was saved while auto-analysis was off reaches the open analyses when it is on again ${where}, without another save`, async () => {
    await withWatchers(async ({ context, folder, requireOut }) => {
        const { AnalysisConfigurationStorage } = requireOut('core/analysis/configuration/analysisConfigurationStorage.js');
        let enabled = true;
        AnalysisConfigurationStorage.getInstance = () => ({
            getAutoAnalysisEnabled: async () => enabled,
            loadConfiguration: async () => ({ autoAnalysisDelay: { type: 'RealTime' } }),
        });
        const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
        const { analysisRefreshCoordinator } = requireOut('core/analysis/refresh/analysisRefreshCoordinator.js');
        const { SHA256Generator } = requireOut('core/analysis/utils/sha256Generator.js');
        const { SessionWatcherManager } = requireOut('core/analysis/watchers/sessionWatcherManager.js');
        const file = path.join(folder, 'a.ts');
        const hash256 = await SHA256Generator.generateFileHash(file);
        const sessions = [
            session(folder, { id: 'file', hash256 }),
            session(folder, { id: 'folder', targetPath: folder, targetType: 'directory', isDeep: true, filesToHash: [{ filePath: file, hash: hash256, mtimeMs: fs.statSync(file).mtimeMs, size: fs.statSync(file).size }] }),
        ];
        UnifiedSessionRegistry.getInstance = () => ({ getSession: (id) => sessions.find((one) => one.id === id), updateSessionStatus() {} });
        const published = [];
        analysisRefreshCoordinator.publishChanges = (id, { changedFiles }) => { published.push([id, changedFiles.map((name) => path.basename(name))]); return 1; };
        const manager = new SessionWatcherManager(context);
        for (const one of sessions) {
            assert.ok(await manager.startWatchingSession(one));
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
        published.length = 0;

        enabled = false;
        if (told) { await SessionWatcherManager.refreshActiveWatcherConfigurations(); }
        fs.writeFileSync(file, 'const a = 1;\nconst b = 2;\n');
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.deepEqual(published, [], 'off: nothing follows the file');

        enabled = true;
        if (told) { await SessionWatcherManager.refreshActiveWatcherConfigurations(); }
        for (let tries = 0; tries < 100 && published.length < 2; tries += 1) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        assert.deepEqual(published.sort(), [['file', ['a.ts']], ['folder', ['a.ts']]]);
        for (const one of sessions) {
            await SessionWatcherManager.stopSession(one.id);
        }
    });
});
}
