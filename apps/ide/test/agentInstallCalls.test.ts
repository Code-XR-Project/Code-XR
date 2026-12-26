import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AgentAccounts } from '../src/main/agentSessions/agentAccounts.ts';
import type { AgentSessionServiceOptions } from '../src/main/agentSessions/agentSessionPorts.ts';
import type { AgentSessionMessage } from '../src/shared/agentSession.ts';

/** AF2: what the windows hear while a preset is installed or removed: only once the person confirmed. */

type Confirm = (...about: never[]) => Promise<boolean>;

function accounts(run: (confirm: Confirm, onLine: (line: string) => void) => Promise<boolean>) {
    const heard: AgentSessionMessage[] = [];
    const forgotten: string[] = [];
    const call = (_id: unknown, confirm: Confirm, onLine: (line: string) => void): Promise<boolean> => run(confirm, onLine);
    const options = {
        installer: { install: call, uninstall: call },
        catalog: { forget: (ref: string) => forgotten.push(ref) },
    } as unknown as AgentSessionServiceOptions;
    const service = new AgentAccounts(options, {
        broadcast: (message) => heard.push(message),
        connectAgent: () => assert.fail('no agent starts here'),
        withChatSync: (view) => Promise.resolve(view),
    });
    return { service, heard, forgotten };
}

for (const action of ['install', 'uninstall'] as const) {
    describe(`${action} of a preset`, () => {
        const start = (service: AgentAccounts, answer: boolean): Promise<boolean> => (action === 'install'
            ? service.installAgent('codex', () => Promise.resolve(answer))
            : service.uninstallAgent('codex', () => Promise.resolve(answer)));
        const progress = (extra: object): object => ({ kind: 'install-progress', presetId: 'codex', action, ...extra });

        it('streams the output, says it is done and refreshes the agents', async () => {
            const { service, heard, forgotten } = accounts(async (confirm, onLine) => {
                assert.equal(await confirm(), true);
                onLine('added 1 package');
                return true;
            });
            assert.equal(await start(service, true), true);
            assert.deepEqual(heard, [progress({ line: 'added 1 package' }), progress({ done: true }), { kind: 'agents-changed' }]);
            assert.deepEqual(forgotten, ['acp:codex']);
        });

        it('says nothing when the person refuses', async () => {
            const { service, heard, forgotten } = accounts((confirm) => confirm());
            assert.equal(await start(service, false), false);
            assert.deepEqual([heard, forgotten], [[], []]);
        });

        it('tells the failure once started, and passes it on', async () => {
            const { service, heard } = accounts(async (confirm) => {
                await confirm();
                throw new Error('npm failed');
            });
            await assert.rejects(start(service, true), /npm failed/);
            assert.deepEqual(heard, [progress({ done: true, error: 'npm failed' }), { kind: 'agents-changed' }]);
        });

        it('fails quietly before the person confirmed', async () => {
            const { service, heard } = accounts(() => Promise.reject(new Error('no registry')));
            await assert.rejects(start(service, true), /no registry/);
            assert.deepEqual(heard, []);
        });
    });
}
