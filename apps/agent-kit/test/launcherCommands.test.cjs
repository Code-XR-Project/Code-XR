'use strict';

/**
 * The /code-xr commands of #1148, over a stand-in for the runtime: what each
 * prints, what it asks first, and that nothing but the pointing note is ever
 * handed to Claude. And their pure parts: the chat's last turn read from its
 * transcript, the tables, the file a person means, the network addresses.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');

const { createLauncher, exportDestination } = loadTs('mcp/launcherCommand.ts');
const { COMMANDS, hotspotsText, matchFile, metricsText, turnText } = loadTs('mcp/launcherReports.ts');
const { DEFAULT_KIT_SETTINGS } = loadTs('settings/kitSettings.ts');
const { readLastTurn } = loadTs('../../vscode-extension/src/core/server/analysis/lastTurn.ts');
const { lanAddresses } = loadTs('../../vscode-extension/src/core/server/lanAddress.ts');

const ROOT = path.resolve('/work/shop');
const file = (relativePath, maxComplexity, recentCommits = 0) => ({ relativePath, language: 'Python', maxComplexity, recentCommits, codeLines: 10, commentLines: 1, totalLines: 12, functionCount: 2, cyclomaticComplexityNumber: 1.5, averageMaintainabilityIndex: 70, minMaintainabilityIndex: 60 });
const RECORDS = [file('src/api.py', 9, 1), file('lib/api.py', 3), file('src/cart.py', 4, 6)];
const SCENE = { url: 'http://127.0.0.1:3000', target: ROOT, files: 3, pid: 7, startedAt: '2026-12-21T10:00:00.000Z' };
const HEADSET = { certificate: 'generated', named: [], url: 'https://192.168.1.20:3000/k7m2qxab', others: [{ name: 'vEthernet (WSL)', address: '172.20.0.1', url: 'https://172.20.0.1:3000/k7m2qxab' }] };

/** Records what the launcher asks of the runtime. */
function launcher(overrides = {}, root = ROOT) {
    const calls = [];
    const does = (name, answer) => async (...args) => { calls.push([name, ...args]); return answer; };
    let headset = null;
    let settings = DEFAULT_KIT_SETTINGS;
    const runtime = {
        status: async () => ({ pythonReady: true, scene: SCENE, servedHere: true, viewers: 1, agentFlow: { summary: 'Agent Flow: following this chat.' }, headset }),
        fileMetrics: does('fileMetrics', RECORDS),
        functionsOf: does('functionsOf', [{ name: 'pay', lineStart: 3, lineEnd: 9, lineCount: 7, complexity: 4, parameters: 1 }]),
        hasOtherOwner: () => false, takeStoredSettings: () => [], currentSettings: () => settings,
        made: async () => {}, chatNow: (sessionId) => sessionId,
        applySettings: async (given) => { calls.push(['applySettings', given]); settings = given; headset = given.network ? headset : null; },
        keepTurns: () => {}, promptSent: async () => {}, forgetTurns: () => {},
        turn: does('turn', { turn: { prompt: 'fix it', files: [], unmeasured: [], complete: true }, deltas: [] }),
        showFile: does('showFile', { opened: false, viewers: 1, elsewhere: false }),
        replayTurns: does('replayTurns', { opened: true, viewers: 0, elsewhere: false }),
        refreshInPlace: does('refreshInPlace', SCENE),
        openForHeadset: async (...args) => { calls.push(['openForHeadset', ...args]); headset = HEADSET; return HEADSET; },
        exportScene: async (folder) => { calls.push(['exportScene', folder]); return folder; },
        stopScene: does('stopScene', { stopped: true, url: SCENE.url, servedBy: 'this' }),
        shareDownload: async () => null,
        takePlace: async () => true, stopSharing: async () => false,
        ...overrides,
    };
    const run = createLauncher({ root, runtime });
    return { calls, run: (args, extra = {}) => run({ args, sessionId: 'chat-1', confirmed: false, ...extra }) };
}

test('#1168 Claude is told it can point only while the person lets it', async () => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-pointing-'));
    fs.mkdirSync(path.join(repository, '.git'));
    let pointing = false;
    const { run } = launcher({ openScene: async () => ({ ...SCENE, agentFlow: null }), followWhenStarted() {}, takeStoredSettings: () => [], currentSettings: () => ({ ...DEFAULT_KIT_SETTINGS, firstView: 'city', pointing }) }, repository);
    assert.equal((await run('')).note, undefined);
    pointing = true;
    assert.match((await run('')).note, /focus_file/, 'turned on later in the same chat');
    assert.equal((await run('')).note, undefined, 'once per chat');
});

test('every command of the help is a command, and none hands Claude anything', async () => {
    const { run } = launcher();
    for (const [usage] of COMMANDS.slice(1)) {
        const typed = usage.replace('/code-xr ', '').replace('<file>', 'cart.py').replace('[n]', '2').replace('[folder]', '').replace(/ \[on.*/, '').replace('[setting] [value]', 'palette sunset');
        const answer = await run(typed);
        assert.doesNotMatch(answer.text, /^Unknown argument|^Code-XR: /, usage);
        assert.equal(answer.note, undefined, usage);
    }
});

test('/code-xr opens what the settings say: the first view, and the browser or only the address (#1154)', async (t) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-open-'));
    t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    fs.mkdirSync(path.join(repository, '.git'));
    const owners = [];
    const voiceMailbox = { setOwner: async (root, id) => { owners.push([root, id]); } };
    const opened = async (settings) => {
        const calls = [];
        const runtime = {
            hasOtherOwner: () => false, takeStoredSettings: () => [], currentSettings: () => ({ ...DEFAULT_KIT_SETTINGS, ...settings }), keepTurns: () => {},
            openScene: async (options) => { calls.push(options); return { ...SCENE, opened: options.open }; },
            chatNow: (sessionId) => sessionId, followWhenStarted: () => calls.push('waits for the chat'),
            openForHeadset: async () => HEADSET, status: async () => ({ scene: SCENE, servedHere: true, headset: null, share: null }),
        };
        await createLauncher({ root: repository, runtime, voiceMailbox })({ args: '', sessionId: 'chat-1', confirmed: false });
        return calls;
    };
    assert.deepEqual(await opened({}), [{ view: 'agent-flow', follow: 'chat-1', open: true }, 'waits for the chat']);
    assert.deepEqual(await opened({ firstView: 'city', openBrowser: false }), [{ open: false }]);
    // #1164: the scene's voice talks to the chat that typed /code-xr (SCENE.target and the chat's folder).
    assert.deepEqual(owners.slice(0, 2), [[ROOT, 'chat-1'], [repository, 'chat-1']]);
});

test('a command name may be typed in any case, a file path is kept as typed, and a word too many is not ignored', async () => {
    const { run, calls } = launcher();
    assert.equal((await run('FOCUS @src/Cart.py')).text, 'The camera goes to src/cart.py.');
    assert.deepEqual(calls.at(-1), ['showFile', 'src/cart.py']);
    for (const typed of ['stop it', 'hotspots 3', 'clean-chats all', 'explain']) {
        assert.match((await run(typed)).text, /^Unknown argument/, typed);
    }
    assert.equal(calls.some(([name]) => name === 'stopScene' || name === 'openForHeadset'), false);
});

test('focus and metrics ask which file when the name is missing, unknown or of several files', async () => {
    const { run, calls } = launcher();
    assert.match((await run('focus')).text, /^Which file\?/);
    assert.match((await run('focus nope.py')).text, /no file "nope\.py"/);
    assert.match((await run('metrics api.py')).text, /is 2 files\. Which one\?\n {2}src\/api\.py\n {2}lib\/api\.py/);
    assert.equal(calls.some(([name]) => name === 'showFile' || name === 'functionsOf'), false);
});

test('share shows the local link and the QR code with no question, off is this computer only for good, and on opens it again (#1181, #1194)', async () => {
    const { run, calls } = launcher();
    const open = await run('share');
    assert.deepEqual([open.confirm, open.set], [undefined, undefined]);
    assert.deepEqual(calls, [['openForHeadset']]);
    assert.match(open.text, /https:\/\/192\.168\.1\.20:3000\/k7m2qxab\n█/);
    assert.match(open.text, /172\.20\.0\.1:3000\/k7m2qxab \(vEthernet \(WSL\)\)/);
    assert.match(open.text, /Only who has this link gets in\. They see .*your prompts/);
    assert.equal((await run('share on')).text, open.text);
    assert.match((await run('status')).text, /Open to this network: https:\/\/192/);

    const off = await run('SHARE Off');
    assert.deepEqual(off.set, { network: false }, 'Claude Code stores it for the next chats');
    assert.equal(calls.at(-1)[0], 'applySettings');
    assert.match(off.text, /^Only this computer can open the scene\. Who came in from your local network is out\..*until \/code-xr share on\./);
    const again = await run('share off');
    assert.deepEqual([again.set, /already off/.test(again.text)], [undefined, true]);
    const shown = await run('share');
    assert.deepEqual([shown.set, /^Only this computer can open it\./.test(shown.text)], [undefined, true], 'showing it changes nothing');
    const on = await run('share on');
    assert.deepEqual(on.set, { network: true });
    assert.match(on.text, /k7m2qxab\n█/);
    assert.match((await run('vr')).text, /^Unknown argument "vr"/, 'one command for it');
});

test('share says what the certificate means for who opens the link', async () => {
    const say = async (access) => (await launcher({ openForHeadset: async () => ({ ...HEADSET, ...access }) }).run('share')).text;
    const warning = /The first time the browser warns about the certificate, which this computer made/;
    assert.match(await say({}), warning);
    const none = await say({ certificate: 'none' });
    assert.match(none, /Warning: without a certificate a VR headset .* cannot enter VR/);
    assert.doesNotMatch(none, warning);
    assert.match(await say({ certificate: 'own' }), /It uses your certificate\./);
    assert.match(await say({ certificate: 'own', named: ['https://desk.example.org:3000/k7m2qxab'] }), /not for this address.*use: https:\/\/desk\.example\.org:3000\/k7m2qxab/);
    const broken = await say({ problem: 'ENOENT: no such file' });
    assert.match(broken, /Your own certificate cannot be used \(ENOENT: no such file\)/);
    assert.match(broken, warning);
});

test('/code-xr opens the network too, unless it is off or there is none (#1181)', async (t) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-lan-'));
    t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    fs.mkdirSync(path.join(repository, '.git'));
    const scene = { openScene: async () => ({ ...SCENE, opened: true }), chatNow: (sessionId) => sessionId, followWhenStarted: () => {} };
    const { run, calls } = launcher(scene, repository);
    const voice = { sessionId: null };
    const opened = await run('', voice);
    assert.equal(opened.confirm, undefined);
    assert.match(opened.text, /^Code-XR scene of shop: http:\/\/127[^]*k7m2qxab\n█/);
    await run('share off');
    calls.length = 0;
    assert.match((await run('', voice)).text, /Only this computer can open it\. \/code-xr share on/);
    assert.equal(calls.some(([name]) => name === 'openForHeadset'), false);
    const alone = launcher({ ...scene, openForHeadset: async () => { throw new Error('This computer is not on any network.'); } }, repository);
    assert.match((await alone.run('', voice)).text, /^Code-XR scene of shop[^]*Not open to the network: This computer is not on any network\./);
});

test('share without a scene of this chat says to open it first, and remembers off and on', async () => {
    const { run, calls } = launcher({ status: async () => ({ pythonReady: true, scene: null, servedHere: false, viewers: null, agentFlow: null, headset: null }) });
    assert.match((await run('share')).text, /\/code-xr opens it, on your local network too\.$/);
    const off = await run('share off');
    assert.deepEqual(off.set, { network: false });
    assert.match(off.text, /^Only this computer can open the scene\. It stays so/);
    assert.match((await run('share')).text, /\/code-xr opens it, only on this computer\.$/);
    const on = await run('share on');
    assert.deepEqual(on.set, { network: true });
    assert.match(on.text, /\/code-xr opens it, on your local network too\.$/);
    assert.equal(calls.some(([name]) => name === 'openForHeadset'), false);
});

test('replay takes a number of turns from 1', async () => {
    const { run, calls } = launcher();
    assert.match((await run('replay')).text, /plays the last turn of this chat again\. The scene opened in the browser\./);
    await run('replay 3');
    assert.deepEqual(calls, [['replayTurns', 'chat-1', 1], ['replayTurns', 'chat-1', 3]]);
    for (const typed of ['replay 0', 'replay two', 'replay 1.5', 'replay 999']) {
        assert.match((await run(typed)).text, /^How many turns\?/);
    }
    assert.equal(calls.length, 2);
});

test('turn is the last prompt, and turn 2 the one before', async () => {
    const { run, calls } = launcher();
    assert.equal((await run('turn')).text, 'Last turn ("fix it"): no file changed.');
    assert.match((await run('turn 2')).text, /^The turn before last/);
    assert.deepEqual(calls, [['turn', 'chat-1', 1], ['turn', 'chat-1', 2]]);
    assert.match((await run('turn x')).text, /^Which turn\?/);
});

test('an export never goes into an existing folder: a dated one inside it, or in ~/codexr-exports', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-export-'));
    assert.match(exportDestination('', base, ROOT), /codexr-exports[\\/]shop-\d{8}-\d{6}$/);
    assert.equal(exportDestination('"my scene"', base, ROOT), path.join(base, 'my scene'));
    assert.equal(path.dirname(exportDestination('.', base, ROOT)), base);
    assert.equal(exportDestination('~/nowhere-yet-1148', base, ROOT), path.join(os.homedir(), 'nowhere-yet-1148'));
});

test('hotspots: complexity times recent commits; the complexity alone when nothing changed', () => {
    const order = (text) => [...text.matchAll(/(\S+\.py)$/gm)].map((match) => match[1]).slice(0, 3);
    assert.deepEqual(order(hotspotsText(RECORDS)), ['src/cart.py', 'src/api.py', 'cart.py'], 'a file without commits is no hotspot; the last line is the hint');
    assert.deepEqual(order(hotspotsText(RECORDS.map((record) => ({ ...record, recentCommits: 0 })))), ['src/api.py', 'src/cart.py', 'lib/api.py']);
    assert.match(hotspotsText([]), /^No hotspot/);
    // The command it names has to work (#1330).
    const twins = ['src/a/index.ts', 'src/b/index.ts'].map((relativePath) => ({ ...RECORDS[0], relativePath }));
    const typed = /focus (.+)$/.exec(hotspotsText(twins))[1];
    assert.equal(matchFile(twins, typed, '/p').record, twins[0]);
    const other = [{ ...RECORDS[0], relativePath: 'src/index.ts' }, { ...RECORDS[0], relativePath: 'index.ts', maxComplexity: 1 }];
    assert.match(hotspotsText(other), /focus src\/index\.ts$/, 'its name alone is another file');
});

test('a file is found by its path, absolute or not, or by the end of it', () => {
    assert.equal(matchFile(RECORDS, './src/api.py', ROOT).record, RECORDS[0]);
    assert.equal(matchFile(RECORDS, path.join(ROOT, 'lib', 'api.py'), ROOT).record, RECORDS[1]);
    assert.equal(matchFile(RECORDS, "'cart.py'", ROOT).record, RECORDS[2]);
    assert.match(matchFile(RECORDS, 'art.py', ROOT).error, /no file/, 'a whole name, not any ending');
});

test('metrics lists the functions, the most complex first', () => {
    const fn = (name, complexity, lineStart) => ({ name, complexity, lineStart, lineEnd: lineStart, lineCount: 5, parameters: 0 });
    const text = metricsText(RECORDS[0], [fn('easy', 1, 1), fn('hard', 9, 20)]);
    assert.match(text, /^src\/api\.py \(Python\)\n/);
    assert.ok(text.indexOf('hard (line 20)') < text.indexOf('easy (line 1)'));
    assert.match(text, /Maintainability +70 on average/);
    const types = { ...RECORDS[0], functionCount: 0, averageMaintainabilityIndex: 0, minMaintainabilityIndex: 0 };
    assert.match(metricsText(types, []), /Maintainability +no functions to measure/, 'the 0 of a file of types is no score');
});

// ---- the last turn -----------------------------------------------------------

function chat(lines, subagent = []) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-turn-'));
    const root = path.join(base, 'shop');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    const folder = path.join(base, 'claude', 'projects', 'shop');
    fs.mkdirSync(path.join(folder, 'chat-1', 'subagents'), { recursive: true });
    const text = (entries) => entries(root).map((entry, index) => JSON.stringify({ sessionId: 'chat-1', cwd: root, timestamp: new Date(1_800_000_000_000 + index * 1000).toISOString(), ...entry })).join('\n');
    fs.writeFileSync(path.join(folder, 'chat-1.jsonl'), text(lines));
    if (typeof subagent === 'function') {
        fs.writeFileSync(path.join(folder, 'chat-1', 'subagents', 'agent-a1.jsonl'), text(subagent));
    }
    return { root, claude: path.join(base, 'claude'), write: (name, content) => fs.writeFileSync(path.join(root, name), content) };
}
const prompt = (content) => ({ type: 'user', message: { role: 'user', content } });
const call = (id, name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, toolUseResult, is_error = false) => ({ type: 'user', toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error, content: '' }] } });
const edit = (id, filePath, originalFile) => [
    call(id, 'Edit', { file_path: filePath, old_string: 'a', new_string: 'b' }),
    result(id, { filePath, originalFile, oldString: 'a', newString: 'b', structuredPatch: [] }),
];

test('the last turn: each file as the turn found it, against the disk; earlier turns and failed edits do not count', () => {
    const f = chat((root) => [
        prompt('first'), ...edit('t1', path.join(root, 'src/old.py'), 'old'),
        prompt('fix it'),
        ...edit('t2', path.join(root, 'src/a.py'), 'before'), ...edit('t3', path.join(root, 'src/a.py'), 'half way'),
        call('t4', 'Write', { file_path: path.join(root, 'src/new.py'), content: 'new' }),
        result('t4', { type: 'create', filePath: path.join(root, 'src/new.py'), originalFile: null, content: 'new', structuredPatch: [] }),
        call('t5', 'Edit', { file_path: path.join(root, 'src/failed.py'), old_string: 'x', new_string: 'y' }), result('t5', 'Error: not found', true),
        ...edit('t6', path.join(root, '../outside.py'), 'x'),
        call('t7', 'Bash', { command: "sed -i 's/a/b/' src/shell.py" }), result('t7', { stdout: '', stderr: '' }),
        ...edit('t8', path.join(root, 'src/same.py'), 'same'),
    ], (root) => [{}, {}, {}, {}, ...edit('s1', path.join(root, 'src/sub.py'), 'sub before')].map((entry) => ({ isSidechain: true, agentId: 'a1', ...entry })));
    f.write('src/a.py', 'after');
    f.write('src/new.py', 'new');
    f.write('src/same.py', 'same');
    const turn = readLastTurn(f.root, 'chat-1', f.claude);
    assert.equal(turn.prompt, 'fix it');
    assert.deepEqual(turn.files, [
        { path: 'src/a.py', before: 'before', after: 'after' },
        { path: 'src/new.py', before: null, after: 'new' },
        { path: 'src/sub.py', before: 'sub before', after: null },
    ]);
    assert.deepEqual(turn.unmeasured, ['src/shell.py']);
});

test('a chat without a transcript or without a turn has no last turn', () => {
    const f = chat(() => [{ type: 'summary' }]);
    assert.equal(readLastTurn(f.root, 'chat-1', f.claude), null);
    assert.equal(readLastTurn(f.root, 'chat-2', f.claude), null);
});

test('what a turn did, in words', () => {
    const side = (complexity, codeLines, functions) => ({ complexity, codeLines, functions });
    const turn = { prompt: 'fix it', unmeasured: ['src/shell.py'], complete: false };
    const deltas = [
        { path: 'src/a.py', measured: true, before: side(4, 10, 1), after: side(7, 14, 2), delta: side(3, 4, 1), tone: 'worse', functions: [
            { path: 'src/a.py', name: 'pay', lineStart: 1, status: 'changed', before: { complexity: 4, lineCount: 10, parameters: 1 }, after: { complexity: 6, lineCount: 11, parameters: 1 } },
        ] },
        { path: 'README.md', measured: false, before: null, after: null, delta: null, tone: 'unmeasured', functions: [] },
    ];
    const text = turnText(turn, deltas);
    assert.match(text, /^Last turn \("fix it"\): 3 files changed, complexity \+3\.\n/);
    assert.match(text, /4 -> 7 \(\+3\) {2}10 -> 14 \(\+4\) {2}1 -> 2 \(\+1\) {2}src\/a\.py/);
    assert.match(text, /pay\(\) in a\.py: CCN 4 -> 6 \(\+2\)/);
    assert.match(text, /Not measured .+shell command\): README\.md, src\/shell\.py\.\nThis turn is older than the first \/code-xr here/);
    assert.match(turnText({ ...turn, complete: true }, deltas, 2), /^The turn before last \("fix it"\).+Not measured \(not source code, or too big\): README\.md, src\/shell\.py\.$/s);
    assert.equal(turnText({ prompt: '', unmeasured: [], complete: true }, []), 'Last turn: no file changed.');
});

test('the address for a headset: a real network before WSL, Docker and VPN ones', () => {
    const v4 = (address, internal = false) => [{ family: 'IPv4', address, internal }, { family: 'IPv6', address: 'fe80::1', internal }];
    assert.deepEqual(lanAddresses({
        'vEthernet (WSL (Hyper-V firewall))': v4('172.20.0.1'), lo: v4('127.0.0.1', true), Ethernet: v4('169.254.3.4'), 'Wi-Fi': v4('192.168.1.20'), docker0: v4('172.17.0.1'),
    }).map((entry) => entry.address), ['192.168.1.20', '172.20.0.1', '172.17.0.1']);
});

test('#1431 a new look for a scene shared on the internet says, before and after, that its link ends', async (t) => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-look-'));
    t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
    fs.mkdirSync(path.join(repository, '.git'));
    let share = { url: 'https://words.trycloudflare.com/join?invite=abc', advice: null, chat: false, guests: ['Ana'], waiting: [] };
    let remade = false;
    const { run } = launcher({
        status: async () => ({ pythonReady: true, scene: SCENE, servedHere: true, viewers: 2, agentFlow: null, headset: null, share }),
        openScene: async () => { share = remade ? null : share; return { ...SCENE, opened: true }; }, followWhenStarted: () => {},
    }, repository);
    const voice = { sessionId: null };
    assert.doesNotMatch((await run('config readAloud off')).text, /link ends/, 'taken at once by the same scene');
    assert.match((await run('config height functions')).text, /next time you type \/code-xr\.\n.+so the link ends and who is inside goes out\.$/);
    assert.doesNotMatch((await run('', voice)).text, /has ended/, 'the same scene');
    remade = true;
    assert.match((await run('', voice)).text, /^Code-XR scene[^]+its link has ended and who was inside is out\. \/code-xr share internet on makes a new link\./);
    assert.doesNotMatch((await run('config height lines')).text, /link ends/, 'not shared');
});
