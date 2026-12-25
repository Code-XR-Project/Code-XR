'use strict';

/** `/clear` typed while /code-xr still analyses (#1337). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { core, createRuntime } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

test('#1337 /clear while the scene is being made: the voice and Agent Flow go to the chat that goes on', async (t) => {
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { AgentVoiceMailbox } = core('voice/agentVoiceMailbox.ts');
    const { launcherHandler, tellChatGoesOn } = loadTs('mcp/launcherCommand.ts');
    const making = await createRuntime();
    t.after(making.close);
    fs.mkdirSync(path.join(making.root, '.git'));
    const mailbox = new AgentVoiceMailbox(path.join(making.root, '..', 'voice'));
    const works = AnalysisOrchestrator.orchestrateAnalysis;
    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => {
        await tellChatGoesOn(making.runtime, 'chat-old', 'chat-new');
        return works(...args);
    };
    const waited = t.mock.method(making.runtime, 'followWhenStarted', () => {});
    await launcherHandler({ root: making.root, runtime: making.runtime, voiceMailbox: mailbox }).call({ args: '', session: 'chat-old' });
    assert.equal(await mailbox.owner(making.root), 'chat-new');
    assert.deepEqual(waited.mock.calls.map((call) => call.arguments), [['chat-new']]);
    // And back again with /resume.
    await tellChatGoesOn(making.runtime, 'chat-new', 'chat-old');
    assert.deepEqual(['chat-old', 'chat-new'].map((id) => making.runtime.chatNow(id)), ['chat-old', 'chat-old']);
});
