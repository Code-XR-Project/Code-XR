/**
 * #399 (CI7): the running analyses as a host lists them, and closing one
 * (core/analysis/session/activeAnalyses.ts).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { activeAnalyses, serverOfSession, closeActiveAnalysis } = require('../../out/core/analysis/session/activeAnalyses.js');
const { UnifiedSessionRegistry } = require('../../out/core/analysis/session/sessionRegistry.js');
const { getActiveServerRegistry } = require('../../out/core/server/registry/activeServerRegistry.js');

function session(id, overrides = {}) {
    return {
        id, targetName: id, targetPath: `/work/${id}`, targetType: 'directory', analysisMode: 'XR', isDeep: true,
        status: 'monitoring', startTime: new Date(1000), ...overrides,
    };
}
const server = (id, sessionId, status = 'running') => ({ id, status, url: `http://127.0.0.1/${id}`, metadata: sessionId ? { sessionId } : {} });

test('#399 a session\'s server is the one registered with it, else the one it names', () => {
    const servers = [server('s1', 'a'), server('s2'), server('s3', 'c', 'stopped')];
    assert.equal(serverOfSession({ id: 'a' }, servers)?.id, 's1');
    assert.equal(serverOfSession({ id: 'b', serverId: 's2' }, servers)?.id, 's2');
    assert.equal(serverOfSession({ id: 'c' }, servers), undefined, 'a stopped server serves nothing');
    assert.equal(serverOfSession({ id: 'd' }, servers), undefined);
});

test('#399 every session that is not closed is listed, newest first, with its server', () => {
    const list = activeAnalyses([
        session('old', { startTime: new Date(1000) }),
        session('closed', { status: 'closed' }),
        session('broken', { status: 'error', error: 'Python failed.', startTime: new Date(3000) }),
        session('new', { startTime: new Date(2000), analysisMode: 'LivePanel', targetType: 'file', isDeep: false }),
    ], [server('s-old', 'old')]);
    assert.deepEqual(list.map((item) => item.id), ['broken', 'new', 'old']);
    assert.deepEqual(list[2], {
        id: 'old', name: 'old', targetPath: '/work/old', targetType: 'directory', analysisMode: 'XR', isDeep: true,
        status: 'monitoring', startedAt: 1000, serverId: 's-old', url: 'http://127.0.0.1/s-old', error: null,
    });
    assert.equal(list[0].error, 'Python failed.');
    assert.equal(list[1].serverId, null);
});

test('#399 closing stops the session\'s server, or closes a session with none, and refuses one that is gone', async () => {
    const sessions = UnifiedSessionRegistry.getInstance(null);
    const servers = getActiveServerRegistry();
    const original = { getSession: sessions.getSession, closeSession: sessions.closeSession, byStatus: servers.getServersByStatus };
    const store = new Map([['served', session('served')], ['alone', session('alone')], ['done', session('done', { status: 'closed' })]]);
    const closed = [];
    const stopped = [];
    sessions.getSession = (id) => store.get(id);
    sessions.closeSession = (id) => { closed.push(id); store.get(id).status = 'closed'; return true; };
    servers.getServersByStatus = () => [server('s-served', 'served')];
    try {
        assert.equal(await closeActiveAnalysis('served', async (id) => { stopped.push(id); return true; }), true);
        assert.deepEqual(stopped, ['s-served']);
        assert.deepEqual(closed, ['served'], 'closed even when the host\'s stop did not');
        assert.equal(await closeActiveAnalysis('alone', async () => assert.fail('no server to stop')), true);
        assert.deepEqual(closed, ['served', 'alone']);
        assert.equal(await closeActiveAnalysis('done'), false);
        assert.equal(await closeActiveAnalysis('missing'), false);
        store.set('stuck', session('stuck'));
        servers.getServersByStatus = () => [server('s-stuck', 'stuck')];
        assert.equal(await closeActiveAnalysis('stuck', async () => false), false, 'a server that would not stop');
        assert.equal(store.get('stuck').status, 'monitoring');
    } finally {
        sessions.getSession = original.getSession;
        sessions.closeSession = original.closeSession;
        servers.getServersByStatus = original.byStatus;
    }
});
