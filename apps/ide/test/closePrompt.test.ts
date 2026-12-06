import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { askToClose, closePrompt } from '../src/main/closePrompt.ts';

describe('close prompt', () => {
    it('names how many files are unsaved', () => {
        assert.match(closePrompt(1).options.message, /changes to 1 file before/);
        assert.match(closePrompt(3).options.message, /changes to 3 files before/);
    });

    it('maps every button to a choice, saving by default and cancelling on Escape', () => {
        const { options, choices } = closePrompt(2);
        assert.equal(options.buttons.length, choices.length);
        assert.equal(choices[options.defaultId], 'save');
        assert.equal(choices[options.cancelId], 'cancel');
        assert.deepEqual([...choices].sort(), ['cancel', 'discard', 'save']);
    });
});

describe('asking to close (O31, #534)', () => {
    const fails = (): Promise<{ response: number }> => Promise.reject(new Error('no dialog'));
    const answers = (response: number) => (): Promise<{ response: number }> => Promise.resolve({ response });

    it('answers the button pressed on the window, without the fallback', async () => {
        const errors: string[] = [];
        let standaloneShown = false;
        const choice = await askToClose(closePrompt(1), answers(0), () => {
            standaloneShown = true;
            return Promise.resolve({ response: 1 });
        }, (message) => errors.push(message));
        assert.equal(choice, 'save');
        assert.equal(standaloneShown, false);
        assert.deepEqual(errors, []);
    });

    it('asks again with a standalone dialog when the window prompt fails', async () => {
        const errors: string[] = [];
        assert.equal(await askToClose(closePrompt(2), fails, answers(2), (message) => errors.push(message)), 'cancel');
        assert.equal(errors.length, 1);
    });

    it('keeps the window open when no prompt can be shown, so unsaved work is never dropped silently', async () => {
        const errors: string[] = [];
        assert.equal(await askToClose(closePrompt(2), fails, fails, (message) => errors.push(message)), 'cancel');
        assert.equal(errors.length, 2);
    });

    it('treats an unknown answer as cancel', async () => {
        assert.equal(await askToClose(closePrompt(1), answers(9), fails, () => undefined), 'cancel');
    });
});
