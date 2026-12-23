'use strict';

/**
 * #1217: what a launched analysis shows first. The rule runs from out/ over a
 * fake scene; the row, the picker and the setting run under the fake vscode.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');
const manifest = require('../../package.json');

const MODES = {
    active: null,
    modes: [
        { id: 'single', label: 'Classic analysis', enabled: true, reason: null },
        { id: 'historical-compare', label: 'Historical comparison', enabled: false, reason: 'This folder has no Git history.' },
        { id: 'dependency-graph', label: 'Dependency graph', enabled: true, reason: null },
        { id: 'agent-flow', label: 'Agent flow', enabled: true, reason: null },
    ],
};

function fakePort(overrides = {}) {
    const calls = [];
    return {
        calls,
        modes: async () => MODES,
        activate: async (serverId, mode) => { calls.push([serverId, mode]); return { ok: true }; },
        followAgent: async (root) => { calls.push(['follow', root]); return { source: { id: 'claude-code:a' }, note: null }; },
        ...overrides,
    };
}

async function withFirstViewModule(body, options) {
    const fake = createFakeVscode(options);
    await withFakeVscode(fake, async ({ requireOut }) => body(requireOut('core/server/analysis/firstView.js'), fake, requireOut));
}

test('the setting offers exactly the views the core can open on, and defaults to the scene\'s own start', async () => {
    await withFirstViewModule(({ FIRST_VIEWS, SCENE_DEFAULT_VIEW }) => {
        const setting = manifest.contributes.configuration.properties['codeXR.analysis.firstView'];
        assert.deepEqual(setting.enum, [SCENE_DEFAULT_VIEW, ...FIRST_VIEWS.map((view) => view.id)]);
        assert.equal(setting.enumDescriptions.length, setting.enum.length);
        assert.equal(setting.enumItemLabels.length, setting.enum.length);
        assert.equal(setting.default, SCENE_DEFAULT_VIEW);
    });
});

test('an unknown value, a paused analysis or the drill-down is the scene\'s default', async () => {
    await withFirstViewModule(({ parseFirstView }) => {
        for (const value of [undefined, null, 3, 'city', 'forecast', 'futures', 'drill-down', 'selection']) {
            assert.equal(parseFirstView(value), 'default');
        }
        assert.equal(parseFirstView('project-evolution'), 'project-evolution');
    });
});

test('the default touches nothing, and an available view is activated in silence', async () => {
    await withFirstViewModule(async ({ applyFirstView }) => {
        const port = fakePort();
        assert.equal(await applyFirstView('s1', 'default', '/p', port), null);
        assert.deepEqual(port.calls, []);
        assert.equal(await applyFirstView('s1', 'dependency-graph', '/p', port), null);
        assert.deepEqual(port.calls, [['s1', 'dependency-graph']]);
    });
});

test('a view that cannot open stays out and the reason is told', async () => {
    await withFirstViewModule(async ({ applyFirstView }) => {
        const port = fakePort({ activate: async () => ({ ok: false, message: 'The scene refused the change.' }) });
        assert.equal(await applyFirstView('s1', 'historical-compare', '/p', port), 'Historical comparison is not shown first: This folder has no Git history.');
        assert.equal(await applyFirstView('s1', 'dependency-graph', '/p', port), 'Dependency graph is not shown first: The scene refused the change.');
    });
});

test('a page that never offers the view (a 2D panel, no analysis) says nothing', async () => {
    await withFirstViewModule(async ({ applyFirstView }) => {
        assert.equal(await applyFirstView('s1', 'project-evolution', '/p', fakePort()), null);
        assert.equal(await applyFirstView('s1', 'agent-flow', '/p', fakePort({ modes: async () => null })), null);
    });
});

test('Agent Flow follows the open chat, and says when there is none', async () => {
    await withFirstViewModule(async ({ applyFirstView }) => {
        const port = fakePort();
        assert.equal(await applyFirstView('s1', 'agent-flow', '/p', port), null);
        assert.deepEqual(port.calls, [['follow', '/p']]);
        const none = fakePort({ followAgent: async () => ({ source: null, note: 'Agent Flow is not shown: none.' }) });
        assert.equal(await applyFirstView('s1', 'agent-flow', '/p', none), 'Agent Flow is not shown: none.');
    });
});

/** A registered server of an analysis of `/p`, whose scene records the views it is asked for. */
function registerScene(requireOut, context, targetPath) {
    const activated = [];
    const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
    UnifiedSessionRegistry.getInstance(context).getSession = (id) => (id === 'session-1' ? { id, targetPath } : undefined);
    const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
    const server = getActiveServerRegistry().registerServer({
        port: 3000, url: 'http://localhost:3000', launchMode: 'browser', certMode: 'http', timestamp: 1,
        metadata: { sessionId: 'session-1' },
        serverInstance: {
            getAnalysisModes: async () => MODES,
            activateAnalysisMode: async (mode) => { activated.push(mode); return { ok: true }; },
        },
    });
    return { id: typeof server === 'string' ? server : server.id, activated };
}

test('the page opens after the view is set, also with Auto-Open off, and a command\'s view wins over the setting', async () => {
    const context = fakeExtensionContext();
    try {
        await withFirstViewModule(async (_core, fake, requireOut) => {
            // Lowest first: each fresh copy binds to the ones before it.
            const { id, activated } = registerScene(requireOut, context, path.resolve('/p'));
            requireOut('core/server/analysis/sceneModeControl.js');
            const firstView = requireOut('core/server/analysis/firstView.js');
            const { handleAutoOpening } = requireOut('features/active-servers/views/launchNotifications.js');
            firstView.setFirstView('historical-compare');
            await handleAutoOpening({ launch: { autoOpen: false } }, 'http://localhost:3000', undefined, 'browser', id);
            assert.match(fake.messages[0].message, /^Code-XR: Historical comparison is not shown first: This folder has no Git history\.$/);
            assert.deepEqual(fake.messages[1].items, ['Open Now'], 'closed to the network: no address to copy');
            assert.deepEqual(activated, []);
            await firstView.withFirstView(path.resolve('/p'), 'single', () => handleAutoOpening({ launch: { autoOpen: false } }, 'http://localhost:3000', undefined, 'browser', id));
            assert.deepEqual(activated, ['single']);
            firstView.setFirstView('default');
            await handleAutoOpening({ launch: { autoOpen: false } }, 'http://localhost:3000', undefined, 'browser', id);
            assert.deepEqual(activated, ['single'], 'the command\'s view does not outlive its launch');
        });
    } finally {
        context.cleanup();
    }
});

test('the picker writes the setting where its value is, and can turn the opening off', async () => {
    const context = fakeExtensionContext();
    try {
        await withFirstViewModule(async (_core, fake, requireOut) => {
            const { ServerSettingsManager } = requireOut('core/server/serverSettingsManager.js');
            ServerSettingsManager.getInstance(context);
            const { getFirstViewCommandRegistrations } = requireOut('features/analysis/sections/settings/first-view/firstViewCommands.js');
            const { createFirstViewItem } = requireOut('features/analysis/sections/settings/first-view/firstView.js');
            const { registerFirstView } = requireOut('features/analysis/services/firstViewSync.js');
            let refreshed = 0;
            registerFirstView(context, () => { refreshed += 1; });
            const [command] = getFirstViewCommandRegistrations(() => { refreshed += 1; });
            assert.equal(createFirstViewItem().label, 'First View: Scene\'s default');
            fake.queueAnswer({ label: 'Agent flow', view: 'agent-flow' });
            await command.callback();
            fake.fireConfigChange('codeXR.analysis.firstView');
            assert.equal(createFirstViewItem().label, 'First View: Agent flow');
            assert.equal(refreshed, 2);
            fake.queueAnswer({ label: 'Open nothing', toggleOpening: true });
            await command.callback();
            assert.ok(fake.executedCommands.some(({ id }) => id === 'codexr.server.config.autoOpen'));
            assert.ok(fake.dialogs[0].options.items.some((item) => item.toggleOpening));
        });
    } finally {
        context.cleanup();
    }
});
