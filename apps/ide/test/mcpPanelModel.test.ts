// #709 / #710: the MCP panel's decisions (renderer/agents/mcpPanelModel.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { envFromRows, firstLine, focusFallbacks, focusKeyOf, monogramOf, problemText, serverStatus, targetOf, toolCounts } from '../src/renderer/agents/mcpPanelModel.ts';
import { joinArgs } from '../src/shared/argLine.ts';
import type { McpToolView } from '../src/shared/agents.ts';

const tool = (name: string, enabled: boolean): McpToolView => ({ name: `mcp__s__${name}`, toolName: name, title: name, description: '', risk: 'network', enabled });

describe('MCP panel model', () => {
    it('says the status in a word with its tone, Off first', () => {
        assert.deepEqual(serverStatus({ enabled: false, status: 'error' }), { tone: 'idle', key: 'mcp.status.off' });
        assert.deepEqual(serverStatus({ enabled: true, status: 'ready' }), { tone: 'ok', key: 'mcp.status.ready' });
        assert.deepEqual(serverStatus({ enabled: true, status: 'connecting' }), { tone: 'busy', key: 'mcp.status.connecting' });
        assert.deepEqual(serverStatus({ enabled: true, status: 'error' }), { tone: 'crit', key: 'mcp.status.error' });
        assert.deepEqual(serverStatus({ enabled: true, status: 'stopped' }), { tone: 'idle', key: 'mcp.status.stopped' });
    });

    it('counts tools and turned-off tools', () => {
        assert.deepEqual(toolCounts({ tools: [tool('a', true), tool('b', false), tool('c', false)] }), { total: 3, off: 2 });
        assert.deepEqual(toolCounts({ tools: [] }), { total: 0, off: 0 });
    });

    it('draws a monogram from the catalogue or the name', () => {
        assert.equal(monogramOf('Whatever', 'GH'), 'GH');
        assert.equal(monogramOf('Sequential thinking'), 'ST');
        assert.equal(monogramOf('memory'), 'ME');
        assert.equal(monogramOf('my-local_db'), 'ML');
        assert.equal(monogramOf('Ñandú'), 'ÑA');
        assert.equal(monogramOf('---'), 'MC');
    });

    it('keeps the first line of an error, shortened', () => {
        assert.equal(firstLine('\n  boom: missing key\nstack...'), 'boom: missing key');
        assert.equal(firstLine('x'.repeat(300), 20).length, 20);
    });

    it('shows the command line or the URL', () => {
        assert.equal(targetOf({ transport: 'stdio', command: 'npx', args: ['-y', 'a b'], url: '' }, joinArgs), 'npx -y "a b"');
        assert.equal(targetOf({ transport: 'http', command: '', args: [], url: 'https://x/mcp' }, joinArgs), 'https://x/mcp');
    });

    it('turns the variable rows into what the main process stores', () => {
        assert.deepEqual(envFromRows([{ name: ' API_KEY ', value: 'k' }, { name: 'KEPT', value: '' }, { name: 'NEW_EMPTY', value: '' }, { name: '', value: '' }], ['KEPT']), {
            ok: true,
            env: { API_KEY: 'k', KEPT: null, NEW_EMPTY: '' },
        });
        assert.deepEqual(envFromRows([{ name: '9X', value: 'v' }], []), { ok: false, error: 'invalid', name: '9X' });
        assert.deepEqual(envFromRows([{ name: 'A', value: '1' }, { name: 'A', value: '2' }], []), { ok: false, error: 'duplicate', name: 'A' });
        assert.deepEqual(envFromRows([{ name: '', value: 'orphan' }], []), { ok: false, error: 'invalid', name: '' });
    });
    it('words import problems from their code, with the English message only for an unknown code', () => {
        assert.equal(problemText('env-unsafe', 'LD_PRELOAD', 'x'), 'LD_PRELOAD cannot be set: it changes what the command runs.');
        assert.equal(problemText('invalid-entry', 'FOO-BAR', 'x'), '"FOO-BAR" is not valid and is ignored.');
        assert.equal(problemText('invalid-entry', undefined, 'x'), 'This entry cannot be read as a server.');
        assert.equal(problemText('something-new', undefined, 'The English message.'), 'The English message.');
    });

    it('finds a control again after a redraw, or its counterpart, or the card menu', () => {
        const node = { closest: () => ({ getAttribute: () => 'tool:search' }) };
        assert.equal(focusKeyOf(node), 'tool:search');
        assert.equal(focusKeyOf({ closest: () => null }), null);
        assert.deepEqual(focusFallbacks('all-on'), ['all-off', 'more']);
        assert.deepEqual(focusFallbacks('log-close'), ['view-log', 'more']);
        assert.deepEqual(focusFallbacks('switch'), ['more']);
    });
});
