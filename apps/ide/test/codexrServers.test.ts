import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CODEXR_IPC_CHANNELS, CODEXR_IPC_EVENTS, parseParticipantRef, parseServerAction, type ParticipantInfo, type ServerInfo } from '../src/shared/codexr.ts';
import { ALLOWED_IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import { sessionKindLabel, toServerInfo, type RegistryServer, type RoomParticipant } from '../src/main/codexr/serverSnapshot.ts';
import {
    canRemove, connectedLabel, elapsedLabel, participantDetail, removeOutcome, removeQuestion, serverActions, serverDescription,
    shareBadge, sortParticipants, sortServers, stopAllOutcome, userCountLabel,
} from '../src/renderer/codexr/serversModel.ts';

const NOW = Date.parse('2026-11-30T12:00:00Z');

function participant(overrides: Partial<ParticipantInfo> = {}): ParticipantInfo {
    return {
        peerId: 'peer-abc', displayName: 'Ada', role: 'guest', scope: 'local', client: 'browser',
        remoteAddress: '127.0.0.1', connectedAt: '2026-11-30T11:55:00Z', color: '#38bdf8', ...overrides,
    };
}

function server(overrides: Partial<ServerInfo> = {}): ServerInfo {
    return {
        id: 'server-3000-1', name: 'ide', kind: 'XR · deep', port: 3000, protocol: 'http',
        localUrl: 'http://localhost:3000', lanUrl: null,
        share: { status: 'stopped', pendingRequests: 0 }, startedAt: NOW - 60_000, participants: [], ...overrides,
    };
}

describe('Code-XR view IPC payloads (#397)', () => {
    it('registers its channels and events in the contract', () => {
        for (const channel of Object.values(CODEXR_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.equal(IPC_EVENTS.codexrServersChanged, CODEXR_IPC_EVENTS.codexrServersChanged);
    });

    it('accepts a known action on a well-formed id', () => {
        assert.deepEqual(parseServerAction('server-3000-1764500000000', 'stop'), { serverId: 'server-3000-1764500000000', action: 'stop' });
    });

    it('refuses unknown actions and malformed ids', () => {
        assert.throws(() => parseServerAction('server-1', 'rm -rf'), /Unknown server action/);
        assert.throws(() => parseServerAction(42, 'stop'), /Unknown server/);
        assert.throws(() => parseServerAction('../etc', 'stop'), /Unknown server/);
        assert.throws(() => parseServerAction('x'.repeat(200), 'stop'), /Unknown server/);
        assert.throws(() => parseServerAction({ toString: () => 'server-1' }, 'stop'), /Unknown server/);
    });

    it('checks a participant reference', () => {
        assert.deepEqual(parseParticipantRef('server-1', 'peer-k2j3'), { serverId: 'server-1', peerId: 'peer-k2j3' });
        assert.throws(() => parseParticipantRef('server-1', ''), /Unknown participant/);
        assert.throws(() => parseParticipantRef('server-1', 'peer with space'), /Unknown participant/);
        assert.throws(() => parseParticipantRef(null, 'peer-1'), /Unknown server/);
    });
});

describe('server snapshot (#397)', () => {
    const registry: RegistryServer = { id: 'server-3000-1', port: 3000, url: 'http://localhost:3000', certMode: 'http', timestamp: 5, status: 'running', customName: ' ide ' };
    const room: RoomParticipant = {
        peerId: 'peer-1', displayName: 'Ada', avatarId: 'avatar-1', clientKind: 'codexr', connectionScope: 'remote',
        connectedAt: '2026-11-30T11:00:00Z', role: 'guest', remoteAddress: '203.0.113.9',
    };

    it('names the analysis behind a server', () => {
        assert.equal(sessionKindLabel({ analysisMode: 'XR', targetType: 'directory', isDeep: true }), 'XR · deep');
        assert.equal(sessionKindLabel({ analysisMode: 'LivePanel', targetType: 'file', isDeep: false }), 'LivePanel · file');
        assert.equal(sessionKindLabel(undefined), null);
    });

    it('maps a registry entry and its room', () => {
        const info = toServerInfo(registry, { participants: [room], lanUrl: null, colorOf: (id) => (id === 'avatar-1' ? '#38bdf8' : null) });
        assert.equal(info.name, 'ide');
        assert.equal(info.protocol, 'http');
        assert.equal(info.kind, null);
        assert.deepEqual(info.share, { status: 'stopped', publicUrl: undefined, error: undefined, pendingRequests: 0 });
        assert.deepEqual(info.participants[0], {
            peerId: 'peer-1', displayName: 'Ada', role: 'guest', scope: 'remote', client: 'codexr',
            remoteAddress: '203.0.113.9', connectedAt: '2026-11-30T11:00:00Z', color: '#38bdf8',
        });
    });

    it('falls back to localhost:<port> and reads https', () => {
        const info = toServerInfo({ ...registry, customName: undefined, certMode: 'https-default' }, { participants: [], lanUrl: 'https://192.168.1.4:3000', colorOf: () => null });
        assert.equal(info.name, 'localhost:3000');
        assert.equal(info.protocol, 'https');
        assert.equal(info.lanUrl, 'https://192.168.1.4:3000');
    });

    it('passes on a public URL only when it is a quick tunnel', () => {
        const shared = toServerInfo({ ...registry, remoteAccess: { status: 'shared', publicUrl: 'https://calm-river.trycloudflare.com/x', pendingRequests: 2 } }, { participants: [], lanUrl: null, colorOf: () => null });
        assert.deepEqual(shared.share, { status: 'shared', publicUrl: 'https://calm-river.trycloudflare.com', error: undefined, pendingRequests: 2 });
        const forged = toServerInfo({ ...registry, remoteAccess: { status: 'shared', publicUrl: 'https://evil.example.com' } }, { participants: [], lanUrl: null, colorOf: () => null });
        assert.equal(forged.share.publicUrl, undefined);
        const odd = toServerInfo({ ...registry, remoteAccess: { status: 'hacked' } }, { participants: [], lanUrl: null, colorOf: () => null });
        assert.equal(odd.share.status, 'stopped');
    });

    it('reads unknown roles as guests and keeps text short', () => {
        const info = toServerInfo(registry, { participants: [{ ...room, role: 'admin', connectionScope: 'lan', displayName: 'x'.repeat(500) }], lanUrl: null, colorOf: () => null });
        assert.equal(info.participants[0]?.role, 'guest');
        assert.equal(info.participants[0]?.scope, 'local');
        assert.equal(info.participants[0]?.displayName.length, 200);
    });
});

describe('Servers section view model (#397)', () => {
    it('says how long ago', () => {
        assert.equal(elapsedLabel(NOW - 10_000, NOW), 'just now');
        assert.equal(elapsedLabel(NOW - 5 * 60_000, NOW), '5 min');
        assert.equal(elapsedLabel(NOW - 125 * 60_000, NOW), '2 h 5 min');
        assert.equal(elapsedLabel(NOW - 120 * 60_000, NOW), '2 h');
        assert.equal(elapsedLabel(NOW - 50 * 3600_000, NOW), '2 d');
        assert.equal(elapsedLabel('not a date', NOW), '');
        assert.equal(elapsedLabel(NOW + 60_000, NOW), 'just now');
        assert.equal(connectedLabel('2026-11-30T11:55:00Z', NOW), 'connected 5 min ago');
        assert.equal(connectedLabel('2026-11-30T11:59:59Z', NOW), 'connected just now');
    });

    it('counts users', () => {
        assert.equal(userCountLabel(1), '1 user');
        assert.equal(userCountLabel(0), '0 users');
    });

    it('puts the host first, then guests as they joined', () => {
        const sorted = sortParticipants([
            participant({ peerId: 'b', displayName: 'Bea', connectedAt: '2026-11-30T11:58:00Z' }),
            participant({ peerId: 'h', displayName: 'Host', role: 'host', connectedAt: '2026-11-30T11:59:00Z' }),
            participant({ peerId: 'a', displayName: 'Ada', connectedAt: '2026-11-30T11:50:00Z' }),
        ]);
        assert.deepEqual(sorted.map((p) => p.peerId), ['h', 'a', 'b']);
    });

    it('lists the newest server first', () => {
        assert.deepEqual(sortServers([server({ id: 'old', startedAt: 1 }), server({ id: 'new', startedAt: 2 })]).map((s) => s.id), ['new', 'old']);
    });

    it('describes a server and its sharing', () => {
        assert.equal(serverDescription(server()), 'XR · deep · port 3000');
        assert.equal(serverDescription(server({ kind: null, protocol: 'https', port: 3443 })), 'Server · port 3443');
        assert.equal(shareBadge(server()), '');
        assert.equal(shareBadge(server({ share: { status: 'shared', pendingRequests: 0 } })), 'Shared');
        assert.equal(shareBadge(server({ share: { status: 'shared', pendingRequests: 1 } })), 'Shared · 1 waiting');
        assert.equal(shareBadge(server({ share: { status: 'error', pendingRequests: 0 } })), 'Share failed');
    });

    it('describes a participant', () => {
        assert.equal(participantDetail(participant()), 'guest · local · 127.0.0.1');
        assert.equal(participantDetail(participant({ role: 'host', scope: 'remote', remoteAddress: '' })), 'host · remote');
    });

    it('lets only guests be removed, and says what it does', () => {
        assert.equal(canRemove(participant()), true);
        assert.equal(canRemove(participant({ role: 'host' })), false);
        assert.equal(canRemove(participant({ role: 'host', scope: 'remote' })), true, 'a guest who was given the role (#1376)');
        assert.match(removeQuestion(participant({ scope: 'remote' })), /link will not work for them again/);
        assert.match(removeQuestion(participant()), /on this computer/);
        assert.equal(removeOutcome(participant(), { removed: true, keptOut: true }), 'Ada was removed, and cannot come back in with the link.');
        assert.equal(removeOutcome(participant(), { removed: true, keptOut: false }), 'Ada was removed from the session.');
        assert.equal(removeOutcome(participant(), { removed: false, reason: 'host' }), 'The host of the session cannot be removed.');
        assert.equal(removeOutcome(participant(), { removed: false, reason: 'gone' }), 'Ada had already left the session.');
    });

    it('offers only the actions that apply', () => {
        const ids = (info: ServerInfo): string[] => serverActions(info).map((item) => item.action);
        assert.deepEqual(ids(server()), ['open-browser', 'copy-local', 'share', 'stop']);
        assert.deepEqual(ids(server({ lanUrl: 'http://192.168.1.4:3000' })), ['open-browser', 'copy-local', 'copy-lan', 'share', 'stop']);
        assert.deepEqual(ids(server({ share: { status: 'shared', pendingRequests: 0 } })), ['open-browser', 'copy-local', 'copy-invitation', 'stop-sharing', 'stop']);
        assert.deepEqual(ids(server({ share: { status: 'starting', pendingRequests: 0 } })), ['open-browser', 'copy-local', 'stop-sharing', 'stop']);
        assert.deepEqual(ids(server({ share: { status: 'error', pendingRequests: 0 } })), ['open-browser', 'copy-local', 'share', 'stop']);
    });

    it('asks before stopping a server, naming its guests', () => {
        const stop = serverActions(server({ participants: [participant(), participant({ role: 'host' })] })).find((item) => item.action === 'stop');
        assert.match(stop?.confirm ?? '', /Stop the server ide \(port 3000\)\?\n\nThe guest connected/);
        assert.equal(serverActions(server()).find((item) => item.action === 'share')?.confirm, undefined);
    });

    it('reports Stop all', () => {
        assert.equal(stopAllOutcome({ requested: 2, stopped: 2 }), 'Stopped 2 servers.');
        assert.equal(stopAllOutcome({ requested: 1, stopped: 1 }), 'Stopped 1 server.');
        assert.match(stopAllOutcome({ requested: 3, stopped: 2 }), /Stopped 2 of 3/);
        assert.equal(stopAllOutcome({ requested: 0, stopped: 0 }), 'No server was running.');
    });
});
