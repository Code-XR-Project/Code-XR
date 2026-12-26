'use strict';

/**
 * VS Code keeps a group open by the id of its item, or by its label when it
 * has none. "Active Analyses (3)" had no id, so closing one analysis made it
 * another group, closed, and so did "ACTIVE SERVERS (3 running)" with every
 * server the person had open below it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

test('the groups that count analyses and servers keep their id when the count changes', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const context = fakeExtensionContext();
        const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
        const { ActiveAnalysesDataService } = requireOut('features/analysis/sections/active-analyses/activeAnalysesDataService.js');
        const { ModularTreeDataProvider } = requireOut('app/sidebar/ModularTreeDataProvider.js');
        const tree = new ModularTreeDataProvider(context);
        const servers = [];
        const sessions = [];
        getActiveServerRegistry().getAllServers = () => servers;
        ActiveAnalysesDataService.getInstance(context).sessionRegistry = { getAllSessions: () => sessions };
        try {
            const groups = async () => {
                const sections = await tree.getChildren();
                const analysis = await tree.getChildren(sections.find((item) => item.label === 'ANALYSIS'));
                return [
                    sections.find((item) => /^ACTIVE SERVERS/.test(item.label)),
                    analysis.find((item) => /^Active Analyses/.test(item.label)),
                ].map((item) => ({ id: item.id, label: item.label }));
            };
            const before = await groups();
            servers.push({ id: 's', status: 'running' });
            sessions.push({ id: 'a', status: 'monitoring', targetPath: '/p/a.py', targetType: 'file', analysisMode: 'XR' });
            const after = await groups();

            assert.notDeepEqual(after.map((item) => item.label), before.map((item) => item.label), 'the counts changed');
            assert.ok(after.every((item) => item.id), 'both have an id');
            assert.deepEqual(after.map((item) => item.id), before.map((item) => item.id));
        } finally {
            tree.dispose();
        }
    });
});

test('the title of the servers counts again when only its section is drawn', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
        const { ModularTreeDataProvider } = requireOut('app/sidebar/ModularTreeDataProvider.js');
        const tree = new ModularTreeDataProvider(fakeExtensionContext());
        const servers = [{ id: 'a', status: 'running' }];
        getActiveServerRegistry().getAllServers = () => servers;
        try {
            const title = (items) => items.find((item) => /^ACTIVE SERVERS/.test(item.label));
            assert.equal(title(await tree.getChildren()).label, 'ACTIVE SERVERS (1 running)');
            const drawn = async () => {
                const item = new Promise((resolve) => { tree.onDidChangeTreeData(resolve); });
                tree.refreshSection('activeServers');
                return tree.getTreeItem(await item).label;
            };
            servers.push({ id: 'b', status: 'running' });
            assert.equal(await drawn(), 'ACTIVE SERVERS (2 running)');
            servers.length = 0;
            assert.equal(await drawn(), 'ACTIVE SERVERS');
        } finally {
            tree.dispose();
        }
    });
});

test('a project with one language and one file says so without a plural', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { FilesByLanguageSubsectionProvider } = requireOut('features/analysis/sections/files-by-language/filesByLanguageSubsectionProvider.js');
        const describe = async (totalLanguages, totalFiles) => (await FilesByLanguageSubsectionProvider.prototype.getSubsectionItem.call({
            workspaceSnapshotService: { prime() {}, getSummarySnapshot: () => ({ totalLanguages, totalFiles }) },
        })).description;
        assert.match(await describe(1, 1), /^\(1 language - 1 file\)/);
        assert.match(await describe(3, 24), /^\(3 languages - 24 files\)/);
    });
});
