const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// #944 / #945: the agent-instructions commands are contributed and registered once.
const ROOT = path.join(__dirname, '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(ROOT, 'src', 'features', 'ai-agents', 'commands', 'agentInstructionsCommands.ts'), 'utf8').replace(/\r\n/g, '\n');

function contributed(id) {
    return manifest.contributes.commands.filter((command) => command.command === id).map((command) => command.title);
}

test('"Code-XR: Show Agent Context Files" is contributed, registered and reads the shared core (#944)', () => {
    assert.deepEqual(contributed('codeXR.agents.showContextFiles'), ['Code-XR: Show Agent Context Files']);
    const register = fs.readFileSync(path.join(ROOT, 'src', 'app', 'commands', 'registerAllCommands.ts'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(register, /\.\.\.getAgentInstructionsCommandRegistrations\(context\),/);
    assert.match(source, /readInstructionFiles\(folder\.uri\.fsPath\)/);
    assert.match(source, /vscode\.window\.showQuickPick\(contextFilePickItems\(report\)/);
});

test('"Code-XR: Draft AGENTS.md with an Agent" is contributed and builds the shared prompt (#945)', () => {
    assert.deepEqual(contributed('codeXR.agents.draftAgentsMd'), ['Code-XR: Draft AGENTS.md with an Agent']);
    assert.match(source, /buildProjectBrief\(await readProjectBriefSources\(root, analysisDir\)\)/);
    assert.match(source, /await deliverDraft\(instructionsDraftPrompt\(\{ file: 'AGENTS.md', exists, brief: projectBriefText\(brief\) \}\)/);
});
