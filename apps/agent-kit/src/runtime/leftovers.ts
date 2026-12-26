import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getSweptStorageFolders } from '@codexr/core/analysis/launch/storageFolders';
import { sweepPythonWorkFolders } from '@codexr/core/analysis/launch/workFolders';
import { isSameOrInside } from '@codexr/core/common/containment';
import { replaceFile } from '@codexr/core/common/replaceFile';
import { LINK_SOCKET } from './sceneLink';
import { isProcessAlive, linkIsAttended, readRawSceneRecord } from './sceneStop';

/**
 * What a scene leaves on disk (#1268). Each analysis writes about 4 MB in the
 * project's storage: its process deletes them when the scene closes. Those of
 * a process that was killed go later, when another one starts its scene:
 * each process says in `open-scenes/<pid>.json` which folders it uses, and
 * keeps their date recent. Only the ones that no living process uses and
 * nobody touched for a day go.
 */

const ABANDONED_MS = 24 * 3600 * 1000;
const TOUCH_MS = 3600 * 1000;
/** The log starts again over this; the previous one is kept. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

const ageOf = (file: string): number => Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());

/** Where scenes keep folders of their own: the analyses, and what the dependency graph remembers of each (dependencyGraphService.ts). */
const KEPT_FOLDERS = [...getSweptStorageFolders(), 'dependency-graphs'];
const OPEN_SCENES = 'open-scenes';

/** What names a scene's folders: its analysis, and the ones named after its session (dependency graph, historical comparison). */
export interface SceneFolders {
    readonly analysisDir: string | null;
    readonly sessionId: string | null;
}

const namesIn = (folder: string): Promise<string[]> => fs.promises.readdir(folder).catch(() => []);

/** An antivirus or an indexer may still be reading it on Windows; what stays is swept another day. */
const removeFolder = (folder: string): Promise<void> => fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);

export class Leftovers {
    private readonly storageDir: string;
    private readonly sceneFile: string;
    private swept = false;
    private touching: NodeJS.Timeout | null = null;

    public constructor(storageDir: string, sceneFile: string) {
        this.storageDir = storageDir;
        this.sceneFile = sceneFile;
    }

    private foldersOf({ analysisDir, sessionId }: SceneFolders): string[] {
        return [analysisDir, ...KEPT_FOLDERS.map((name) => sessionId && path.join(this.storageDir, name, sessionId))]
            .filter((folder): folder is string => !!folder && KEPT_FOLDERS.some((name) => path.dirname(path.resolve(folder)) === path.join(this.storageDir, name)));
    }

    /** This scene is open here. */
    public async keep(scene: SceneFolders): Promise<void> {
        clearInterval(this.touching ?? undefined);
        this.touching = setInterval(() => {
            const now = new Date();
            this.foldersOf(scene).forEach((folder) => { fs.promises.utimes(folder, now, now).catch(() => undefined); });
        }, TOUCH_MS).unref();
        await replaceFile(this.openFile(process.pid), JSON.stringify(this.foldersOf(scene))).catch(() => undefined);
    }

    private openFile(pid: number | string): string {
        return path.join(this.storageDir, OPEN_SCENES, `${pid}.json`);
    }

    /** The folders of the living processes; what dead ones said is forgotten. */
    private async foldersInUse(): Promise<string[]> {
        const recorded = (readRawSceneRecord(this.sceneFile) as { analysisDir?: string | null } | null)?.analysisDir;
        const inUse = recorded ? [recorded] : [];
        for (const pid of (await namesIn(path.join(this.storageDir, OPEN_SCENES))).map((name) => path.basename(name, '.json'))) {
            if (isProcessAlive(Number(pid))) {
                inUse.push(...await fs.promises.readFile(this.openFile(pid), 'utf8').then((text) => JSON.parse(text) as string[]).catch(() => []));
            } else {
                await fs.promises.rm(this.openFile(pid), { force: true }).catch(() => undefined);
            }
        }
        return inUse;
    }

    /** This scene is closed. */
    public async remove(scene: SceneFolders): Promise<void> {
        clearInterval(this.touching ?? undefined);
        await Promise.all([this.openFile(process.pid), ...this.foldersOf(scene)].map(removeFolder));
    }

    /** Once per process: what killed ones left. */
    public async sweep(): Promise<void> {
        if (this.swept) {
            return;
        }
        this.swept = true;
        const inUse = await this.foldersInUse();
        for (const name of KEPT_FOLDERS) {
            const root = path.join(this.storageDir, name);
            for (const folder of (await namesIn(root)).map((entry) => path.join(root, entry))) {
                if (ageOf(folder) > ABANDONED_MS && !inUse.some((used) => isSameOrInside(folder, used))) {
                    await removeFolder(folder);
                }
            }
        }
        await sweepPythonWorkFolders();
        // Windows has no file for a pipe.
        for (const socket of (await namesIn(os.tmpdir())).filter((entry) => LINK_SOCKET.test(entry)).map((entry) => path.join(os.tmpdir(), entry))) {
            if (ageOf(socket) > TOUCH_MS && !await linkIsAttended({ path: socket })) {
                await fs.promises.rm(socket, { force: true }).catch(() => undefined);
            }
        }
    }
}

/** Writes lines to a log that does not grow for ever, and whose failures (a full disk) never reach who logs. */
export function appendToLog(file: string): (line: string) => void {
    try {
        if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES) {
            fs.renameSync(file, `${file}.old`);
        }
    } catch {
        // Another window has it open: another day.
    }
    return (line) => {
        try {
            fs.appendFileSync(file, `${line}\n`);
        } catch {
            // Nowhere to say it.
        }
    };
}
