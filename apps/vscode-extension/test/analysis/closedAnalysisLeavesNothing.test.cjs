/**
 * An analysis that ends, closed from the list or by stopping its server, takes
 * its watchers and its files with it. A window left open for days otherwise
 * collects both: its files were only swept at the next start.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

async function withServedAnalysis(body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-closed-'));
    const storage = path.join(root, 'workspace');
    const project = path.join(root, 'project');
    fs.mkdirSync(project, { recursive: true });
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const context = Object.assign(fakeExtensionContext({ root }), { storageUri: { fsPath: storage } });
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
            const { SessionWatcherManager } = requireOut('core/analysis/watchers/sessionWatcherManager.js');
            const { ServerControl } = requireOut('core/server/serverControl.js');
            const { ServerWatcherIntegration } = requireOut('features/analysis/services/serverWatcherIntegration.js');
            ServerControl.initialize(context);
            const integration = ServerWatcherIntegration.getInstance(context);
            const sessions = UnifiedSessionRegistry.getInstance(context);

            const watching = new Set();
            const open = async (port, isDeep) => {
                const { session } = await sessions.createSession({ targetPath: project, targetType: 'directory', analysisMode: 'XR', isDeep, context });
                for (const folder of [session.outputPath, ...['dependency-graphs', 'project-evolution', 'historical-comparisons'].map((name) => path.join(storage, name, session.id))]) {
                    fs.mkdirSync(folder, { recursive: true });
                    fs.writeFileSync(path.join(folder, 'data.json'), '{}');
                }
                SessionWatcherManager.activeWatchers.set(session.id, { startWatching: async () => 'w', stopWatching: () => { watching.delete(session.id); } });
                watching.add(session.id);
                const server = getActiveServerRegistry().registerServer({
                    port, url: `http://localhost:${port}`, launchMode: 'browser', certMode: 'http', timestamp: port,
                    metadata: { sessionId: session.id }, serverInstance: { stop: async () => {}, forceStop: () => {} },
                });
                sessions.updateSessionStatus(session.id, 'monitoring');
                return { session, server };
            };
            const filesOf = (session) => fs.readdirSync(storage)
                .flatMap((folder) => fs.readdirSync(path.join(storage, folder)).filter((name) => name.endsWith(session.id)));
            await body({ ServerControl, integration, open, watching, filesOf });
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const settle = () => new Promise((done) => setTimeout(done, 50));

test('stopping the server of an analysis stops its watchers', async () => {
    await withServedAnalysis(async ({ ServerControl, open, watching }) => {
        const first = await open(3000, true);
        const other = await open(3001, false);
        assert.equal(await ServerControl.stopServer(first.server.id, { silent: true }), true);
        await settle();
        assert.deepEqual([...watching], [other.session.id]);
    });
});

test('a closed analysis leaves no files, and the others keep theirs', async () => {
    await withServedAnalysis(async ({ ServerControl, integration, open, filesOf }) => {
        const stopped = await open(3000, true);
        const kept = await open(3001, false);
        assert.equal(filesOf(stopped.session).length, 4);
        await ServerControl.stopServer(stopped.server.id, { silent: true });
        await settle();
        assert.deepEqual(filesOf(stopped.session), []);
        assert.equal(filesOf(kept.session).length, 4);

        assert.equal(await integration.triggerManualCleanup(kept.session.id), true);
        assert.deepEqual(filesOf(kept.session), []);
    });
});
