import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

/** Which process started which one: whose terminal a chat runs in, whose chat a hook belongs to. */

/** The parent of a process, or null where it cannot be read (Windows, a process gone). */
export function parentPid(pid: number): number | null {
    if (pid === process.pid) {
        return process.ppid;
    }
    try {
        // /proc/<pid>/stat: "pid (comm) state ppid …"; comm may hold spaces and parentheses.
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
    } catch {
        // No /proc (macOS): ask ps.
    }
    if (process.platform === 'win32') {
        return null;
    }
    try {
        const ppid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 500 }).trim());
        return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
    } catch {
        return null;
    }
}

/** A process' ancestors, nearest first, at most `depth`, stopping before init (pid 1). */
export function processAncestors(pid: number, depth = 6, parentOf: (pid: number) => number | null = parentPid): number[] {
    const out: number[] = [];
    let current: number | null = pid;
    while (out.length < depth && current !== null) {
        current = parentOf(current);
        if (current === null || current <= 1 || out.includes(current)) {
            break;
        }
        out.push(current);
    }
    return out;
}

/** Every process with its parent, from one listing; null where it cannot be had. */
function windowsParents(): Promise<Map<number, number> | null> {
    const query = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
            resolve(error ? null : parentsFromListing(stdout));
        });
    });
}

/** `<pid> <parent>` lines as a map. */
export function parentsFromListing(listing: string): Map<number, number> {
    const parents = new Map<number, number>();
    for (const [, pid, parent] of listing.matchAll(/^\s*(\d+)\s+(\d+)\s*$/gm)) {
        parents.set(Number(pid), Number(parent));
    }
    return parents;
}

/** The ancestors of a process on every system; Windows has no cheap question for one process, so it is asked for all of them. */
export async function ancestorsOf(pid: number, depth = 8): Promise<number[]> {
    if (process.platform !== 'win32') {
        return processAncestors(pid, depth);
    }
    const parents = await windowsParents();
    return parents ? processAncestors(pid, depth, (child) => parents.get(child) ?? null) : [];
}

/**
 * Whether a process is the one its terminal gives the keys to. One suspended
 * with Ctrl+Z is alive, but the shell reads them. False when it cannot be
 * known; Windows does not suspend.
 */
export function isInForeground(pid: number): Promise<boolean> {
    if (process.platform === 'win32') {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        // `+`: in the foreground process group of its terminal; `T`: stopped.
        execFile('ps', ['-o', 'stat=', '-p', String(pid)], { timeout: 1000 }, (error, stdout) => {
            resolve(!error && stdout.includes('+') && !/^\s*T/i.test(stdout));
        });
    });
}
