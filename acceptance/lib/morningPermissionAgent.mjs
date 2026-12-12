// A scripted ACP coding agent for the `ide-morning-permission-turns` scenario
// (#948, #952), saved in the IDE as a custom agent. No model, no account:
// over stdio it answers initialize, session/new and session/prompt like any
// ACP agent, and the IDE's side (permission card, metric impact, transcript)
// is the real product.
// - A prompt with "permission" reads backend/services/loans.py, then asks
//   permission (ACP session/request_permission) for an Edit whose diff adds a
//   branchy `overdue_fee` function (cyclomatic complexity 14, past the
//   default limit of 10); allowed, it writes the edit and ends the turn.
// - A prompt with "long" works through a dozen steps (thinking, reads, a
//   search, a command, a new file, intermediate messages) over a few seconds
//   and ends with a final message, for the "Worked for" header.
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream } from '@agentclientprotocol/sdk';

const folders = new Map();
let client = null;
let calls = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const OLD_TEXT = 'def overdue_loans(loans, today):\n    """Loans past their due date."""\n';
const FEE_BRANCHES = Array.from({ length: 12 }, (_, i) => `    if days > ${(i + 1) * 5}:\n        return ${(i + 1) * 2}\n`).join('');
export const NEW_TEXT = `def overdue_fee(days, member):\n    """The fee of a loan this many days late."""\n    if not member:\n        return 0\n${FEE_BRANCHES}    return 30\n\n\n${OLD_TEXT}`;

const app = agent({ name: 'acceptance-morning-agent' })
    .onConnect((connection) => {
        client = connection.client;
    })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] }))
    .onRequest(methods.agent.session.new, ({ params }) => {
        const sessionId = `morning-${process.pid}-${folders.size + 1}`;
        folders.set(sessionId, params.cwd);
        return { sessionId };
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
        const cwd = folders.get(params.sessionId) ?? process.cwd();
        const sid = params.sessionId;
        const text = params.prompt.map((block) => (block.type === 'text' ? block.text : '')).join(' ');
        const update = (body) => client.notify(methods.client.session.update, { sessionId: sid, update: body });
        const say = (words) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } });
        const think = (words) => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: words } });
        const step = async (title, kind, locations = [], content = []) => {
            calls += 1;
            const toolCallId = `call-${calls}`;
            await update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress', locations, content });
            await sleep(450);
            await update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
            await sleep(150);
            return toolCallId;
        };
        const loans = path.join(cwd, 'backend', 'services', 'loans.py');

        if (/permission/i.test(text)) {
            await think('The overdue rules belong next to overdue_loans.');
            await step('Read backend/services/loans.py', 'read', [{ path: loans }]);
            calls += 1;
            const toolCallId = `call-${calls}`;
            const diff = [{ type: 'diff', path: loans, oldText: OLD_TEXT, newText: NEW_TEXT }];
            await update({ sessionUpdate: 'tool_call', toolCallId, title: 'Edit backend/services/loans.py', kind: 'edit', status: 'pending', locations: [{ path: loans }], content: diff });
            const answer = await client.request(methods.client.session.requestPermission, {
                sessionId: sid,
                toolCall: { toolCallId, title: 'Edit backend/services/loans.py', kind: 'edit', content: diff, locations: [{ path: loans }] },
                options: [
                    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
                    { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
                ],
            });
            const allowed = answer.outcome.outcome === 'selected' && answer.outcome.optionId !== 'reject';
            if (allowed) {
                fs.writeFileSync(loans, fs.readFileSync(loans, 'utf8').replace(OLD_TEXT, NEW_TEXT));
            }
            await update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' });
            await say(allowed ? 'Added overdue_fee to backend/services/loans.py.' : 'Left loans.py as it was.');
            return { stopReason: answer.outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' };
        }

        // "long": a turn worth folding.
        await think('Start from the services, then the models.');
        await step('Read backend/services/catalog.py', 'read', [{ path: path.join(cwd, 'backend', 'services', 'catalog.py') }]);
        await step('Read backend/services/loans.py', 'read', [{ path: loans }]);
        await step('Search "require_positive"', 'search');
        await say('The validation helpers are shared; I will document them before changing anything.\n\n');
        await step('Read backend/utils/validation.py', 'read', [{ path: path.join(cwd, 'backend', 'utils', 'validation.py') }]);
        await step('Read backend/models/book.py', 'read', [{ path: path.join(cwd, 'backend', 'models', 'book.py') }]);
        await think('A short notes file is enough; no code change needed.');
        const notes = path.join(cwd, 'docs', 'validation-notes.md');
        const body = '# Validation helpers\n\n- `require_text`: non-empty strings.\n- `require_positive`: numbers above zero.\n';
        await step('Write docs/validation-notes.md', 'edit', [{ path: notes }], [{ type: 'diff', path: notes, oldText: null, newText: body }]);
        fs.mkdirSync(path.dirname(notes), { recursive: true });
        fs.writeFileSync(notes, body);
        await step('Run python -m compileall backend', 'execute');
        await step('Read docs/validation-notes.md', 'read', [{ path: notes }]);
        await step('Search "overdue"', 'search');
        await step('Read backend/services/reports.py', 'read', [{ path: path.join(cwd, 'backend', 'services', 'reports.py') }]);
        await step('Read tests/test_demo_failure.py', 'read', [{ path: path.join(cwd, 'tests', 'test_demo_failure.py') }]);
        await say('I documented the two validation helpers in docs/validation-notes.md. Nothing else needed to change: the services already call them before any write.');
        return { stopReason: 'end_turn' };
    });

const connection = app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await connection.closed;
