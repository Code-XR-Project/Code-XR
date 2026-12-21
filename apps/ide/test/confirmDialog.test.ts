import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { askConfirm } from '../src/renderer/confirmDialog.ts';

const host = globalThis as { codexr?: unknown };

function withAnswer(answer: () => Promise<unknown>): string[] {
    const asked: string[] = [];
    host.codexr = { app: { confirm: (message: string) => { asked.push(message); return answer(); } } };
    return asked;
}

describe('askConfirm: the renderer waits for the answer (#554)', () => {
    afterEach(() => { delete host.codexr; });

    it('asks the host and resolves with its answer', async () => {
        const asked = withAnswer(() => Promise.resolve(true));
        assert.equal(await askConfirm('Delete it?'), true);
        assert.deepEqual(asked, ['Delete it?']);
        withAnswer(() => Promise.resolve(false));
        assert.equal(await askConfirm('Delete it?'), false);
    });

    it('counts a question that cannot be asked as No', async () => {
        assert.equal(await askConfirm('Delete it?'), false);
        withAnswer(() => Promise.reject(new Error('no window')));
        assert.equal(await askConfirm('Delete it?'), false);
        withAnswer(() => Promise.resolve('Ok'));
        assert.equal(await askConfirm('Delete it?'), false);
    });
});
