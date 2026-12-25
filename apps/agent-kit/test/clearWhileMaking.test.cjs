'use strict';

/** `/clear` typed while /code-xr still analyses (#1337). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { core, createRuntime } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');
const { startWindow } = require('./helpers/sceneWindow.cjs');

test('#1337 /clear while the scene is being made: the voice and Agent Flow go to the chat that goes on', async (t) => {
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { AgentVoiceMailbox } = core('voice/agentVoiceMailbox.ts');
    const { answerOtherChats, launcherHandler, tellChatGoesOn } = loadTs('mcp/launcherCommand.ts');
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
    assert.deepEqual(['chat-old', 'chat-new'].map((id) => making.runtime.chatNow(id, 0)), ['chat-old', 'chat-old']);
    assert.equal(making.runtime.chatNow('chat-new', Date.now() + 1), 'chat-new', 'open again in another window: what happened before does not count');

    // Another window that waits for the scene is heard while it is made.
    await making.runtime.stopScene();
    const other = await startWindow(making.paths.sceneFile, 'other');
    t.after(() => other.child.kill());
    making.runtime.setAnswerOthers(answerOtherChats({ root: making.root, runtime: making.runtime, voiceMailbox: mailbox }));
    let typed;
    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => {
        typed = other.run('askOwner', { tool: 'run_command', args: { args: '', session: 'chat-p', reply: 'answer', at: Date.now() } });
        await new Promise((resolve) => { setTimeout(resolve, 100); });
        assert.equal(await other.run('askOwner', { tool: 'plugin_event', args: { event: 'goes-on', session: 'chat-q', after: 'chat-p' } }), '{}');
        return works(...args);
    };
    await making.analyze();
    assert.match(JSON.parse(await typed).text, /^Code-XR scene/);
    assert.equal(await mailbox.owner(making.root), 'chat-q');
});
