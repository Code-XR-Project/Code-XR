/**
 * #1159: the IDE's open chats listen to the scene's voice: announced on the
 * mailbox (newest first), the sentence sent as the person's message, the
 * agent's answer written back; a busy chat keeps it until it is free.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentVoiceMailbox } from '@codexr/core/voice/agentVoiceMailbox';
import { AgentVoiceChats, voiceListenerId } from '../src/main/agentSessions/agentVoiceChats.ts';
import type { VoiceChat, WindowPort } from '../src/main/agentSessions/agentSessionService.ts';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-voice-chats-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const window = { id: 1, isDestroyed: () => false, send: () => undefined } as unknown as WindowPort;

function chat(sessionId: string, label: string, busy = false): VoiceChat {
    return { sessionId, window, root: '/work/demo', label, updatedAt: 0, busy };
}

describe('the IDE chats as voice listeners (#1159)', () => {
    it('announces the open chats in the list\'s order, sends what was said and writes back the answer', async () => {
        const mailbox = new AgentVoiceMailbox(path.join(temp, 'a'));
        let chats = [chat('s-new', 'Claude Code · Parser'), chat('s-old', 'Claude Code · Old')];
        const sent: string[] = [];
        const voice = new AgentVoiceChats({
            mailbox,
            chats: () => chats,
            prompt: async (target, text) => { sent.push(`${target.sessionId}: ${text}`); },
            messages: (sessionId) => [{ text: `Answer of ${sessionId}.`, settled: false }],
        });
        await voice.tick();
        const listeners = await mailbox.listeners('/work/demo');
        assert.deepEqual(listeners.map((listener) => listener.id), [voiceListenerId('s-new'), voiceListenerId('s-old')]);
        assert.equal(listeners[0]?.kind, 'ide-chat');
        assert.equal(listeners[0]?.label, 'Claude Code · Parser');

        assert.equal(await mailbox.post('/work/demo', null, 'hello?', 'en'), null, '#1164: two chats, nobody chosen: no guess');
        const posted = await mailbox.post('/work/demo', voiceListenerId('s-new'), 'why is the parser so complex?', 'en');
        assert.equal(posted?.listener.id, voiceListenerId('s-new'));
        await voice.tick();
        await voice.idle();
        assert.deepEqual(sent, ['s-new: why is the parser so complex?']);
        const reply = await mailbox.lastReply(voiceListenerId('s-new'), 0);
        assert.equal(reply?.text, 'Answer of s-new.');
        assert.equal(reply?.utteranceId, posted?.utterance.id);

        // A chat closed in the IDE leaves the scene.
        chats = [chats[0]!];
        await voice.tick();
        assert.deepEqual((await mailbox.listeners('/work/demo')).map((listener) => listener.id), [voiceListenerId('s-new')]);
        await voice.stop();
        assert.deepEqual(await mailbox.listeners('/work/demo'), []);
    });

    it('keeps a sentence for a chat that is answering and sends it once the chat is free', async () => {
        const mailbox = new AgentVoiceMailbox(path.join(temp, 'b'));
        let busy = true;
        const sent: string[] = [];
        const voice = new AgentVoiceChats({
            mailbox,
            chats: () => [chat('s1', 'Claude Code · Busy', busy)],
            prompt: async (_target, text) => { sent.push(text); },
            messages: () => [{ text: 'Done.', settled: false }],
        });
        await voice.tick();
        await mailbox.post('/work/demo', voiceListenerId('s1'), 'and the tests?', 'en');
        await voice.tick();
        assert.deepEqual(sent, [], 'a running turn is never interrupted');
        busy = false;
        await voice.tick();
        await voice.idle();
        assert.deepEqual(sent, ['and the tests?']);
        await voice.stop();
    });

    it('tells the scene when the chat refused the sentence', async () => {
        const mailbox = new AgentVoiceMailbox(path.join(temp, 'c'));
        const voice = new AgentVoiceChats({
            mailbox,
            chats: () => [chat('s1', 'Claude Code · Elsewhere')],
            prompt: async () => { throw new Error('This chat belongs to /other; open that folder to continue it.'); },
            messages: () => [],
        });
        await voice.tick();
        await mailbox.post('/work/demo', null, 'hello', 'en');
        await voice.tick();
        await voice.idle();
        const reply = await mailbox.lastReply(voiceListenerId('s1'), 0);
        assert.match(reply?.text ?? '', /did not take it: This chat belongs to \/other/);
        await voice.stop();
    });

    it('sends what the agent writes while it works, then the rest as its answer (#1164)', async () => {
        const mailbox = new AgentVoiceMailbox(path.join(temp, 'd'));
        let messages: { text: string; settled: boolean }[] = [];
        let finish: () => void = () => undefined;
        const voice = new AgentVoiceChats({
            mailbox,
            chats: () => [chat('s1', 'Claude Code · Work')],
            prompt: () => new Promise<void>((resolve) => { finish = resolve; }),
            messages: () => messages,
        });
        await voice.tick();
        await mailbox.post('/work/demo', voiceListenerId('s1'), 'simplify the parser', 'en');
        await voice.tick();
        messages = [{ text: 'I will read the parser first.', settled: false }];
        await voice.tick();
        assert.deepEqual(await mailbox.replies(voiceListenerId('s1'), 0), [], 'a message still being written is not sent');
        messages = [{ text: 'I will read the parser first.', settled: true }, { text: 'Now editing it.', settled: true }];
        await voice.tick();
        messages = [...messages, { text: 'Done: the parser is simpler.', settled: false }];
        finish();
        await voice.idle();
        const replies = await mailbox.replies(voiceListenerId('s1'), 0);
        assert.deepEqual(replies.map((reply) => [reply.text, reply.final]), [
            ['I will read the parser first.', false],
            ['Now editing it.', false],
            ['Done: the parser is simpler.', true],
        ]);
        await voice.stop();
    });
});
