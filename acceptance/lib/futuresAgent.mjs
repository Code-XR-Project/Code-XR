// A scripted ACP coding agent for the Alternative futures scenarios (#999,
// #1004, #1006). No model, no account: over stdio it answers initialize,
// session/new and session/prompt like Claude Code's ACP adapter, and the
// IDE's side (one chat per future bound to its worktree, the board, the
// comparison, Adopt) is the real product.
//
// It stands in for `acp:claude`: the scenario installs it where the IDE looks
// for the Claude Code adapter it installed itself
// (`<profile>/agent-packages/node_modules/@agentclientprotocol/claude-agent-acp`),
// see `installAsClaudeCode` below. Nothing in the product changes.
//
// Each future's prompt is the core's `futurePrompt`, which carries the line
// "--- Alternative future <letter>: <label> ---"; the agent reads the letter
// and edits the demo lab's backend/utils/validation.py differently per future:
// - A (Minimal change): one guard clause in normalize_isbn (+1 complexity, 1 file).
// - B (Clean structure): a new module backend/utils/isbn.py and normalize_isbn
//   delegating to it; it returns a string, so tests/test_validation.py (which
//   expects a list) FAILS: the future the suggestion must leave out.
// - C (Defensive and tested): type checks in normalize_isbn and a new test file
//   tests/test_validation_edges.py that passes.
// Every prompt is appended to $FUTURES_AGENT_LOG (JSON lines) when it is set.
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The base text of normalize_isbn in the demo lab (createDemoLab.mjs, deterministic). */
export const BASE_NORMALIZE = 'def normalize_isbn(raw):\n    """Strip separators from an ISBN."""\n    result = []\n';

/** The whole base function, which B replaces. */
export const BASE_NORMALIZE_FUNCTION = `${BASE_NORMALIZE}    if raw and len(str(raw)) > 0:\n        result.append(0)\n    if raw and len(str(raw)) > 1:\n        result.append(1)\n    if raw and len(str(raw)) > 2:\n        result.append(2)\n    return result\n`;

export const EDITS = {
    A: {
        summary: 'Added one guard clause to normalize_isbn: missing input returns an empty list. One file, nothing else touched.',
        apply(root) {
            replaceIn(root, 'backend/utils/validation.py', BASE_NORMALIZE, 'def normalize_isbn(raw):\n    """Strip separators from an ISBN."""\n    if raw is None:\n        return []\n    result = []\n');
            return ['backend/utils/validation.py'];
        },
    },
    B: {
        summary: 'Moved ISBN handling to a new module, backend/utils/isbn.py, and made normalize_isbn delegate to it.',
        apply(root) {
            write(root, 'backend/utils/isbn.py', [
                '"""ISBN helpers, kept apart from the generic validation hub."""',
                '',
                '',
                'def strip_separators(raw):',
                '    """The ISBN without spaces and dashes; empty for missing input."""',
                '    if raw is None:',
                '        return ""',
                '    if not isinstance(raw, str):',
                '        raw = str(raw)',
                '    return raw.replace("-", "").replace(" ", "")',
                '',
                '',
                'def isbn_kind(raw):',
                '    """"isbn10", "isbn13" or "unknown"."""',
                '    digits = strip_separators(raw)',
                '    if len(digits) == 10:',
                '        return "isbn10"',
                '    if len(digits) == 13:',
                '        return "isbn13"',
                '    return "unknown"',
                '',
            ].join('\n'));
            replaceIn(root, 'backend/utils/validation.py', BASE_NORMALIZE_FUNCTION, 'def normalize_isbn(raw):\n    """Strip separators from an ISBN."""\n    from backend.utils.isbn import strip_separators\n    return strip_separators(raw)\n');
            return ['backend/utils/isbn.py', 'backend/utils/validation.py'];
        },
    },
    C: {
        summary: 'normalize_isbn now rejects non-string input and tolerates None; tests/test_validation_edges.py covers both cases.',
        apply(root) {
            replaceIn(root, 'backend/utils/validation.py', BASE_NORMALIZE, 'def normalize_isbn(raw):\n    """Strip separators from an ISBN."""\n    if raw is None:\n        return []\n    if not isinstance(raw, (str, int)):\n        raise TypeError("an ISBN is text or a number")\n    if isinstance(raw, int):\n        raw = str(raw)\n    result = []\n');
            write(root, 'tests/test_validation_edges.py', [
                'import unittest',
                '',
                'from backend.utils.validation import normalize_isbn',
                '',
                '',
                'class NormalizeIsbnEdges(unittest.TestCase):',
                '    def test_none_is_empty(self):',
                '        self.assertEqual(normalize_isbn(None), [])',
                '',
                '    def test_rejects_lists(self):',
                '        with self.assertRaises(TypeError):',
                '            normalize_isbn(["978"])',
                '',
                '',
                'if __name__ == "__main__":',
                '    unittest.main()',
                '',
            ].join('\n'));
            return ['backend/utils/validation.py', 'tests/test_validation_edges.py'];
        },
    },
};

function write(root, rel, text) {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

function replaceIn(root, rel, oldText, newText) {
    const file = path.join(root, ...rel.split('/'));
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(oldText)) { throw new Error(`${rel} does not hold the expected text`); }
    fs.writeFileSync(file, text.replace(oldText, newText));
}

/**
 * Makes this agent the IDE's "installed" Claude Code adapter in `profile`
 * (the folder passed as CODEXR_USER_DATA): the catalog resolves `acp:claude`
 * to the bin of `<profile>/agent-packages/node_modules/@agentclientprotocol/claude-agent-acp`
 * first, and runs it with the IDE's own Node. The bin is a two-line shim that
 * sets the prompt log and imports this file.
 */
export function installAsClaudeCode(profile, logFile) {
    const dir = path.join(profile, 'agent-packages', 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.0.0-acceptance', type: 'module', bin: { 'claude-agent-acp': 'shim.mjs' } }, null, 2));
    const self = fileURLToPath(import.meta.url);
    fs.writeFileSync(path.join(dir, 'shim.mjs'), `process.env.FUTURES_AGENT_LOG = ${JSON.stringify(logFile)};\nawait import(${JSON.stringify(new URL(`file://${self}`).href)});\n`);
    return dir;
}

// Started as the shim's import (the IDE runs the shim) or directly; never when a scenario imports the helpers.
const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isMain = /[\\/]shim\.mjs$/.test(entry) || entry === fileURLToPath(import.meta.url);

if (isMain) {
    const folders = new Map();
    let client = null;
    let calls = 0;
    const log = (entry) => {
        if (process.env.FUTURES_AGENT_LOG) {
            fs.appendFileSync(process.env.FUTURES_AGENT_LOG, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...entry })}\n`);
        }
    };
    const app = agent({ name: 'acceptance-futures-agent' })
        .onConnect((connection) => {
            client = connection.client;
        })
        .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
        .onRequest(methods.agent.session.new, ({ params }) => {
            const sessionId = `futures-${process.pid}-${folders.size + 1}`;
            folders.set(sessionId, params.cwd);
            log({ kind: 'session', sessionId, cwd: params.cwd });
            return { sessionId };
        })
        .onRequest(methods.agent.session.prompt, async ({ params }) => {
            const cwd = folders.get(params.sessionId) ?? process.cwd();
            const sid = params.sessionId;
            const text = params.prompt.map((block) => (block.type === 'text' ? block.text : '')).join(' ');
            const match = /--- Alternative future ([A-D]): (.+?) ---/.exec(text);
            log({ kind: 'prompt', sessionId: sid, cwd, letter: match?.[1] ?? null, label: match?.[2] ?? null, text });
            const update = (body) => client.notify(methods.client.session.update, { sessionId: sid, update: body });
            const say = (words) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } });
            const step = async (title, kind, locations = []) => {
                calls += 1;
                const toolCallId = `call-${calls}`;
                await update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress', locations });
                await sleep(700);
                await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
                return toolCallId;
            };
            const edit = match ? EDITS[match[1]] : null;
            if (!edit) {
                await say('This scripted agent only works on alternative futures A, B and C.');
                return { stopReason: 'end_turn' };
            }
            const letter = match[1];
            await step('Read backend/utils/validation.py', 'read', [{ path: path.join(cwd, 'backend', 'utils', 'validation.py') }]);
            await step('Read tests/test_validation.py', 'read', [{ path: path.join(cwd, 'tests', 'test_validation.py') }]);
            // The futures finish at different times, as real agents do.
            await sleep({ A: 400, B: 1600, C: 2800 }[letter]);
            const files = edit.apply(cwd);
            for (const file of files) {
                await step(`Edit ${file}`, 'edit', [{ path: path.join(cwd, ...file.split('/')) }]);
            }
            log({ kind: 'edited', sessionId: sid, letter, files });
            await say(`Future ${letter} (${match[2]}): ${edit.summary}`);
            return { stopReason: 'end_turn' };
        });
    const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
    await connection.closed;
}
