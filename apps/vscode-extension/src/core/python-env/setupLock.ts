import * as fs from 'fs';
import * as path from 'path';

/**
 * One set-up of the Python environment at a time. Every editor window shares
 * the environment, and two that build it at once empty and fill the same
 * folder. The lock is a file its owner touches while it works, so one left by
 * a window that was closed or crashed is taken over.
 */

const LOCK_FILE = 'setup.lock';
const HEARTBEAT_MS = 5_000;
const STALE_MS = 30_000;
const POLL_MS = 500;

/** False for a process that ended; one that cannot be asked about counts as running. */
function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

/** Whether somebody holds the lock now. */
function isHeld(file: string): boolean {
    try {
        const pid = Number(fs.readFileSync(file, 'utf8'));
        const fresh = Date.now() - fs.statSync(file).mtimeMs < STALE_MS;
        // An empty file: its owner is writing it.
        return fresh && (!(pid > 0) || isRunning(pid));
    } catch {
        return false;
    }
}

function take(file: string): 'taken' | 'busy' {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (fs.existsSync(file) && !isHeld(file)) {
            fs.rmSync(file, { force: true });
        }
        fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
        return 'taken';
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            return 'busy';
        }
        throw error;
    }
}

async function waitWhile(busy: () => boolean, onWait: () => void): Promise<void> {
    let told = false;
    while (busy()) {
        if (!told) {
            told = true;
            onWait();
        }
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
}

/** Resolves once no other window is setting up; `onWait` is called if one is. */
export async function waitForSetup(folder: string, onWait: () => void): Promise<void> {
    const file = path.join(folder, LOCK_FILE);
    await waitWhile(() => isHeld(file), onWait);
}

/** Runs `task` while no other window sets up; `onWait` is called if it has to wait for one. */
export async function withSetupLock<T>(folder: string, onWait: () => void, task: () => Promise<T>): Promise<T> {
    const file = path.join(folder, LOCK_FILE);
    await waitWhile(() => take(file) === 'busy', onWait);
    const heartbeat = setInterval(() => {
        const now = new Date();
        fs.utimes(file, now, now, () => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
        return await task();
    } finally {
        clearInterval(heartbeat);
        fs.rmSync(file, { force: true });
    }
}
