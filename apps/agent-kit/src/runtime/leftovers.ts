import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getSweptStorageFolders } from '@codexr/core/analysis/launch/storageFolders';
import { isSameOrInside } from '@codexr/core/common/containment';
import { LINK_SOCKET } from './sceneLink';
import { linkIsAttended, readRawSceneRecord } from './sceneStop';

/**
 * What a scene leaves on disk (#1268). Each analysis writes about 4 MB in the
 * project's storage: its process deletes them when the scene closes. Those of
 * a process that was killed go later, when another one starts its scene. A
 * window cannot know every scene of the others, so each keeps the date of its
 * own folder recent, and only the ones nobody has touched for a day go.
 */

const ABANDONED_MS = 24 * 3600 * 1000;
const TOUCH_MS = 3600 * 1000;
/** The log starts again over this; the previous one is kept. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

const ageOf = (file: string): number => Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());

/** Where scenes keep folders of their own: the analyses, and what the dependency graph remembers of each (dependencyGraphService.ts). */
const GRAPHS = 'dependency-graphs';
const KEPT_FOLDERS = [...getSweptStorageFolders(), GRAPHS];

/** A scene's folders: its analysis, and what its session's dependency graph remembers. */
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
        return [analysisDir, sessionId && path.join(this.storageDir, GRAPHS, sessionId)]
            .filter((folder): folder is string => !!folder && KEPT_FOLDERS.some((name) => path.dirname(path.resolve(folder)) === path.join(this.storageDir, name)));
    }

    /** This scene is open here. */
    public keep(scene: SceneFolders): void {
        clearInterval(this.touching ?? undefined);
        this.touching = setInterval(() => {
            const now = new Date();
            this.foldersOf(scene).forEach((folder) => { fs.promises.utimes(folder, now, now).catch(() => undefined); });
        }, TOUCH_MS).unref();
    }

    /** This scene is closed. */
    public async remove(scene: SceneFolders): Promise<void> {
        clearInterval(this.touching ?? undefined);
        await Promise.all(this.foldersOf(scene).map(removeFolder));
    }

    /** Once per process: what killed ones left. */
    public async sweep(): Promise<void> {
        if (this.swept) {
            return;
        }
        this.swept = true;
        const open = (readRawSceneRecord(this.sceneFile) as { analysisDir?: string | null } | null)?.analysisDir;
        for (const name of KEPT_FOLDERS) {
            const root = path.join(this.storageDir, name);
            for (const folder of (await namesIn(root)).map((entry) => path.join(root, entry))) {
                if (ageOf(folder) > ABANDONED_MS && !(open && isSameOrInside(folder, open))) {
                    await removeFolder(folder);
                }
            }
        }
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
