import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { bundledClaudeBinary, findIdeClaude, interpretInIde } from '../src/main/core/ideAiInterpreter.ts';
import { VOICE_SYSTEM_PROMPT, buildVoiceInterpretPrompt, parseVoiceInterpretRequest, voiceAnswerSchema } from '@codexr/core/voice/voiceIntentCatalogue';

// #682: free-language scene commands in the IDE. The request, the prompt and
// the Claude Code call are the shared core's; the IDE only finds Claude Code.

const PACKAGES = path.join('/home/me/.config/code-xr-ide', 'agent-packages');

function disk(files: readonly string[]): { isFile: (file: string) => boolean; listDir: (dir: string) => readonly string[] } {
    return {
        isFile: (file) => files.includes(file),
        listDir: (dir) => [...new Set(files.filter((file) => path.dirname(path.dirname(file)) === dir).map((file) => path.basename(path.dirname(file))))],
    };
}

describe('finding Claude Code in the IDE (#682)', () => {
    it('finds the Agent SDK binary the IDE installed for its chat, hoisted or nested', () => {
        const hoisted = path.join(PACKAGES, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64', 'claude');
        assert.equal(bundledClaudeBinary({ env: {}, platform: 'linux', arch: 'x64', packagesDir: PACKAGES, ...disk([hoisted]) }), hoisted);
        const nested = path.join(PACKAGES, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64-musl', 'claude');
        assert.equal(bundledClaudeBinary({ env: {}, platform: 'linux', arch: 'x64', packagesDir: PACKAGES, ...disk([nested]) }), nested);
        const windows = path.join(PACKAGES, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-win32-x64', 'claude.exe');
        assert.equal(bundledClaudeBinary({ env: {}, platform: 'win32', arch: 'x64', packagesDir: PACKAGES, ...disk([windows]) }), windows);
        assert.equal(bundledClaudeBinary({ env: {}, platform: 'linux', arch: 'arm64', packagesDir: PACKAGES, ...disk([hoisted]) }), null, 'another architecture does not count');
        assert.equal(bundledClaudeBinary({ env: {}, platform: 'linux', arch: 'x64', packagesDir: undefined }), null);
        assert.deepEqual(findIdeClaude({ env: { PATH: '/nonexistent' }, platform: 'linux', arch: 'x64', packagesDir: PACKAGES, ...disk([hoisted]) }), { command: hoisted });
    });

    it('says plainly when there is no Claude Code, and runs the one it found', async () => {
        const request = { system: VOICE_SYSTEM_PROMPT, prompt: 'P', schema: voiceAnswerSchema(), timeoutMs: 1000 };
        const none = await interpretInIde(request, { env: { PATH: '/nonexistent' }, platform: 'linux', arch: 'x64', packagesDir: undefined });
        assert.equal(none.ok, false);
        assert.equal(none.ok ? '' : none.reason, 'unavailable');
        const hoisted = path.join(PACKAGES, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64', 'claude');
        const seen: string[] = [];
        const answer = await interpretInIde(request, { env: { PATH: '/nonexistent' }, platform: 'linux', arch: 'x64', packagesDir: PACKAGES, ...disk([hoisted]) }, async (launch) => {
            seen.push(launch.command);
            return { ok: true, text: '{"actions":[],"reply":""}', provider: 'claude-code' };
        });
        assert.equal(answer.ok, true);
        assert.deepEqual(seen, [hoisted]);
    });

    it('the prompt the IDE sends carries the command and the file names, never contents', () => {
        const request = parseVoiceInterpretRequest({ requestId: 'vi-1', utterance: 'enséñame lo que más cambia', lang: 'es', mode: 'forecast', files: ['src/a.ts'], contents: 'secret' });
        assert.ok(request);
        const prompt = buildVoiceInterpretPrompt(request);
        assert.match(prompt, /Reply language: Spanish/);
        assert.ok(prompt.includes('src/a.ts'));
        assert.ok(!prompt.includes('secret'));
    });
});
