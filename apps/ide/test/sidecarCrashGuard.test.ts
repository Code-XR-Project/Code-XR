import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CRASH_REPORT_LIMIT, installCrashGuard } from '../src/sidecar/crashGuard.ts';
import { RpcPeer } from '../src/sidecar/rpc.ts';

const GUARD_URL = pathToFileURL(path.resolve(import.meta.dirname, '../src/sidecar/crashGuard.ts')).href;

describe('the sidecar survives errors nobody caught (O1, #503)', () => {
    it('logs a notification handler that returns a rejected promise, and one that throws', async () => {
        const logged: string[] = [];
        const peer = new RpcPeer({ write: () => {} }, (message) => logged.push(message));
        peer.onNotification('menu.click', async () => {
            await Promise.resolve();
            throw new Error('the dialog failed');
        });
        peer.onNotification('window.event', () => {
            throw new Error('sync failure');
        });
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            peer.receive('{"jsonrpc":"2.0","method":"menu.click","params":{"id":"x"}}');
            peer.receive('{"jsonrpc":"2.0","method":"window.event","params":{}}');
            await new Promise((resolve) => setTimeout(resolve, 10));
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
        assert.deepEqual(unhandled, []);
        assert.deepEqual(logged.sort(), [
            'The notification menu.click failed: Error: the dialog failed',
            'The notification window.event failed: Error: sync failure',
        ]);
    });

    it('reports both kinds of error, survives a failing reporter and stops after the limit', () => {
        const target = new EventEmitter();
        const reports: Array<{ message: string; error: unknown }> = [];
        let throwOnce = true;
        installCrashGuard(target, (message, error) => {
            reports.push({ message, error });
            if (throwOnce) {
                throwOnce = false;
                throw new Error('stderr is gone');
            }
        });
        const rejection = new Error('rejected');
        target.emit('unhandledRejection', rejection);
        target.emit('uncaughtException', new Error('thrown'));
        assert.equal(reports.length, 2);
        assert.equal(reports[0]?.error, rejection);
        assert.match(reports[0]?.message ?? '', /keeps running/);
        assert.match(reports[1]?.message ?? '', /not caught/);
        for (let index = 0; index < CRASH_REPORT_LIMIT + 10; index++) {
            target.emit('unhandledRejection', new Error(`flood ${index}`));
        }
        assert.equal(reports.length, CRASH_REPORT_LIMIT);
        assert.match(reports.at(-1)?.message ?? '', /further errors are not reported/);
    });

    it('keeps a real Node process alive after an unhandled rejection and an uncaught exception', async () => {
        const script = [
            `import { installCrashGuard } from ${JSON.stringify(GUARD_URL)};`,
            'installCrashGuard(process, (message, error) => process.stderr.write(`${message} ${String(error)}\\n`));',
            "void Promise.reject(new Error('background task'));",
            "setTimeout(() => { throw new Error('timer'); }, 0);",
            "setTimeout(() => { process.stdout.write('alive'); process.exit(0); }, 100);",
        ].join('\n');
        const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
            execFile(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { timeout: 10_000 }, (error, out, err) => {
                if (error) {
                    reject(new Error(`${error.message}\n${err}`));
                } else {
                    resolve({ stdout: out, stderr: err });
                }
            });
        });
        assert.equal(stdout, 'alive');
        assert.match(stderr, /background task/);
        assert.match(stderr, /timer/);
    });
});
