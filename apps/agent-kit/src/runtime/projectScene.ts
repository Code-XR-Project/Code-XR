import * as fs from 'node:fs';
import type { AnalysisDepth } from '@codexr/core/agent-context/agentActions';
import { SceneLink, askSceneLink, type SceneLinkAddress, type SceneLinkAnswer, type SceneLinkRequest } from './sceneLink';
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

export class ProjectScene {
    private readonly sceneFile: string;
    private readonly servedHere: () => boolean;
    private answer: ((request: SceneLinkRequest) => Promise<string>) | null = null;
    private link: SceneLink | null = null;
    private answering = false;

    /** `servedHere`: whether this process serves the project's scene now. */
    public constructor(sceneFile: string, servedHere: () => boolean) {
        this.sceneFile = sceneFile;
        this.servedHere = servedHere;
    }

    /** How this process answers the project's other chats while it serves the scene. */
    public setAnswer(answer: (request: SceneLinkRequest) => Promise<string>): void {
        this.answer = answer;
    }

    /** Whether what runs now was asked by another chat. */
    public get answeringOther(): boolean {
        return this.answering;
    }

    /** From now on the other chats can ask here, when there is who answers them. */
    public async openLink(): Promise<void> {
        // Without it another chat starts a scene of its own, as before.
        this.link ??= this.answer && await SceneLink.open((asked) => this.answerOther(asked)).catch(() => null);
    }

    public closeLink(): void {
        this.link?.close();
    }

    private async answerOther(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        if (!this.servedHere() || !this.answer) {
            return null;
        }
        // The scene stays with the chat that opened it: when the other one ends, it does not.
        this.answering = true;
        try {
            return await this.answer(request);
        } finally {
            this.answering = false;
        }
    }

    /** Asks the process that serves the project's scene; null when this one does, nobody does, or it does not answer. */
    public async askOwner(request: SceneLinkRequest): Promise<SceneLinkAnswer> {
        const record = this.recordOfOther();
        return record?.link ? askSceneLink(record.link, request) : null;
    }

    /**
     * Before this process starts the project's scene: the one of a process
     * that did not answer goes first, so there are never two and the port is
     * free. It is closing with its chat, or a version from before the link.
     */
    public async replaceOther(): Promise<void> {
        const record = this.recordOfOther();
        if (!record) {
            return;
        }
        // Serving nothing, it is another program with the number of a process that is gone.
        const serves = async (): Promise<boolean> => isProcessAlive(record.pid) && await servesPage(record.url);
        // One from before the link is not closing on its own.
        for (let waited = 0; record.link && waited < OTHER_CLOSING_MS && await serves(); waited += 100) {
            await new Promise((resolve) => { setTimeout(resolve, 100); });
        }
        if (await serves()) {
            await stopSceneProcess(this.sceneFile, { selfPid: process.pid });
        }
    }

    /** Whether another process serves the project's scene now. */
    public async servedByOther(): Promise<boolean> {
        const record = this.recordOfOther();
        return !!record && sceneAnswers(record);
    }

    private recordOfOther(): SceneRecord | null {
        const record = this.servedHere() ? null : readSceneRecord(this.sceneFile);
        return record?.pid === process.pid ? null : record;
    }

    /** Writes the scene this process serves, opened by `sessionId`'s chat, or takes its record away. */
    public async write(scene: SceneRecord | null, sessionId: string | null): Promise<void> {
        if (scene) {
            const owner: SceneOwner = { sessionId, ancestors: processAncestors(process.pid, 3) };
            await writeSceneRecord(this.sceneFile, { ...scene, owner, ...(this.link ? { link: this.link.address } : {}) });
        } else if ((readSceneRecord(this.sceneFile)?.pid ?? process.pid) === process.pid) {
            // Never another process' one.
            await fs.promises.rm(this.sceneFile, { force: true });
        }
    }
}
