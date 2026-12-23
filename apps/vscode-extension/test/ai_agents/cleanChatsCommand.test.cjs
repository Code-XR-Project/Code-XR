'use strict';

/** #1222: old Claude Code chats deleted from VS Code: counted first, asked, live ones kept, the scene told. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const OLD = '11111111-2222-4333-8444-555555555555';
const LIVE = '22222222-2222-4333-8444-555555555555';

test('it counts, asks, deletes the old ones, keeps the live one and tells the scene', async () => {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-clean-chats-')));
    const root = path.join(base, 'project');
    const claude = path.join(base, 'claude');
    const chats = path.join(claude, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(root);
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = claude;
    const fake = createFakeVscode({ overrides: { workspace: { workspaceFolders: [{ uri: { fsPath: root } }] } } });
    const file = (id) => path.join(chats, `${id}.jsonl`);
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { registerAgentFlowController } = requireOut('core/agent-flow/agentFlowScenes.js');
            const { cleanChats } = requireOut('features/ai-agents/commands/cleanChatsCommand.js');
            const forgotten = [];
            registerAgentFlowController({ service: { root, forgetSources: (ids) => forgotten.push(ids) }, activate() {} });
            let refreshed = 0;
            const run = () => cleanChats(() => { refreshed += 1; });

            await run();
            assert.match(fake.messages.at(-1).message, /There is no old Claude Code chat of project to delete/);

            fs.mkdirSync(chats, { recursive: true });
            for (const id of [OLD, LIVE]) {
                fs.writeFileSync(file(id), `${JSON.stringify({ type: 'user', cwd: root, sessionId: id, uuid: 'u1', timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: 'hello' } })}\n`);
                fs.utimesSync(file(id), new Date('2026-12-01'), new Date('2026-12-01'));
            }
            // Claude Code's own record of a chat that runs: this process.
            fs.mkdirSync(path.join(claude, 'sessions'));
            fs.writeFileSync(path.join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: LIVE, cwd: root, startedAt: Date.now() }));

            await run();
            assert.match(fake.messages.at(-1).message, /^Delete 1 Claude Code chat of project\?$/);
            assert.ok(fs.existsSync(file(OLD)), 'not answered: nothing is deleted');
            assert.equal(refreshed, 0);

            fake.queueAnswer('Delete them');
            await run();
            assert.ok(!fs.existsSync(file(OLD)));
            assert.ok(fs.existsSync(file(LIVE)));
            assert.deepEqual(forgotten, [[`claude-code:${OLD}`]]);
            assert.equal(refreshed, 1);
            assert.match(fake.messages.at(-1).message, /^Deleted 1 Claude Code chat of project\./);
        });
    } finally {
        if (saved === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = saved; }
        fs.rmSync(base, { recursive: true, force: true });
    }
});
