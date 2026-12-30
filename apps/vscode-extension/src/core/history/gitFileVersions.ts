import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { GitRepositoryService } from './gitRepositoryService';
import type { ComparisonSource } from './historicalComparisonModels';
import { withRepositorySizes } from './workingCopySizes';

type Row = Record<string, unknown>;

/** The functions of a file in one source; `missing` when the source has no such file. */
export interface FileVersion {
    readonly rows: Row[];
    readonly missing: boolean;
}

/** The part of GitRepositoryService that reads one file at a time. */
export type FileVersionRepository = Pick<GitRepositoryService, 'findFileBlob' | 'writeFileBlob' | 'releaseFileBlob' | 'listCrlfCheckouts'>;

/** Versions kept, the least recently used dropped first: some movies of 96 frames. */
const MAX_CACHED_VERSIONS = 400;

/**
 * The versions of one file along the history of a project, for the Git
 * analyses drilled into a file. A version is known by its content, so the
 * commits of a movie that did not touch the file share one analysis.
 */
export class GitFileVersions {
    private readonly cache = new Map<string, Row[]>();
    private readonly running = new Map<string, Promise<Row[]>>();

    public constructor(
        private readonly git: FileVersionRepository,
        private readonly analyze: (filePath: string) => Promise<Row[]>,
    ) {}

    /** `relativePath` is the file inside the analysed folder; `filePath` is where the working copy has it. */
    public async read(source: ComparisonSource, relativePath: string, filePath: string): Promise<FileVersion> {
        if (source.kind === 'workingCopy') {
            return this.readWorkingCopy(relativePath, filePath);
        }
        const blob = await this.git.findFileBlob(source.commitSha, relativePath);
        if (!blob) {
            return { rows: [], missing: true };
        }
        const rows = await this.once(`${blob}\0${path.basename(relativePath)}`, async () => {
            try {
                return await this.analyze(await this.git.writeFileBlob(blob, relativePath));
            } finally {
                await this.git.releaseFileBlob(blob).catch(() => undefined);
            }
        });
        return { rows, missing: false };
    }

    public clear(): void {
        this.cache.clear();
    }

    private async readWorkingCopy(relativePath: string, filePath: string): Promise<FileVersion> {
        let content: Buffer;
        try {
            content = await fs.promises.readFile(filePath);
        } catch {
            return { rows: [], missing: true };
        }
        const hash = crypto.createHash('sha256').update(content).digest('hex');
        const rows = await this.once(`disk:${hash}\0${filePath}`, () => this.analyze(filePath));
        const lineEndings = {
            listCrlfCheckouts: async () => new Set((await this.git.listCrlfCheckouts()).has(relativePath) ? [''] : []),
        };
        return { rows: await withRepositorySizes(lineEndings, rows, filePath, 'file'), missing: false };
    }

    /** One analysis per version, however many sources have it. */
    private async once(key: string, analyze: () => Promise<Row[]>): Promise<Row[]> {
        const known = this.cache.get(key);
        if (known) {
            this.remember(key, known);
            return known;
        }
        const pending = this.running.get(key);
        if (pending) {
            // Stopped with the jump that asked for it: this one asks again.
            return pending.catch(() => this.once(key, analyze));
        }
        const run = analyze();
        this.running.set(key, run);
        try {
            const rows = await run;
            this.remember(key, rows);
            return rows;
        } finally {
            if (this.running.get(key) === run) {
                this.running.delete(key);
            }
        }
    }

    private remember(key: string, rows: Row[]): void {
        this.cache.delete(key);
        this.cache.set(key, rows);
        if (this.cache.size > MAX_CACHED_VERSIONS) {
            this.cache.delete(this.cache.keys().next().value as string);
        }
    }
}
