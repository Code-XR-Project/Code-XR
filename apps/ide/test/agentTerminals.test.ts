import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { AgentTerminals, type AgentProcessRegistry } from '../src/main/agentSessions/agentTerminals.ts';

/** O22 (#524): the commands agents run are reported to the core and stopped with their whole process group. */

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function recordingRegistry(): AgentProcessRegistry & { readonly tracked: Set<number>; readonly calls: string[] } {
    const tracked = new Set<number>();
    const calls: string[] = [];
    return {
        tracked,
        calls,
        track(pid) {
            tracked.add(pid);
            calls.push(`track ${pid}`);
        },
        untrack(pid) {
            tracked.delete(pid);
            calls.push(`untrack ${pid}`);
        },
    };
}

function terminals(processes: AgentProcessRegistry, output: (chunk: string) => void = () => undefined): AgentTerminals {
    return new AgentTerminals({
        root: os.tmpdir(),
        env: { ...process.env } as Record<string, string>,
        isInside: () => true,
        processes,
        events: { onOutput: (_id, chunk) => output(chunk) },
    });
}

const waitFor = async (condition: () => boolean, ms = 5000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!condition()) {
        if (Date.now() > deadline) {
            throw new Error('Timed out.');
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

describe('agent terminals: process cleanup (O22)', { skip: process.platform === 'win32' ? 'POSIX shells and process groups' : false }, () => {
    it('reports `sleep 60` to the registry and kills it when the chat stops', async () => {
        const registry = recordingRegistry();
        const host = terminals(registry);
        const id = host.create({ sessionId: 's', command: 'sleep', args: ['60'] });
        assert.equal(registry.tracked.size, 1);
        const [pid] = [...registry.tracked];
        assert.ok(pid !== undefined && alive(pid));
        await host.disposeAll();
        assert.equal(alive(pid), false, 'the shell and its sleep are gone');
        assert.deepEqual(registry.calls, [`track ${pid}`, `untrack ${pid}`]);
        assert.throws(() => host.output(id), /Unknown terminal/);
    });
    it('keeps a command the shell left in the background tracked until it is stopped', async () => {
        const registry = recordingRegistry();
        let output = '';
        const host = terminals(registry, (chunk) => {
            output += chunk;
        });
        const id = host.create({ sessionId: 's', command: 'sleep 60 > /dev/null 2>&1 & echo started:$!', args: [] });
        const [shell] = [...registry.tracked];
        assert.ok(shell !== undefined);
        await host.waitForExit(id);
        const sleeper = Number(/started:(\d+)/.exec(output)?.[1]);
        assert.ok(sleeper > 0 && alive(sleeper), 'the background sleep outlived its shell');
        // Still in the shell's process group: the core would kill it if the IDE crashed now.
        assert.equal(registry.tracked.has(shell), true);
        await host.release(id);
        await waitFor(() => !alive(sleeper));
        assert.equal(registry.tracked.size, 0);
    });
    it('forgets a command that ended with nothing left behind', async () => {
        const registry = recordingRegistry();
        const host = terminals(registry);
        const id = host.create({ sessionId: 's', command: 'echo', args: ['done'] });
        await host.waitForExit(id);
        assert.equal(registry.tracked.size, 0);
        await host.release(id);
    });
    it('ends with its shell when a background command keeps the output open', async () => {
        const host = terminals(recordingRegistry());
        const id = host.create({ sessionId: 's', command: 'sleep 20 & echo started', args: [] });
        const started = Date.now();
        assert.equal((await host.waitForExit(id)).exitCode, 0);
        assert.ok(Date.now() - started < 10_000, 'did not wait for the background command');
        assert.equal(host.output(id).output, 'started\n');
        await host.release(id);
    });
    it('keeps the last bytes of a long output, at the limit the agent asked for', async () => {
        const host = terminals(recordingRegistry());
        const id = host.create({ sessionId: 's', command: 'i=0; while [ $i -lt 400 ]; do echo "línea $i"; i=$((i+1)); done', args: [], outputByteLimit: 100 });
        await host.waitForExit(id);
        const { output, truncated } = host.output(id);
        assert.equal(truncated, true);
        assert.ok(Buffer.byteLength(output) <= 100 && Buffer.byteLength(output) > 90, output);
        assert.ok(output.endsWith('línea 399\n') && !output.includes('\uFFFD'));
        assert.deepEqual(host.snapshot(id), { output, truncated: true, exitCode: 0 });
        await host.release(id);
    });
    it('escalates to SIGKILL for a group that ignores SIGTERM', async () => {
        const registry = recordingRegistry();
        let output = '';
        const host = terminals(registry, (chunk) => {
            output += chunk;
        });
        host.create({ sessionId: 's', command: 'trap "" TERM; echo ready; sleep 60', args: [] });
        await waitFor(() => output.includes('ready'));
        const [pid] = [...registry.tracked];
        const started = Date.now();
        await host.disposeAll();
        assert.ok(Date.now() - started >= 1500, 'SIGTERM was given its grace period');
        assert.equal(alive(pid!), false);
    });
});
