/**
 * The panel of people beside the virtual screen (#1228): what each person sees
 * of the others, what only an administrator does, and what a press asks for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const components = path.resolve(__dirname, '..', '..', 'templates', 'components');
const sandbox = vm.createContext({});
vm.runInContext(readAssembledRuntime('common', 'codexrCommonRuntime.js'), sandbox);
vm.runInContext(fs.readFileSync(path.join(components, 'codexr/people-panel/codexrPeoplePanelRuntime.js'), 'utf8'), sandbox);
const runtime = sandbox.CodeXRPeoplePanelRuntime;
const { state, viewOf, pageOf, press, refresh } = runtime.__testing;
const plain = (value) => JSON.parse(JSON.stringify(value));
const design = { width: 4.4, height: 2.82 };

const ada = { peerId: 'ada', displayName: 'Ada', role: 'host' };
const bob = { peerId: 'bob', displayName: 'Bob', role: 'guest' };
const eva = { peerId: 'eva', displayName: 'Eva', role: 'guest' };
const model = (more) => ({ peerId: 'bob', participants: [ada, bob, eva], admin: null, folded: false, first: 0, managed: '', confirm: '', notice: '', typing: null, microphone: null, ...more });
const admin = (more) => ({ waiting: [], expelled: [], origins: { ada: 'local', bob: 'network', eva: 'remote' }, ...more });
const idsOf = (view) => plain(view.buttons.map(({ id }) => id));

test('without a document it mounts nothing', () => {
    assert.equal(runtime.mount(), false);
});

test('a guest sees who is in and changes their own name, nothing else', () => {
    const view = viewOf(model(), design);
    assert.equal(view.title, 'People · 3');
    assert.deepEqual(plain(view.rows.map(({ title, detail }) => [title, detail])), [['Bob (you)', 'Guest'], ['Ada', 'Administrator'], ['Eva', 'Guest']]);
    assert.deepEqual(idsOf(view), ['fold', 'rename']);
});

test('folded, only its header shows, and says when somebody waits', () => {
    const view = viewOf(model({ folded: true, admin: admin({ waiting: [{ id: 'r1', name: 'Leo', code: '123456' }] }) }), design);
    assert.deepEqual([view.title, view.rows.length, idsOf(view), view.buttons[0].tone], ['People · 3 · 1 waiting', 0, ['fold'], 'accent']);
    assert.ok(view.height < 0.5);
});

test('an administrator sees who waits with their code first, where everybody comes from and who was expelled', () => {
    const waiting = [{ id: 'r1', name: 'Leo', code: '123456' }, { id: 'r2', name: 'Mia', code: null }];
    const view = viewOf(model({ peerId: 'ada', participants: [bob, ada], admin: admin({ waiting, expelled: [{ id: 'x1', name: 'Max' }] }) }), design);
    assert.deepEqual(plain(view.rows.map(({ title, big }) => [title, big || ''])), [['Leo', '123456'], ['Mia', ''], ['Ada (you)', ''], ['Bob', ''], ['Max', '']]);
    assert.equal(view.rows[3].detail, 'Guest · Local network');
    assert.deepEqual(idsOf(view), ['fold', 'code:r2', 'rename', 'manage:bob', 'back:x1']);
});

test('the person of the computer can be made administrator again, never expelled', () => {
    const managed = (peerId) => idsOf(viewOf(model({ peerId: 'eva', participants: [{ ...ada, role: 'guest' }, bob, { ...eva, role: 'host' }], admin: admin(), managed: peerId }), design)).filter((id) => /promote|expel/.test(id));
    assert.deepEqual(managed('ada'), ['promote:ada']);
    assert.deepEqual(managed('bob'), ['promote:bob', 'expel:bob']);
    const own = viewOf(model({ peerId: 'ada', participants: [{ ...ada, role: 'guest' }, { ...bob, role: 'host' }], admin: admin() }), design);
    assert.ok(idsOf(own).includes('promote:ada'), 'they take it back');
});

test('with the voices, each person is silenced or made louder, and one\'s own microphone has its button', () => {
    const participants = [bob, { ...ada, voice: { silenced: false, volume: 2 } }, { ...eva, voice: { silenced: true, volume: 1 } }];
    const view = viewOf(model({ participants, microphone: { muted: true, state: 'off' } }), design);
    const on = Object.fromEntries(view.buttons.map((item) => [item.id, item.on]));
    assert.deepEqual(on, { fold: true, mic: true, rename: true, 'silence:ada': true, 'quieter:ada': true, 'louder:ada': false, 'silence:eva': true, 'quieter:eva': false, 'louder:eva': false });
    assert.equal(view.rows[1].buttons.find(({ id }) => id === 'volume').label, '200%');
    const mic = (microphone) => { const { rows, buttons } = viewOf(model({ participants, microphone }), design); const { label, tone } = buttons.find(({ id }) => id === 'mic'); return [label, tone, rows[0].detail]; };
    assert.deepEqual(mic({ muted: false, state: 'opening' }), ['Allow microphone', 'accent', 'Guest']);
    assert.deepEqual(mic({ muted: false, state: 'on' }), ['Mute me', 'accent', 'Guest']);
    assert.deepEqual(mic({ muted: false, state: 'prompt' }), ['Mute me', 'live', 'Guest'], 'open, and heard for the AI');
    assert.deepEqual(mic({ muted: true, state: 'unavailable', reason: 'No secure page.' }), ['Unmute me', null, 'No secure page. · Guest'], 'why, and it can be tried again');
});

test('somebody in the same real room is said to be there, with no volume to change', () => {
    const view = viewOf(model({ participants: [bob, { ...ada, voice: { silenced: false, volume: 1, sameRoom: true } }] }), design);
    assert.equal(view.rows[1].detail, 'In the same room as you · Administrator');
    assert.deepEqual(idsOf(view), ['fold', 'rename']);
});

test('no button is over another or out of the panel, in either language, with everything open', () => {
    const voice = { silenced: false, volume: 1 };
    const participants = [ada, { ...bob, voice }, { ...eva, voice }];
    for (const lang of ['en', 'es']) {
        state.lang = lang;
        for (const view of [
            viewOf(model({ peerId: 'ada', participants: [{ ...ada, role: 'guest' }, ...participants.slice(1)], admin: admin(), managed: 'bob', confirm: 'bob', microphone: { muted: false, state: 'opening' } }), design),
            viewOf(model({ typing: { text: 'Ada', capitals: false } }), design),
        ]) {
            for (const [index, a] of view.buttons.entries()) {
                assert.ok(a.x >= 0 && a.x + a.width <= design.width && a.y >= 0 && a.y + a.height <= view.height + 1e-6, `${a.id} is in`);
                for (const b of view.buttons.slice(index + 1)) {
                    assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} over ${b.id}`);
                }
            }
        }
    }
    state.lang = 'en';
});

test('many people are read a page at a time, and the last page is full', () => {
    const rows = Array.from({ length: 9 }, () => ({}));
    assert.deepEqual(plain([pageOf(rows, 0, 2.4), pageOf(rows, 50, 2.4)]).map(({ from, to }) => [from, to]), [[0, 5], [4, 9]]);
    const crowd = Array.from({ length: 9 }, (_, index) => ({ ...eva, peerId: `p${index}` }));
    const arrows = viewOf(model({ participants: [bob, ...crowd] }), design).buttons.filter(({ arrow }) => arrow);
    assert.deepEqual(plain(arrows.map(({ id, on }) => [id, on])), [['down', true], ['up', false]]);
});

/** A room as the collaboration client tells it, and what the panel sent. */
function room(participants, peerId) {
    const sent = [];
    const listeners = {};
    const client = {
        people: participants,
        getState: () => ({ peerId, participants: client.people, localParticipant: client.people.find((person) => person.peerId === peerId) || null }),
        onMessage: (type, listener) => { listeners[type] = listener; return () => {}; },
        onRefused: () => () => {},
        sendMessage: (type, payload) => sent.push([type, payload?.id].filter(Boolean)),
        kickParticipant: (id) => sent.push(['kick', id]),
        transferHost: (id) => sent.push(['host', id]),
    };
    sandbox.CodeXRCollaborationRuntime = { getClient: () => client };
    Object.assign(state, { timer: 1, client: null, asked: '', admin: null, folded: true, others: 0, waitingIds: [], managed: '', confirm: null });
    refresh();
    return { client, sent, tell: (payload) => listeners['people-admin']({ payload }) };
}

test('it opens when somebody comes in or waits, stays as the person leaves it, and folds when they are alone', () => {
    const { client, tell } = room([ada], 'ada');
    assert.equal(state.folded, true);
    client.people = [ada, bob];
    refresh();
    assert.equal(state.folded, false);
    press('fold');
    client.people = [ada, bob, eva];
    refresh();
    assert.equal(state.folded, true, 'folded by the person');
    tell(admin({ waiting: [{ id: 'r1', name: 'Leo', code: '1' }] }));
    assert.equal(state.folded, false);
    tell(admin());
    client.people = [ada];
    refresh();
    assert.equal(state.folded, true);
});

test('expelling needs a second press; what is asked for goes to the server', () => {
    const { sent, tell } = room([ada, bob], 'ada');
    tell(admin());
    press('expel:bob');
    assert.deepEqual(sent, [['people-request']]);
    press('expel:bob');
    press('promote:bob');
    press('code:r1');
    press('back:x1');
    assert.deepEqual(sent.slice(1), [['kick', 'bob'], ['host', 'bob'], ['people-new-code', 'r1'], ['people-let-back', 'x1']]);
});

test('a press on the open microphone mutes it, also while the AI is listening', () => {
    room([ada], 'ada');
    const asked = [];
    const mic = { muted: false, state: 'prompt' };
    sandbox.CodeXRRoomVoice = { isAvailable: () => true, microphone: () => mic, setMuted: (muted) => asked.push(muted), person: () => null };
    press('mic');
    Object.assign(mic, { muted: true, state: 'off' });
    press('mic');
    delete sandbox.CodeXRRoomVoice;
    assert.deepEqual(asked, [true, false]);
});

test('who stops being administrator forgets the codes; the person of the computer keeps them', () => {
    const waiting = [{ id: 'r1', name: 'Leo', code: '123456' }];
    const guest = room([ada, { ...bob, role: 'host' }], 'bob');
    guest.tell(admin({ waiting }));
    guest.client.people = [{ ...ada, role: 'host' }, bob];
    refresh();
    assert.equal(state.admin, null);
    const person = room([ada, bob], 'ada');
    person.tell(admin({ waiting }));
    person.client.people = [{ ...ada, role: 'guest' }, { ...bob, role: 'host' }];
    refresh();
    assert.equal(state.admin.waiting.length, 1);
});
