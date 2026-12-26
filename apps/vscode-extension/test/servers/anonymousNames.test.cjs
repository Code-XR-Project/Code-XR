// #1210: who gives no name is User1, User2 (Usuario1 in Spanish), and never shares a number.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const { AnonymousNames, nameLanguageOf } = require(path.join(out, 'collaboration', 'anonymousName.js'));
const { RemoteSessionAuthority } = require(path.join(out, 'remote-access', 'remoteSessionAuthority.js'));
const { applyProfileToParticipant } = require(path.join(out, 'server', 'collaboration', 'participantIdentity.js'));

const UNNAMED = { identityMode: 'anonymous', customName: '', avatarId: 'auto' };

test('the lowest number nobody has, whatever the word it goes with', () => {
    const names = new AnonymousNames();
    assert.equal(names.next(), 'User1');
    names.hold('room', () => ['User1', 'Ana', 'usuario 2', 'User4', 'User3b']);
    assert.deepEqual([names.next('en'), names.next('es')], ['User3', 'Usuario3']);
});

test('the word is that of the browser', () => {
    assert.deepEqual(['es', 'es-ES,es;q=0.9,en;q=0.8', 'en-US,es;q=0.5', 'est', '', undefined].map(nameLanguageOf), ['es', 'es', 'en', 'en', 'en', 'en']);
});

test('who asks to enter through a link does not get the name of somebody inside, and keeps theirs in the room', () => {
    const authority = new RemoteSessionAuthority();
    const names = authority.anonymousNames;
    const room = { participants: new Map() };
    names.hold('room', () => Array.from(room.participants.values(), (participant) => participant.displayName));
    const enters = (id, anonymousDisplayName = '', profile = UNNAMED) => {
        const [peer, participant] = [{ id, anonymousDisplayName, language: 'en' }, { peerId: id }];
        applyProfileToParticipant(room, peer, participant, profile, names);
        room.participants.set(id, participant);
        return participant.displayName;
    };
    assert.equal(enters('host'), 'User1');
    const invitationToken = authority.createInvitation();
    const { anonymousAlias } = authority.createBrowserIdentity({ invitationToken, remoteAddress: 'x', language: 'es' });
    assert.equal(anonymousAlias, 'Usuario2');
    assert.equal(enters('neighbour'), 'User3', 'the guest has not entered yet, and their number waits');
    assert.equal(enters('guest', anonymousAlias), 'Usuario2');
    assert.equal(enters('late', 'User1'), 'User4', 'never "User1 2"');
    assert.equal(enters('named', '', { ...UNNAMED, identityMode: 'custom', customName: 'Ana' }), 'Ana');
    assert.equal(enters('last'), 'User5', 'a person with a name takes no number');
});

test('a Code-XR that joins without a name is numbered in the notice too', () => {
    const authority = new RemoteSessionAuthority();
    const asked = [];
    authority.onPairingRequest((event) => asked.push(event.displayName));
    authority.createPairingRequest({ invitationToken: authority.createInvitation(), remoteAddress: 'x', installationId: 'installation-1', profile: UNNAMED, clientKind: 'codexr' });
    assert.deepEqual(asked, ['User1']);
});
