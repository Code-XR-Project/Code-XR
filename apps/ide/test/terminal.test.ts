import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { terminalEnvironment } from '../src/main/terminal/pty.ts';

describe('terminalEnvironment', () => {
    it('drops the sidecar\'s Node options and announces the terminal', () => {
        const env = terminalEnvironment({ HOME: '/home/ada', node_options: '--inspect', EMPTY: undefined });
        assert.deepEqual(env, { HOME: '/home/ada', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'codexr' });
    });
});
