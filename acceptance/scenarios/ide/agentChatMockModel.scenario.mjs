// The acceptance fixture of the agent chats: a local OpenAI-compatible mock
// model (fixtures/mockModel.mjs) added through "Add local model", a new chat
// with it, a prompt, and a scripted turn that reads a file, edits it (the
// person allows it) and runs a command. Everything but the model's answers is
// the IDE's own: the local agent, its tool loop, the permission prompt, the
// transcript. It proves the fixture the other agentChat* scenarios build on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { answerPermission, ideWithMockModel, newChat, sendPrompt, transcript, waitForAssistant } from '../../lib/agentchatHelpers.mjs';

const FILE = 'backend/utils/dates.py';

export default {
    id: 'ide-agent-chat-mock-model',
    title: 'IDE: a local model chat reads, edits and runs commands in the project (mock OpenAI-compatible server)',
    layer: 'ide',
    issues: [],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, project, agentRef } = await ideWithMockModel(context, { key: 'agentchat:mock-model' });

        await evidence.check('"Add local model" with the mock server: the model is offered next to New chat', async () => {
            assert.match(agentRef, /^acp:local-[a-f0-9]{8}$/);
            assert.ok(mock.requests.some((entry) => entry.method === 'GET' && entry.path === '/v1/models'), 'List models asked the server');
            return agentRef;
        });

        const original = fs.readFileSync(path.join(project.root, FILE), 'utf8');
        const oldLine = original.split('\n')[0];
        const newLine = '"""Date helpers (edited through the mock model)."""';
        mock.push(
            { text: 'Let me read the file first.', toolCalls: [{ name: 'read_file', arguments: { path: FILE } }] },
            { toolCalls: [{ name: 'edit_file', arguments: { path: FILE, old_string: oldLine, new_string: newLine } }] },
            { toolCalls: [{ name: 'run_command', arguments: { command: `echo mock-command-ran && head -1 ${FILE}` } }] },
            { text: 'Done: I **updated** the module docstring and checked it with a command.' },
        );
        await newChat(ide, agentRef);
        await sendPrompt(ide, 'Update the docstring of backend/utils/dates.py');
        await answerPermission(ide);
        await answerPermission(ide);
        await evidence.check('The scripted reply streams into the chat', () => waitForAssistant(ide, /Done: I updated the module docstring/));

        const items = await transcript(ide);
        await evidence.check('The transcript shows the read, the edit (with its diff) and the command (with its output), each done', () => {
            const tools = items.filter((item) => item.kind === 'af-tool');
            assert.deepEqual(tools.map((tool) => tool.toolKind), ['read', 'edit', 'execute']);
            assert.ok(tools.every((tool) => tool.status === 'completed'), JSON.stringify(tools));
            assert.match(tools[1].text, /\+ """Date helpers \(edited through the mock model\)\."""/);
            assert.match(tools[2].text, /mock-command-ran/);
            return tools.map((tool) => tool.text.split('\n')[0]);
        });
        await evidence.check('The edit is on disk', () => {
            const now = fs.readFileSync(path.join(project.root, FILE), 'utf8');
            assert.equal(now.split('\n')[0], newLine);
            assert.equal(now.split('\n').slice(1).join('\n'), original.split('\n').slice(1).join('\n'));
        });
        await evidence.check('The mock recorded the agent loop: 4 streamed requests with the 7 workspace tools, the tool results fed back', () => {
            const chats = mock.chats();
            assert.equal(chats.length, 4);
            assert.ok(chats.every((body) => body.stream === true));
            const tools = chats[0].tools.map((tool) => tool.function.name);
            for (const name of ['read_file', 'list_directory', 'find_files', 'search_text', 'write_file', 'edit_file', 'run_command']) { assert.ok(tools.includes(name), name); }
            const results = chats[3].messages.filter((message) => message.role === 'tool').map((message) => message.content);
            assert.match(results[0], /Date helpers\./);
            assert.match(results[2], /Exit code: 0[\s\S]*mock-command-ran/);
            return { requests: chats.length, tools };
        });
        await ide.exec(() => { document.querySelector('[data-testid="af-transcript"]').scrollTop = 1e6; return true; });
        await evidence.shot(ide.page(), 'mock-model-chat', 'A chat with the mock local model: the edit diff, the command output and the final reply');
    },
};
