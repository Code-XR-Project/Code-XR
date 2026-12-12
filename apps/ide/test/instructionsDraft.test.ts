import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { instructionsDraft, isInstructionsFileName } from '../src/main/agentSessions/instructionsDraft.ts';
import { draftAction, draftAgentsFor } from '../src/renderer/agentFirst/instructionsModel.ts';

describe('#945 draft AGENTS.md / CLAUDE.md with the agent', () => {
    it('offers Draft for a missing file, Improve for an existing one, and nothing for the other instruction files', () => {
        assert.deepEqual(draftAction({ path: 'AGENTS.md', exists: false }), { file: 'AGENTS.md', kind: 'draft' });
        assert.deepEqual(draftAction({ path: 'CLAUDE.md', exists: true }), { file: 'CLAUDE.md', kind: 'improve' });
        assert.equal(draftAction({ path: 'GEMINI.md', exists: false }), null);
        assert.equal(draftAction({ path: '.github/copilot-instructions.md', exists: true }), null);
    });

    it('drafts AGENTS.md with any installed ACP agent, CLAUDE.md with Claude Code only', () => {
        const agents = [
            { ref: 'acp:claude', kind: 'acp', availability: 'ready', preset: 'claude' },
            { ref: 'acp:codex', kind: 'acp', availability: 'available', preset: 'codex' },
            { ref: 'acp:gemini', kind: 'acp', availability: 'missing', preset: 'gemini' },
            { ref: 'acp:custom', kind: 'acp', availability: 'available' },
            { ref: 'builtin:local', kind: 'builtin', availability: 'ready' },
        ];
        assert.deepEqual(draftAgentsFor('AGENTS.md', agents).map((agent) => agent.ref), ['acp:claude', 'acp:codex', 'acp:custom']);
        assert.deepEqual(draftAgentsFor('CLAUDE.md', agents).map((agent) => agent.ref), ['acp:claude']);
    });

    it('builds the message in main from the folder and its manifests, and refuses other file names', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-draft-'));
        try {
            fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } }));
            fs.mkdirSync(path.join(root, 'test'));
            const agents = await instructionsDraft(root, null, 'AGENTS.md');
            assert.equal(agents.exists, false);
            assert.equal(agents.analysed, false);
            assert.match(agents.text, /^Write AGENTS\.md at the root of this project/u);
            assert.match(agents.text, /## Code-XR brief: codexr-draft-/u);
            assert.match(agents.text, /- npm run build {2}# tsc \(package\.json\)/u);
            assert.match(agents.text, /- test\//u);
            fs.writeFileSync(path.join(root, 'AGENTS.md'), '# AGENTS.md\n');
            const claude = await instructionsDraft(root, null, 'CLAUDE.md');
            assert.match(claude.text, /start CLAUDE\.md with a line `@AGENTS\.md`/u);
            assert.equal((await instructionsDraft(root, null, 'AGENTS.md')).exists, true);
            await assert.rejects(instructionsDraft(root, null, '../x.md'), /Only AGENTS\.md and CLAUDE\.md/u);
            assert.equal(isInstructionsFileName('GEMINI.md'), false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
