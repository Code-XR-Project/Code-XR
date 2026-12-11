/**
 * #614: the dependency graph is seeded when an analysis opens, without the
 * Dependency graph mode ever being opened and without a source change.
 *
 * The host is built the way HttpServer builds it (AnalysisFeatureHost, then
 * the DependencyGraphBridge that binds the real refresh handler), for a real
 * LivePanel and XR session shape. Only the session registry and the service's
 * analyze() are stubbed. Before the fix the host forced the seed inside its
 * own constructor, so the coordinator ran the placeholder no-op handler,
 * recorded revision 0 as applied, and analyze() was never called.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));

async function openAnalysis(analysisMode) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-dep-seed-'));
    const context = fakeExtensionContext();
    try {
        return await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { analysisRefreshCoordinator } = requireOut('core/analysis/refresh/analysisRefreshCoordinator.js');
            const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
            const { AnalysisFeatureHost } = requireOut('core/server/analysis/analysisFeatureHost.js');
            const { DependencyGraphBridge } = requireOut('core/server/analysis/dependencyGraphBridge.js');

            const sessionId = `dep-seed-${analysisMode}-${Math.random()}`;
            const session = {
                id: sessionId,
                analysisMode,
                targetType: 'directory',
                targetPath: root,
                savedFilesPath: root,
                isDeep: false,
            };
            const originalGetInstance = UnifiedSessionRegistry.getInstance;
            UnifiedSessionRegistry.getInstance = () => ({ getSession: (id) => (id === sessionId ? session : undefined) });

            const roomHooks = {
                getRoom: () => ({
                    upsertServerEntity() {},
                    broadcastServerMessage() {},
                    getServerEntity: () => null,
                }),
                getRoomId: () => 'room',
            };
            let host = null;
            try {
                host = new AnalysisFeatureHost(
                    { extensionContext: context, analysisSessionId: sessionId, staticRoot: root, port: 0 },
                    roomHooks,
                );
                assert.ok(host.dependencyGraphService, `${analysisMode} attaches the dependency graph`);
                const analyzeCalls = [];
                host.dependencyGraphService = {
                    analyze: async (request) => {
                        analyzeCalls.push(request);
                        return { nodes: [], edges: [], revision: 1 };
                    },
                    hasGeneratedDataset: () => false,
                    getAvailability: () => ({ enabled: true, reason: null }),
                    getInitialScope: () => ({ kind: 'directory', relativePath: '' }),
                    isBusy: () => false,
                    dispose: async () => undefined,
                };
                assert.equal(analyzeCalls.length, 0, 'nothing runs before the bridge binds the handler');

                new DependencyGraphBridge(host, roomHooks);
                // The forced refresh awaits the handler; let it settle.
                for (let i = 0; i < 20 && analysisRefreshCoordinator.getViewState(sessionId).modeRevision['dependency-graph'] === 0; i += 1) {
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                const view = analysisRefreshCoordinator.getViewState(sessionId);
                return { analyzeCalls, view };
            } finally {
                host?.dispose();
                analysisRefreshCoordinator.disposeSession(sessionId);
                UnifiedSessionRegistry.getInstance = originalGetInstance;
            }
        });
    } finally {
        context.cleanup();
        fs.rmSync(root, { recursive: true, force: true });
    }
}

for (const analysisMode of ['LivePanel', 'XR']) {
    test(`#614: opening a ${analysisMode} analysis seeds the dependency graph with the real handler`, async () => {
        const { analyzeCalls, view } = await openAnalysis(analysisMode);
        assert.equal(analyzeCalls.length, 1, 'analyze() runs once at open, with no source change');
        assert.equal(analyzeCalls[0].forceFullScan, true, 'the seed is a full scan');
        assert.equal(view.mode, 'single', 'the Dependency graph mode was never opened');
        assert.equal(view.modeRevision['dependency-graph'], 1);
    });
}
