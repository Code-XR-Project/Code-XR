import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * A model that runs on this machine: speech-to-text (localSpeech.ts) and
 * Code-XR's own voice (localVoice.ts). It is downloaded only when asked, into
 * `<model>.partial` and moved into place with a marker once every file is
 * there and checked, and its engine is loaded on first use and asked one thing
 * at a time. What differs between the two (the files, their check, the engine
 * and how it is warmed) is the `LocalModelSpec` each one gives.
 * Erasable TypeScript only: the Code-XR IDE strips the types.
 */

export type LocalModelState = 'absent' | 'downloading' | 'ready' | 'failed' | 'unavailable';

export interface LocalModelStatus {
    readonly state: LocalModelState;
    readonly received?: number;
    readonly total?: number;
    readonly detail?: string;
    readonly model: { readonly label: string; readonly megabytes: number; readonly source: string; readonly licence: string };
}

export interface LocalModelSpec<Engine> {
    /** What a refusal calls it: "the voice" in "the voice is absent". */
    readonly name: string;
    readonly summary: LocalModelStatus['model'];
    readonly engineFile: string;
    readonly modelDir: string;
    /** The files that must be in `modelDir`, relative to it. */
    readonly files: readonly string[];
    /** The size to announce while it downloads, in bytes. */
    readonly expectedBytes: number;
    /** Downloads and checks every file into `folder`; answers what the marker keeps. */
    fetchFiles(folder: string, onBytes: (count: number) => void): Promise<Record<string, unknown>>;
    /** Runs once the model is in place. */
    installed?(): void;
    loadEngine(): Promise<Engine>;
    /** A first run that makes the next one fast; without it, warming only loads the engine. */
    firstRun?(engine: Engine): Promise<unknown>;
}

const COMPLETE_MARKER = '.complete.json';
const PROGRESS_EVERY_MS = 250;

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/** One file to `target`, counting bytes through `onBytes`. */
export async function downloadFile(fetchImpl: typeof fetch, url: string, target: string, onBytes: (count: number) => void, hash?: crypto.Hash): Promise<number> {
    const response = await fetchImpl(url, { redirect: 'follow' });
    if (!response.ok || !response.body) {
        throw new Error(`${url} answered HTTP ${response.status}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const out = fs.createWriteStream(target);
    // Heard from the start: a full disk speaks while the next piece is on its way, and nobody listening ends the process (#1302).
    let failure: Error | null = null;
    const closed = new Promise<void>((resolve) => {
        out.once('error', (error) => { failure = error; });
        out.once('close', () => resolve());
    });
    let written = 0;
    const reader = response.body.getReader();
    try {
        while (!failure) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            written += value.byteLength;
            hash?.update(value);
            onBytes(value.byteLength);
            if (!out.write(value)) {
                await Promise.race([closed, new Promise<void>((resolve) => out.once('drain', () => resolve()))]);
            }
        }
    } finally {
        // Wait for 'close', not just 'finish': on Windows the directory cannot be renamed while the file is still open.
        out.end();
        await closed;
    }
    if (failure) {
        void reader.cancel().catch(() => undefined);
        throw failure;
    }
    if (written === 0) {
        throw new Error(`${url} was empty`);
    }
    return written;
}

export class LocalModel<Engine> {
    private readonly spec: LocalModelSpec<Engine>;
    private downloading: Promise<LocalModelStatus> | null = null;
    private received = 0;
    private lastError = '';
    private engine: Promise<Engine> | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private warmed = false;

    constructor(spec: LocalModelSpec<Engine>) {
        this.spec = spec;
    }

    public status(): LocalModelStatus {
        const model = this.spec.summary;
        if (!fs.existsSync(this.spec.engineFile)) {
            return { state: 'unavailable', detail: 'the speech engine is not installed with this build', model };
        }
        if (this.downloading) {
            return { state: 'downloading', received: this.received, total: Math.max(this.spec.expectedBytes, this.received), model };
        }
        if ([COMPLETE_MARKER, ...this.spec.files].every((file) => fs.existsSync(path.join(this.spec.modelDir, file)))) {
            return { state: 'ready', model };
        }
        return this.lastError ? { state: 'failed', detail: this.lastError, model } : { state: 'absent', model };
    }

    /** Single flight; `onProgress` gets each status while it runs. */
    public download(onProgress?: (status: LocalModelStatus) => void): Promise<LocalModelStatus> {
        const current = this.status();
        if (current.state === 'ready' || current.state === 'unavailable' || this.downloading) {
            return this.downloading ?? Promise.resolve(current);
        }
        this.received = 0;
        this.lastError = '';
        const run = this.install(onProgress).catch((error: unknown) => {
            this.downloading = null;
            this.lastError = `the download failed: ${errorText(error)}`;
            fs.rmSync(`${this.spec.modelDir}.partial`, { recursive: true, force: true });
            return this.status();
        });
        this.downloading = run;
        return run;
    }

    /** Asks the engine once every earlier question has its answer (it takes one at a time). */
    public ask<Answer>(question: (engine: Engine) => Promise<Answer>): Promise<Answer> {
        const state = this.status().state;
        if (state !== 'ready') {
            return Promise.reject(new Error(`${this.spec.name} is ${state}`));
        }
        const run = this.queue.then(() => this.loaded()).then(question);
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** Gets the engine ready in the background, so the first real question does not wait for it; a no-op once done or while the model is not ready. */
    public warm(): void {
        if (this.warmed || this.status().state !== 'ready') {
            return;
        }
        this.warmed = true;
        const run = this.queue.then(() => this.loaded()).then((engine) => this.spec.firstRun?.(engine));
        this.queue = run.catch(() => {
            this.warmed = false;
        });
    }

    private async install(onProgress?: (status: LocalModelStatus) => void): Promise<LocalModelStatus> {
        const { modelDir } = this.spec;
        const partial = `${modelDir}.partial`;
        fs.rmSync(partial, { recursive: true, force: true });
        let reportedAt = 0;
        const marker = await this.spec.fetchFiles(partial, (count) => {
            this.received += count;
            if (Date.now() - reportedAt >= PROGRESS_EVERY_MS) {
                reportedAt = Date.now();
                onProgress?.(this.status());
            }
        });
        fs.writeFileSync(path.join(partial, COMPLETE_MARKER), JSON.stringify({ ...marker, at: new Date().toISOString() }));
        fs.rmSync(modelDir, { recursive: true, force: true });
        fs.renameSync(partial, modelDir);
        this.spec.installed?.();
        this.downloading = null;
        this.warm();
        return this.status();
    }

    private loaded(): Promise<Engine> {
        this.engine ??= Promise.resolve().then(() => this.spec.loadEngine()).catch((error: unknown) => {
            this.engine = null;
            throw error;
        });
        return this.engine;
    }
}

/** One service per host's paths (an install and a storage folder), made on first use. */
export function onePerHost<Service>(create: (folders: { engineDir: string; modelRoot: string }) => Service): (paths: { installRoot: string; globalStorageDir: string }) => Service {
    const services = new Map<string, Service>();
    return (paths) => {
        const key = `${paths.installRoot}\u0000${paths.globalStorageDir}`;
        let service = services.get(key);
        if (!service) {
            service = create({ engineDir: path.join(paths.installRoot, 'dist', 'speech'), modelRoot: path.join(paths.globalStorageDir, 'speech-models') });
            services.set(key, service);
        }
        return service;
    };
}
