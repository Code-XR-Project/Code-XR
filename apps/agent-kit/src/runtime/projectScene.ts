import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AnalysisDepth } from '@codexr/core/agent-context/agentActions';
import { SceneLink, SilentLinkError, askSceneLink, type SceneLinkAddress, type SceneLinkAnswer, type SceneLinkRequest } from './sceneLink';
import { isProcessAlive, processAncestors, sceneAnswers, servesPage, stopSceneProcess, writeSceneRecord, type SceneOwner } from './sceneStop';

/**
 * One scene per project (#1188): the record that names the scene and the
 * process that serves it, which `codexr status` and the project's other chats
 * read, and the link where that process answers them.
 */

/** What `codexr status` reads from another process. */
export interface SceneRecord {
    readonly url: string;
    readonly serverId: string;
    readonly target: string;
    readonly analysisDir: string | null;
    readonly depth: AnalysisDepth;
    readonly files: number | null;
    readonly pid: number;
    readonly startedAt: string;
    /** Which agent session started it, for the plugin's SessionEnd hook (#1126). */
    readonly owner?: SceneOwner;
    /** Where the project's other chats ask for this scene (#1188). */
    readonly link?: SceneLinkAddress;
}

/** How long the process of a chat that ended may take to close its scene (main.ts gives it 5 s). */
const OTHER_CLOSING_MS = 6000;

/** The scene another `codexr` process serves for a project, when it is still alive. */
export function readSceneRecord(sceneFile: string, alive: (pid: number) => boolean = isProcessAlive): SceneRecord | null {
    try {
        const record = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as SceneRecord;
        return typeof record.url === 'string' && typeof record.pid === 'number' && alive(record.pid) ? record : null;
    } catch {
        return null;
    }
}

/** The same, once its scene was seen to be there: the number of a killed process may be another program's by now (#1260). */
export async function findScene(sceneFile: string): Promise<SceneRecord | null> {
    const record = readSceneRecord(sceneFile);
    return record && await sceneAnswers(record) ? record : null;
}

/** What a record says while its scene is still being made (#1262): no address yet, but already who to ask. */
type StartingRecord = Pick<SceneRecord, 'pid' | 'startedAt' | 'owner' | 'link'> & { readonly url?: undefined };

/** The project's record, of a scene or of one being made, when its process is alive. */
function readRecord(sceneFile: string): SceneRecord | StartingRecord | null {
    try {
        const record = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as SceneRecord | StartingRecord;
        return isProcessAlive(record.pid) ? record : null;
    } catch {
        return null;
    }
}

/** How long a process that did not attend is left alone: the plugin asks on every Tab. */
const SILENCE_MS = 30_000;

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Who analyses without asking for the place (analyze_project) may write its record at the same moment. */
const SETTLE_MS = 100;

/** How long the window that has the claim may take to say in the record that it makes the scene. */
const CLAIM_MS = 10_000;

/** What another chat asks that does not need the scene that is being made: its own window answers. */
const waitsForScene = ({ tool, args }: SceneLinkRequest): boolean => (tool === 'run_command' ? !/^\s*(status|config)\b/i.test(String(args['args'] ?? '')) : args['event'] === 'settings');

export class ProjectScene {
    private readonly sceneFile: string;
    /** Only one window at a time holds this file, with its process number: who has it makes the scene (#1262). */
    private readonly claimFile: string;
    private claimed = false;
    private readonly servedHere: () => boolean;
    private answer: ((request: SceneLinkRequest) => Promise<string>) | null = null;
    private link: SceneLink | null = null;
    /** This process is making the project's scene. */
    private making: { readonly done: Promise<void>; readonly end: () => void } | null = null;
    private readonly asked = new AsyncLocalStorage<true>();
    /** The process that did not attend, and until when nobody asks it again. */
    private silent = { pid: 0, until: 0 };

    /** `servedHere`: whether this process serves the project's scene now. */
    public constructor(sceneFile: string, servedHere: () => boolean) {
        this.sceneFile = sceneFile;
        this.claimFile = `${sceneFile}.claim`;
        this.servedHere = servedHere;
    }

    /** How this process answers the project's other chats while it serves the scene. */
    public setAnswer(answer: (request: SceneLinkRequest) => Promise<string>): void {
        this.answer = answer;
    }

    /** Whether what runs now was asked by another chat. */
    public get answeringOther(): boolean {
        return this.asked.getStore() === true;
    }

    public closeLink(): void {
        this.link?.close();
    }

    private async answerOther(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        if (this.making && waitsForScene(request)) {
            await this.making.done;
        }
        // Who waits for the scene may go on under another id meanwhile (#1337).
        const heard = this.servedHere() || (this.making && request.args['event'] === 'goes-on');
        if (!heard || !this.answer) {
            return null;
        }
        // The scene stays with the chat that opened it: when the other one ends, it does not.
        return this.asked.run(true, this.answer, request);
    }

    /** Asks the process that serves the project's scene, or is making it; null when this one does, nobody does, or it does not answer. */
    public async askOwner(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        const record = this.recordOfOther();
        if (!record?.link || this.isSilent(record.pid)) {
            return null;
        }
        try {
            return await askSceneLink(record.link, request);
        } catch (error) {
            if (error instanceof SilentLinkError) {
                this.silent = { pid: record.pid, until: Date.now() + SILENCE_MS };
            }
            return null;
        }
    }

    private isSilent(pid: number): boolean {
        return this.silent.pid === pid && Date.now() < this.silent.until;
    }

    /** Whether another process serves the project's scene now, or is making it. */
    public async servedByOther(): Promise<boolean> {
        const record = this.recordOfOther(true);
        return !!record && sceneAnswers(record);
    }

    /**
     * This process is going to make the project's scene: the others wait for
     * it from now on. Unless another one has the place, which stays with it.
     */
    public async begin(): Promise<void> {
        if (!this.making) {
            const taken = await this.servedByOther();
            this.markMaking();
            if (!taken) {
                await this.writeStarting();
            }
        }
    }

    /** Whether the scene that began here is not there yet. */
    public get isMaking(): boolean {
        return this.making !== null;
    }

    /**
     * Before `/code-xr` makes the project's scene here: the one of a process
     * that did not answer goes first, so there are never two and the port is
     * free. It is closing with its chat, or a version from before the link.
     * One that is suspended (Ctrl+Z) or hangs keeps its scene and loses only
     * the place: the person may go back to that window (#1263).
     * False when another window took the place meanwhile: it is the one to ask.
     */
    public async takePlace(): Promise<boolean> {
        if (!await this.claim()) {
            return false;
        }
        try {
            return await this.makeHere();
        } catch (error) {
            // The record could not be written: the place is left for who asks next (#1334).
            await this.endMaking();
            throw error;
        }
    }

    /** With the claim: sees off a scene nobody answers for and says that this one is being made. */
    private async makeHere(): Promise<boolean> {
        const record = this.recordOfOther();
        if (record && this.isSilent(record.pid)) {
            // Nothing to wait for.
        } else if (record?.url) {
            await this.replace(record);
        } else if (record && await sceneAnswers(record)) {
            await this.unclaim();
            return false;
        }
        this.markMaking();
        await this.writeStarting();
        await pause(SETTLE_MS);
        if (this.recordOfOther(true)) {
            await this.endMaking();
            return false;
        }
        return true;
    }

    /** False once another window holds the claim and its record says so: it is the one to ask. */
    private async claim(): Promise<boolean> {
        for (let waited = 0; !this.claimed; waited += 50) {
            const holder = await this.claimHolder();
            if (holder === null) {
                await fs.promises.mkdir(path.dirname(this.claimFile), { recursive: true });
                await fs.promises.writeFile(this.claimFile, String(process.pid), { flag: 'wx' }).then(() => { this.claimed = true; }, () => undefined);
            } else if ((holder > 0 && !isProcessAlive(holder)) || this.isSilent(holder) || waited >= CLAIM_MS) {
                await fs.promises.rm(this.claimFile, { force: true }).catch(() => undefined);
            } else if (this.recordOfOther(true)?.pid === holder) {
                return false;
            }
            if (!this.claimed) {
                if (waited >= 2 * CLAIM_MS) {
                    // A folder that cannot be written: as if there were no claims.
                    return true;
                }
                await pause(50);
            }
        }
        return true;
    }

    /** The process that holds the claim; 0 while it is writing its number, null when nobody does. */
    private claimHolder(): Promise<number | null> {
        return fs.promises.readFile(this.claimFile, 'utf8').then((text) => Number(text) || 0, (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : 0));
    }

    private async unclaim(): Promise<void> {
        if (this.claimed && await this.claimHolder() === process.pid) {
            await fs.promises.rm(this.claimFile, { force: true }).catch(() => undefined);
        }
        this.claimed = false;
    }

    /** Whether what this process writes of its scene is the project's: not when another took the place while it was suspended. */
    public async holdsPlace(): Promise<boolean> {
        return this.isMaking || !await this.servedByOther();
    }

    /** Whether the record names another process, also one that does not answer now. */
    public hasOther(): boolean {
        return this.recordOfOther() !== null;
    }

    private async replace(record: SceneRecord): Promise<void> {
        // Serving nothing, it is another program with the number of a process that is gone.
        const serves = async (): Promise<boolean> => isProcessAlive(record.pid) && await servesPage(record.url);
        // One from before the link is not closing on its own.
        for (let waited = 0; record.link && waited < OTHER_CLOSING_MS && await serves(); waited += 100) {
            await pause(100);
        }
        if (await serves()) {
            await stopSceneProcess(this.sceneFile, { selfPid: process.pid });
        }
    }

    /** The record of another process; none when the scene is this one's, unless `whateverIsHere`. */
    private recordOfOther(whateverIsHere = false): SceneRecord | StartingRecord | null {
        const record = !whateverIsHere && (this.making || this.servedHere()) ? null : readRecord(this.sceneFile);
        return record?.pid === process.pid ? null : record;
    }

    private markMaking(): void {
        if (!this.making) {
            let end = (): void => undefined;
            const done = new Promise<void>((resolve) => { end = resolve; });
            this.making = { done, end };
        }
    }

    private async endMaking(): Promise<void> {
        this.making?.end();
        this.making = null;
        await this.unclaim();
    }

    private async writeStarting(): Promise<void> {
        await this.writeRecord({ pid: process.pid, startedAt: new Date().toISOString() }, null);
    }

    private async writeRecord(record: SceneRecord | StartingRecord, sessionId: string | null): Promise<void> {
        // Without a link another chat starts a scene of its own, as before.
        this.link ??= this.answer && await SceneLink.open((asked) => this.answerOther(asked)).catch(() => null);
        const owner: SceneOwner = { sessionId, ancestors: processAncestors(process.pid, 3) };
        await writeSceneRecord(this.sceneFile, { ...record, owner, ...(this.link ? { link: this.link.address } : {}) });
    }

    /** Writes the scene this process serves, opened by `sessionId`'s chat, or takes its record away. Who waited for it is answered. */
    public async write(scene: SceneRecord | null, sessionId: string | null): Promise<void> {
        try {
            if (scene) {
                await this.writeRecord(scene, sessionId);
            } else if (!this.recordOfOther(true)) {
                // Never another process' one.
                await fs.promises.rm(this.sceneFile, { force: true });
            }
        } finally {
            await this.endMaking();
        }
    }
}
