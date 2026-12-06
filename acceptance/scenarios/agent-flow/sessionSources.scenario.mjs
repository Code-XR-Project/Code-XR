// #321: Code-XR finds the agent sessions of the analysed folder wherever they
// were started (Claude Code transcripts, Codex rollouts, live sessions a host
// registers), lists them live first then newest first with their first prompt,
// follows a running one by its appended lines, and draws a Codex session.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { saveDataset } from '../../lib/agentFlowReplay.mjs';
import { SceneDriver } from '../../lib/scenePage.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonl = (lines) => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;

/** A Claude Code transcript in the shape Claude Code writes (`projects/<encoded cwd>/<session>.jsonl`). */
function claudeTranscript(configDir, encode, cwd, sessionId, prompt, { ageMs = 0, tools = [] } = {}) {
    const dir = path.join(configDir, 'projects', encode(path.resolve(cwd)));
    fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - ageMs).toISOString();
    const lines = [
        { type: 'user', sessionId, cwd, timestamp: at, message: { role: 'user', content: prompt } },
        ...tools.map((tool) => ({ type: 'assistant', sessionId, cwd, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', ...tool }] } })),
    ];
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, jsonl(lines));
    const time = new Date(Date.now() - ageMs);
    fs.utimesSync(file, time, time);
    return file;
}

/** A Codex rollout (`sessions/YYYY/MM/DD/rollout-<date>-<session>.jsonl`), current envelope format. */
function codexRollout(codexHome, cwd, ageMs) {
    const day = path.join(codexHome, 'sessions', '2026', '12', '06');
    fs.mkdirSync(day, { recursive: true });
    const ts = new Date(Date.now() - ageMs).toISOString();
    const item = (payload) => ({ timestamp: ts, type: 'response_item', payload });
    const shell = (id, command) => item({ type: 'function_call', name: 'shell', call_id: id, arguments: JSON.stringify({ command: ['bash', '-lc', command] }) });
    const output = (id, text, code = 0) => item({ type: 'function_call_output', call_id: id, output: JSON.stringify({ output: text, metadata: { exit_code: code } }) });
    const lines = [
        { timestamp: ts, type: 'session_meta', payload: { id: 'cx-5d1e', cwd } },
        item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>x</cwd>\n</environment_context>' }] }),
        item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Validate e-mail addresses in the loans service' }] }),
        shell('c1', 'cat backend/services/loans.py'), output('c1', 'def lend(...)'),
        shell('c2', 'rg -l "is_valid_email" backend'), output('c2', 'backend/utils/validation.py\nbackend/api/routes.py\n'),
        shell('c3', "sed -n '1,40p' backend/utils/validation.py"), output('c3', '...'),
        item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'c4', input: '*** Begin Patch\n*** Update File: backend/services/loans.py\n@@\n+from backend.utils.validation import is_valid_email\n*** Add File: backend/services/emails.py\n+def check(address):\n+    return address\n*** Delete File: legacy/isbn.c\n*** End Patch' }),
        item({ type: 'custom_tool_call_output', call_id: 'c4', output: 'Success. Updated the following files:\nM backend/services/loans.py' }),
        shell('c5', 'python tools/run_tests.py'), output('c5', 'FAILED (failures=1)', 1),
        { timestamp: ts, type: 'event_msg', payload: { type: 'task_complete' } },
    ];
    const file = path.join(day, 'rollout-2026-12-06T14-00-00-cx-5d1e.jsonl');
    fs.writeFileSync(file, jsonl(lines));
    const time = new Date(Date.now() - ageMs);
    fs.utimesSync(file, time, time);
    return file;
}

/** The newest real Claude Code transcript on this machine, if any (this container's own session, for instance). */
function realTranscript() {
    const projects = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects');
    try {
        return fs.readdirSync(projects).flatMap((dir) => {
            try { return fs.readdirSync(path.join(projects, dir)).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(projects, dir, n)); } catch { return []; }
        }).map((file) => ({ file, mtime: fs.statSync(file).mtimeMs })).sort((a, b) => b.mtime - a.mtime)[0]?.file ?? null;
    } catch { return null; }
}

export default {
    id: 'agent-flow-session-sources',
    title: 'Agent Flow: the sessions of the analysed folder (Claude Code, Codex, live) are found, listed and followed',
    layer: 'agent-flow',
    issues: [321],
    manual: [
        { name: 'A real Codex CLI session appears in the list and plays', why: 'no Codex account here: the rollout is written in the format the parser reads (session_meta / response_item envelopes); a person must confirm it matches what Codex writes today', issues: [321] },
    ],
    async run({ evidence }) {
        const issues = { issues: [321] };
        const [sources, transcript, service, metrics] = await Promise.all([
            import('@codexr/core/agent-flow/agentTraceSources'),
            import('@codexr/core/agent-flow/claudeCodeTranscript'),
            import('@codexr/core/agent-flow/agentFlowService'),
            import('@codexr/core/metrics/functionMetrics'),
        ]);
        const project = new DemoProject(scratchDir('session-sources'));
        const home = path.join(project.base, 'home');
        const configDir = path.join(home, '.claude');
        const codexHome = path.join(home, '.codex');
        const discovery = { home, claudeConfigDir: configDir, codexHome };
        const encode = transcript.encodeClaudeProjectDir;

        const older = claudeTranscript(configDir, encode, project.root, 'aaaa1111-0000-4000-8000-000000000321', 'Fix the ISBN check', { ageMs: 60 * 60 * 1000 });
        const longPrompt = 'Explain how the reports service builds every section and why section three is empty sometimes';
        const inner = claudeTranscript(configDir, encode, project.abs('backend'), 'bbbb2222-0000-4000-8000-000000000321', longPrompt,
            { tools: [{ id: 'toolu_r1', name: 'Read', input: { file_path: project.abs('backend/services/reports.py') } }] });
        // A sibling folder whose encoded name starts with the project's (`demo-lab-other`): not this project.
        const sibling = `${project.root}-other`;
        fs.mkdirSync(sibling, { recursive: true });
        claudeTranscript(configDir, encode, sibling, 'cccc3333-0000-4000-8000-000000000321', 'Unrelated project');
        codexRollout(codexHome, project.root, 2 * 60 * 60 * 1000);
        const live = new sources.PushAgentTraceSource('ide-chat:acceptance-321', 'ide-acp', 'Claude Code (IDE)', 'Live chat in the IDE');
        live.setLive(true);
        const unregister = sources.registerLiveAgentTraceSource(project.root, live);

        const listed = sources.listAgentTraceSources(project.root, discovery).map(sources.summarizeSource);
        const ids = listed.map((s) => s.id);
        await evidence.check('Claude Code transcripts of the folder and of a folder inside it are listed; one of a sibling folder is not', () => {
            assert.ok(ids.includes('claude-code:aaaa1111-0000-4000-8000-000000000321'));
            assert.ok(ids.includes('claude-code:bbbb2222-0000-4000-8000-000000000321'), 'cwd backend/ is inside the analysed folder');
            assert.ok(!ids.includes('claude-code:cccc3333-0000-4000-8000-000000000321'), 'the sibling folder shares the encoded prefix only');
            return ids;
        }, issues);
        await evidence.check('Each is labelled with its first prompt (long ones shortened to 60 characters)', () => {
            const byId = Object.fromEntries(listed.map((s) => [s.id, s.label]));
            assert.equal(byId['claude-code:aaaa1111-0000-4000-8000-000000000321'], 'Fix the ISBN check');
            assert.equal(byId['claude-code:bbbb2222-0000-4000-8000-000000000321'], `${longPrompt.slice(0, 57)}...`);
            assert.equal(byId['codex:rollout-2026-12-06T14-00-00-cx-5d1e'], 'Validate e-mail addresses in the loans service');
            return byId;
        }, issues);
        await evidence.check('The Codex rollout of the folder is listed', () => {
            assert.ok(ids.includes('codex:rollout-2026-12-06T14-00-00-cx-5d1e'));
        }, issues);
        await evidence.check('Order: the live session the host registered first, then newest first (inner 0 min, ISBN 1 h, Codex 2 h)', () => {
            assert.deepEqual(ids, ['ide-chat:acceptance-321', 'claude-code:bbbb2222-0000-4000-8000-000000000321', 'claude-code:aaaa1111-0000-4000-8000-000000000321', 'codex:rollout-2026-12-06T14-00-00-cx-5d1e']);
            return ids;
        }, issues);
        await evidence.check('A transcript written in the last 3 minutes is LIVE; one an hour old is not', () => {
            const byId = Object.fromEntries(listed.map((s) => [s.id, s.live]));
            assert.equal(byId['claude-code:bbbb2222-0000-4000-8000-000000000321'], true);
            assert.equal(byId['claude-code:aaaa1111-0000-4000-8000-000000000321'], false);
            assert.equal(byId['codex:rollout-2026-12-06T14-00-00-cx-5d1e'], false);
            return byId;
        }, issues);

        // Follow the running transcript: the agent appends a line, the source delivers only that.
        const source = sources.discoverClaudeCodeSessions(project.root, discovery).find((s) => s.id.endsWith('bbbb2222-0000-4000-8000-000000000321'));
        const batches = [];
        const stop = source.follow((events) => batches.push(events));
        const sizeBefore = fs.statSync(inner).size;
        fs.appendFileSync(inner, jsonl([{ type: 'assistant', sessionId: 'bbbb2222-0000-4000-8000-000000000321', cwd: project.abs('backend'), timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_g1', name: 'Grep', input: { pattern: 'report_section_3' } }] } }]));
        await sleep(2000);
        stop();
        await evidence.check('A running transcript is followed: an appended line arrives as a new batch with only the new step (polling, no re-read)', () => {
            assert.ok(batches.length >= 2, `${batches.length} batches`);
            const first = batches[0].filter((e) => e.type === 'step').map((e) => e.tool);
            const rest = batches.slice(1).flat().filter((e) => e.type === 'step').map((e) => e.tool);
            assert.deepEqual(first, ['Read']);
            assert.deepEqual(rest, ['Grep']);
            return { sizeBefore, sizeAfter: fs.statSync(inner).size, firstBatch: first, appended: rest };
        }, issues);

        // The Codex session drawn in the scene.
        project.analyse();
        const flow = new service.AgentFlowService({
            root: project.root, staticRoot: project.staticRoot, discovery, throttleMs: 5,
            functions: async (paths) => metrics.parseFunctionMetrics(project.functions(paths)).map((f) => ({ path: f.path, functions: f.functions.map((fn) => ({ name: fn.name, lineStart: fn.lineStart, lineEnd: fn.lineEnd })) })),
        });
        flow.open('codex:rollout-2026-12-06T14-00-00-cx-5d1e');
        await sleep(300);
        await flow.functionsSettled();
        const dataset = flow.rebuildNow();
        const pathOf = (i) => dataset.files[i].path;
        await evidence.check('Codex shell commands are classified (cat and sed -n read, rg searches) and the test run is a failed execute', () => {
            const kinds = dataset.steps.map((s) => `${s.kind}${s.status === 'failed' ? ' (failed)' : ''}: ${s.files.map(pathOf).join(', ')}`);
            assert.deepEqual(dataset.steps.map((s) => s.kind), ['read', 'search', 'read', 'write', 'execute']);
            assert.deepEqual(dataset.steps[1].files.map(pathOf).sort(), ['backend/api/routes.py', 'backend/utils/validation.py']);
            assert.equal(dataset.steps[4].status, 'failed');
            return kinds;
        }, issues);
        await evidence.check('apply_patch headers name the edited, created and deleted files', () => {
            const write = dataset.steps[3];
            const files = write.files.map(pathOf).sort();
            assert.ok(files.includes('backend/services/loans.py'), 'Update File');
            assert.ok(files.includes('backend/services/emails.py'), 'Add File');
            const created = dataset.files.find((f) => f.path === 'backend/services/emails.py');
            assert.ok(created?.created, 'the added file is a new building');
            assert.deepEqual((write.deleted ?? []).map(pathOf), ['legacy/isbn.c'], 'Delete File');
            assert.equal(dataset.files.find((f) => f.path === 'legacy/isbn.c')?.deleted, true);
            return { files, created: write.created.map(pathOf), deleted: write.deleted.map(pathOf) };
        }, issues);

        const datasetFile = path.join(project.base, 'scene', 'codex.json');
        saveDataset(dataset, datasetFile);
        const scene = await SceneDriver.open({
            datasetFile,
            sources: listed,
        });
        try {
            await scene.seek(dataset.steps.length - 1);
            await evidence.shot(scene.page, 'codex-session-in-the-city', 'The Codex session drawn in the city: the patched loans service, the new emails.py and the red test tower', issues);
            await scene.page.evaluate(() => window.CodeXRAgentFlowHarness.camera('panel'));
            await sleep(800);
            await evidence.shot(scene.page, 'session-list', "The scene's session list: the live IDE chat first (LIVE), then the transcripts newest first with their first prompts, the Codex session last", issues);
        } finally {
            await scene.close();
        }

        const real = realTranscript();
        if (real) {
            const parser = new transcript.ClaudeCodeTranscriptParser();
            const head = fs.readFileSync(real, 'utf8').slice(0, 4 * 1024 * 1024).split('\n');
            const events = head.flatMap((line) => parser.pushLine(line));
            await evidence.check('A real Claude Code transcript written by Claude Code on this machine parses: cwd, turns and tool steps (content not recorded)', () => {
                const steps = events.filter((e) => e.type === 'step').length;
                const turns = events.filter((e) => e.type === 'turn-start').length;
                assert.ok(parser.cwd, 'cwd recorded');
                assert.ok(turns >= 1 && steps >= 10, `${turns} turns, ${steps} steps`);
                return { turns, steps, tools: [...new Set(events.filter((e) => e.type === 'step').map((e) => e.tool))].sort() };
            }, issues);
        } else {
            evidence.needsHuman('A real Claude Code transcript parses', 'no real Claude Code transcript on this machine', issues);
        }
        await evidence.check('Nothing is uploaded: the session-source code opens no network connection (no http/https/net/fetch in agent-flow core)', () => {
            const dir = path.join(REPO_ROOT, 'apps/vscode-extension/src/core/agent-flow');
            const offenders = ['agentTraceSources.ts', 'claudeCodeTranscript.ts', 'codexRollout.ts', 'shellCommandClassifier.ts']
                .filter((file) => /from ['"](node:)?(https?|net|tls|dgram)['"]|\bfetch\(|XMLHttpRequest|WebSocket/.test(fs.readFileSync(path.join(dir, file), 'utf8')));
            assert.deepEqual(offenders, []);
        }, issues);
        unregister();
        flow.dispose();
    },
};
