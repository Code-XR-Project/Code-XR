import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SerialQueue } from '@codexr/core/common/serialTasks';
import { isQuickTunnelUrl, sameShareState, shareIfAgreed, shareInTurn, STOPPED, toSceneShareState } from '../src/main/analysis/sceneShare.ts';

describe('isQuickTunnelUrl', () => {
    it('accepts a Cloudflare quick tunnel', () => {
        assert.equal(isQuickTunnelUrl('https://calm-river-42.trycloudflare.com'), true);
        assert.equal(isQuickTunnelUrl('https://calm-river-42.trycloudflare.com/join?invite=abc'), true);
    });

    for (const value of [
        'http://calm-river-42.trycloudflare.com',
        'https://trycloudflare.com',
        'https://a.b.trycloudflare.com',
        'https://calm.trycloudflare.com.evil.test',
        'https://calm.trycloudflare.com:8443',
        'https://user:pw@calm.trycloudflare.com',
        'javascript:alert(1)',
        'not a url',
        42,
        null,
        `https://${'a'.repeat(2100)}.trycloudflare.com`,
    ]) {
        it(`refuses ${String(value).slice(0, 60)}`, () => {
            assert.equal(isQuickTunnelUrl(value), false);
        });
    }
});

describe('toSceneShareState', () => {
    it('reads nothing as stopped', () => {
        assert.deepEqual(toSceneShareState(undefined), STOPPED);
        assert.deepEqual(toSceneShareState({ status: 'weird' }), STOPPED);
    });

    it('passes a shared state with its public origin only', () => {
        assert.deepEqual(
            toSceneShareState({ status: 'shared', publicUrl: 'https://calm-river-42.trycloudflare.com/', invitationUrl: 'https://calm-river-42.trycloudflare.com/join?invite=x', pendingRequests: 1 }),
            { status: 'shared', publicUrl: 'https://calm-river-42.trycloudflare.com' },
        );
    });

    it('drops a shared state whose URL is not a quick tunnel', () => {
        assert.deepEqual(toSceneShareState({ status: 'shared', publicUrl: 'https://example.com' }), STOPPED);
        assert.deepEqual(toSceneShareState({ status: 'shared' }), STOPPED);
    });

    it('keeps a bounded error message', () => {
        assert.deepEqual(toSceneShareState({ status: 'error', error: 'cloudflared exited' }), { status: 'error', error: 'cloudflared exited' });
        assert.equal(toSceneShareState({ status: 'error', error: 'x'.repeat(2000) }).error?.length, 500);
        assert.equal(toSceneShareState({ status: 'error' }).error, 'The remote connection failed.');
    });

    it('passes starting and stopped through', () => {
        assert.deepEqual(toSceneShareState({ status: 'starting', pendingRequests: 0 }), { status: 'starting' });
        assert.deepEqual(toSceneShareState({ status: 'stopped', pendingRequests: 0 }), { status: 'stopped' });
    });
});

describe('sameShareState', () => {
    it('compares the visible fields', () => {
        assert.equal(sameShareState({ status: 'stopped' }, STOPPED), true);
        assert.equal(sameShareState({ status: 'shared', publicUrl: 'https://a.trycloudflare.com' }, { status: 'shared', publicUrl: 'https://b.trycloudflare.com' }), false);
    });
});

describe('shareIfAgreed', () => {
    it('#1461 opens no link before the person agrees, nor when they do not', async () => {
        const did: string[] = [];
        const answer = (yes: boolean) => async () => { did.push('asked'); return yes; };
        const share = async () => { did.push('shared'); return { status: 'shared', publicUrl: 'https://calm-river-42.trycloudflare.com' }; };
        assert.deepEqual(await shareIfAgreed(answer(false), share), STOPPED);
        assert.deepEqual(did, ['asked']);
        assert.equal((await shareIfAgreed(answer(true), share)).status, 'shared');
        assert.deepEqual(did, ['asked', 'asked', 'shared']);
    });
});

describe('shareInTurn', () => {
    it('#1327 does not open a share whose turn comes after sharing was turned off', async () => {
        const turns = new SerialQueue();
        let analysisReady = (): void => undefined;
        void turns.run(() => new Promise<void>((resolve) => { analysisReady = resolve; }));
        let allowed = true;
        let shared = 0;
        const share = shareInTurn(turns, () => { if (!allowed) { throw new Error('off'); } }, async () => { shared += 1; });
        await new Promise((resolve) => { setImmediate(resolve); });
        allowed = false;
        analysisReady();
        await assert.rejects(share, /off/);
        assert.equal(shared, 0);
    });
});
