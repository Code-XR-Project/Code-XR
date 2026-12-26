'use strict';

/**
 * #782: the Connectors group of the AI AGENTS view, in parity with the IDE's
 * Connectors page (#708). The rules live in packages/connectors (shared with
 * the IDE): the status mapping and summary (connectorStatus.js) and the
 * CLI-agent detection (cliAgents.js), tested here on a fake machine. The VS
 * Code half (features/ai-agents/services/connectorsStatus.ts, the tree rows
 * and the commands) runs against fakeVscode.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const packageRoot = path.join(projectRoot, '..', '..', 'packages', 'connectors', 'src');
const status = require(path.join(packageRoot, 'connectorStatus.js'));
const cli = require(path.join(packageRoot, 'cliAgents.js'));

const spec = (id) => cli.CLI_AGENTS.find((agent) => agent.id === id);

/** A machine made of a set of executable files and a set of other files. */
function machine({ platform = 'linux', env = {}, executables = [], files = [], home = '/home/ada' } = {}) {
    const exe = new Set(executables);
    const all = new Set([...executables, ...files]);
    const probes = [];
    return {
        env,
        platform,
        home,
        probes,
        isExecutable: async (file) => {
            probes.push(file);
            return exe.has(file);
        },
        exists: async (file) => {
            probes.push(file);
            return all.has(file);
        },
        api: {},
    };
}

// ---- packages/connectors: status and summary ------------------------------

test('#782 shared status: the CLI availabilities map to one tone, word and health', () => {
    assert.deepEqual(status.agentStatus({ availability: 'ready', preset: 'claude' }), { tone: 'ok', word: 'ready', health: 'connected' });
    assert.deepEqual(status.agentStatus({ availability: 'needs-login', preset: 'codex' }), { tone: 'warn', word: 'signedOut', health: 'attention' });
    assert.deepEqual(status.agentStatus({ availability: 'available', preset: 'gemini' }), { tone: 'idle', word: 'installed', health: 'idle' });
    assert.deepEqual(status.agentStatus({ availability: 'missing', preset: 'gemini' }), { tone: 'idle', word: 'notInstalled', health: 'idle' });
    assert.deepEqual(status.agentStatus({ availability: 'missing', local: {} }), { tone: 'crit', word: 'unavailable', health: 'attention' });
    assert.equal(status.agentStatus({ availability: 'ready' }, true).tone, 'busy');
});

test('#782 shared summary: counts by health, words injected by the host', () => {
    const words = { connected: (n) => `${n} ok`, attention: (n) => `${n} bad`, none: 'nothing', separator: ' / ' };
    const summary = status.summarize(['connected', 'attention', 'idle', 'connected']);
    assert.deepEqual(summary, { total: 4, connected: 2, attention: 1 });
    assert.equal(status.summaryText(summary, words), '2 ok / 1 bad');
    assert.equal(status.summaryText(status.summarize(['idle']), words), 'nothing');
    assert.equal(status.parseFilter('attention'), 'attention');
    assert.equal(status.parseFilter('bogus'), 'all');
    assert.equal(status.monogram('Claude Code'), 'CC');
});

// ---- packages/connectors: CLI detection -----------------------------------

test('#782 findOnPath: POSIX PATH order, and PATHEXT on Windows', async () => {
    const posix = machine({ executables: ['/opt/bin/codex', '/usr/bin/codex'] });
    assert.equal(await cli.findOnPath('codex', { PATH: '/usr/local/bin:/opt/bin:/usr/bin' }, 'linux', posix.isExecutable), '/opt/bin/codex');
    assert.equal(await cli.findOnPath('codex', {}, 'linux', posix.isExecutable), null);

    const windows = machine({ platform: 'win32', executables: ['C:\\npm\\claude.cmd'] });
    const found = await cli.findOnPath('claude', { Path: 'C:\\Windows;C:\\npm', PATHEXT: '.EXE;.CMD' }, 'win32', windows.isExecutable);
    assert.equal(found, 'C:\\npm\\claude.cmd');
});

test('#782 detection: missing, signed in by file, signed in by key variable, signed out', async () => {
    const PATH = '/usr/bin';
    const missing = await cli.detectCliAgent(spec('claude'), machine({ env: { PATH } }));
    assert.equal(missing.availability, 'missing');

    const byFile = await cli.detectCliAgent(spec('codex'), machine({ env: { PATH }, executables: ['/usr/bin/codex'], files: ['/home/ada/.codex/auth.json'] }));
    assert.deepEqual({ ...byFile }, { id: 'codex', availability: 'ready', path: '/usr/bin/codex', signIn: 'file', evidence: '/home/ada/.codex/auth.json' });

    const movedHome = await cli.detectCliAgent(spec('codex'), machine({ env: { PATH, CODEX_HOME: '/srv/codex' }, executables: ['/usr/bin/codex'], files: ['/srv/codex/auth.json'] }));
    assert.equal(movedHome.availability, 'ready', 'CODEX_HOME moves the credentials file');

    const byKey = await cli.detectCliAgent(spec('gemini'), machine({ env: { PATH, GEMINI_API_KEY: 'secret-value' }, executables: ['/usr/bin/gemini'] }));
    assert.equal(byKey.availability, 'ready');
    assert.equal(byKey.signIn, 'env');
    assert.equal(byKey.evidence, 'GEMINI_API_KEY', 'the evidence names the variable');
    assert.ok(!JSON.stringify(byKey).includes('secret-value'), 'the key value never leaves the environment');

    const signedOut = await cli.detectCliAgent(spec('claude'), machine({ env: { PATH }, executables: ['/usr/bin/claude'] }));
    assert.equal(signedOut.availability, 'needs-login');
    assert.equal(signedOut.signIn, 'none');

    const keychain = await cli.detectCliAgent(spec('claude'), machine({ platform: 'darwin', env: { PATH }, executables: ['/usr/bin/claude'] }));
    assert.equal(keychain.availability, 'available', 'on macOS Claude Code keeps its sign-in in the Keychain: unknown, not signed out');
    assert.equal(keychain.signIn, 'unknown');
});

test('#782 next step: the vendor\'s own install or sign-in command, nothing when ready', () => {
    assert.deepEqual(cli.nextStep(spec('claude'), 'missing'), { kind: 'install', command: 'npm install -g @anthropic-ai/claude-code' });
    assert.deepEqual(cli.nextStep(spec('codex'), 'needs-login'), { kind: 'login', command: 'codex login' });
    assert.equal(cli.nextStep(spec('gemini'), 'ready'), null);
    for (const agent of cli.CLI_AGENTS) {
        assert.match(agent.installCommand, /^npm install -g @[a-z-]+\/[a-z-]+$/, `${agent.id} installs from npm with a fixed package name`);
    }
});

test('#782 the package makes no network call and runs nothing', () => {
    for (const file of ['connectorStatus.js', 'cliAgents.js']) {
        const source = fs.readFileSync(path.join(packageRoot, file), 'utf8');
        assert.doesNotMatch(source, /\bimport\b[^;]*\bfrom\b|\brequire\(|\bfetch\(|child_process|\bspawn\(|\bexec\(/, `${file} has no imports, network or process calls`);
    }
});

// ---- the VS Code adapter ----------------------------------------------------

test('#782 report: one row per CLI agent with the extension\'s words, the MCP row and the summary', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const connectors = requireOut('features/ai-agents/services/connectorsStatus.js');
        const env = machine({
            env: { PATH: '/usr/bin' },
            executables: ['/usr/bin/claude', '/usr/bin/codex'],
            files: ['/home/ada/.claude/.credentials.json'],
        });
        const report = await connectors.detectConnectors({ ...env, api: { lm: { registerMcpServerDefinitionProvider() {} }, McpStdioServerDefinition: class {} } });
        assert.deepEqual(report.agents.map((agent) => [agent.spec.id, agent.word, agent.step && agent.step.kind]), [
            ['claude', 'Signed in', null],
            ['codex', 'Not signed in', 'login'],
            ['gemini', 'Not installed', 'install'],
        ]);
        assert.deepEqual({ ...report.mcp }, { available: true, word: 'Available to VS Code chat' });
        assert.equal(report.summary, '2 connected · 1 needs attention');

        const old = await connectors.detectConnectors({ ...env, api: { lm: {} } });
        assert.equal(old.mcp.word, 'Needs VS Code 1.101 or later');

        assert.match(connectors.agentTooltip(report.agents[0]), /sign-in file exists .*not read/);
        assert.match(connectors.agentTooltip(report.agents[2]), /not on PATH.*npm install -g @google\/gemini-cli/);
        // Every shared word has an extension text.
        for (const word of ['ready', 'signedOut', 'installed', 'notInstalled', 'failed']) {
            assert.equal(typeof connectors.STATUS_WORDS[word], 'string');
        }
    });
});

test('#782 set up: nothing runs without confirmation; confirmed, the exact command goes to a terminal', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut, fake }) => {
        const connectors = requireOut('features/ai-agents/services/connectorsStatus.js');
        const env = machine({ env: { PATH: '/usr/bin' }, executables: ['/usr/bin/codex'] });
        const asked = [];
        const ran = [];
        const deps = (answer) => ({
            confirm: async (message, detail, action) => {
                asked.push({ message, detail, action });
                return answer;
            },
            runInTerminal: (name, command) => ran.push({ name, command }),
        });

        assert.equal(await connectors.setUpAgent('gemini', deps(false), env), false);
        assert.equal(ran.length, 0, 'declined: no terminal');
        assert.equal(asked[0].message, 'Install Gemini CLI in a terminal?');
        assert.match(asked[0].detail, /npm install -g @google\/gemini-cli/);
        assert.equal(asked[0].action, 'Open Terminal and Install');

        assert.equal(await connectors.setUpAgent('codex', deps(true), env), true);
        assert.deepEqual(ran, [{ name: 'Code-XR: Sign in to Codex', command: 'codex login' }]);
        assert.match(asked[1].detail, /never sees or stores it/);

        assert.equal(await connectors.setUpAgent('rm -rf', deps(true), env), false, 'an unknown id runs nothing');
        assert.equal(ran.length, 1);

        const ready = machine({ env: { PATH: '/usr/bin', OPENAI_API_KEY: 'x' }, executables: ['/usr/bin/codex'] });
        assert.equal(await connectors.setUpAgent('codex', deps(true), ready), false, 'nothing to do when signed in');
        assert.equal(ran.length, 1);
        assert.match(fake.messages.at(-1).message, /Codex is installed and shows a sign-in/);
    });
});

test('#782 the AI AGENTS view shows the Connectors group, its rows and Check again', async () => {
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const connectors = requireOut('features/ai-agents/services/connectorsStatus.js');
            const { AiAgentsSectionProvider } = requireOut('features/ai-agents/views/AiAgentsSectionProvider.js');
            let detections = 0;
            const env = machine({ env: { PATH: '/usr/bin' }, executables: ['/usr/bin/codex'] });
            const provider = new AiAgentsSectionProvider(context, () => {
                detections += 1;
                return connectors.detectConnectors({ ...env, api: {} });
            });
            let refreshed = 0;
            provider.onDidChangeTreeData(() => {
                refreshed += 1;
            });

            const roots = await provider.getChildren();
            const group = roots.find((item) => item.aiAgentsItemType === 'connectors-group');
            assert.ok(group, 'the group is a root row');
            assert.equal(group.label, 'Connectors');
            assert.equal(group.description, '0 connected · 1 needs attention', 'the IDE page\'s summary, word for word');

            const rows = await provider.getChildren(group);
            assert.deepEqual(rows.map((row) => [row.label, row.description, row.command && row.command.command]), [
                ['Claude Code', 'Anthropic · Not installed', 'codeXR.connectors.setUpAgent'],
                ['Codex', 'OpenAI · Needs sign-in · chats synced', 'codeXR.connectors.setUpAgent'],
                ['Gemini CLI', 'Google · Not installed', 'codeXR.connectors.setUpAgent'],
                ['Code-XR MCP server', 'Needs VS Code 1.101 or later', undefined],
                ['Check again', undefined, 'codeXR.connectors.refresh'],
            ]);
            assert.deepEqual(rows[1].command.arguments, ['codex']);
            assert.equal(detections, 1, 'the summary and the rows share one detection');

            connectors.connectorsChanged();
            assert.equal(refreshed, 1, 'Check again refreshes the view');
            await provider.getChildren(group);
            assert.equal(detections, 2, 'and detects again');
        });
    } finally {
        context.cleanup();
    }
});

test('#782 the commands are registered and contributed', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { getConnectorsCommandRegistrations } = requireOut('features/ai-agents/commands/connectorsCommands.js');
        const ids = getConnectorsCommandRegistrations().map((registration) => registration.id);
        assert.deepEqual(ids, ['codeXR.connectors.setUpAgent', 'codeXR.connectors.refresh']);
        const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
        const contributed = new Map(manifest.contributes.commands.map((command) => [command.command, command.title]));
        for (const id of ids) {
            assert.match(contributed.get(id) || '', /^Code-XR: /, `${id} is in contributes.commands`);
        }
    });
});
