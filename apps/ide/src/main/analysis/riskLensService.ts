import fs from 'node:fs';
import path from 'node:path';
import { analysedFolderOf } from '@codexr/core/agent-context/analysisFiles';
import { fileRiskOrNull, findingLabel, readRiskSources, riskAgentPrompt, riskBriefingMarkdown, riskLensTitle, riskLensTooltip, type RiskSources } from '@codexr/core/agent-context/riskLens';
import type { RiskLensInfo } from '../../shared/riskLens.ts';

/**
 * #641: the risk lens (#637) for the IDE's Monaco editor. The assessment is
 * the shared one (`@codexr/core/agent-context/riskLens`, the same briefing the
 * agents get from get_file_risk); this module only reads it for the renderer,
 * which has no `fs`: one file of the window's analysis at a time, as plain data
 * (title, tooltip, findings, precautions, the "Ask agent" prompt).
 *
 * No polling and no Git: the analysis folder is read again only when one of
 * the files the lens reads changed (their modification times are the cache
 * key), and a watcher on the folder tells the window when that happens (the
 * forecast appearing when someone opens the Forecast mode, the dependency
 * graph or the evolution movie landing in the background, a refresh).
 */

/** The files the lens reads, relative to the analysis folder; their times are the cache key. */
const READ_FILES = ['data.json', 'dependency-graph.json', path.join('forecast', 'forecast.json'), 'evolution'];

/** The lens data of one assessment, as the renderer shows it. */
export function riskLensInfo(sources: RiskSources, relativePath: string): RiskLensInfo | null {
    const risk = fileRiskOrNull(sources, relativePath);
    if (!risk) {
        return null;
    }
    return {
        path: risk.path,
        level: risk.level,
        title: riskLensTitle(risk),
        tooltip: riskLensTooltip(risk),
        findings: risk.findings.map((finding) => ({ label: findingLabel(finding), why: finding.why })),
        advice: [...risk.advice],
        missing: [...risk.missing],
        prompt: riskAgentPrompt(risk),
        markdown: riskBriefingMarkdown(risk),
    };
}

async function signatureOf(dir: string): Promise<string> {
    const times = await Promise.all(READ_FILES.map((file) => fs.promises.stat(path.join(dir, file)).then((stat) => stat.mtimeMs, () => 0)));
    return times.join(':');
}

const isInside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

interface CachedAnalysis {
    readonly signature: string;
    readonly sources: RiskSources;
    /** The analysed folder (absolute), from data.json's records. */
    readonly folder: string | null;
}

export interface RiskLensServiceDeps {
    /** The analysis folder of the window's scene, or null when it shows none (or no folder analysis). */
    analysisDir(key: number): string | null;
    /** The window's open folder (absolute), the analysed folder when data.json does not say. */
    workspaceRoot(key: number): string | null;
    /** Tells the window its lenses are out of date. */
    notify(key: number): void;
    /** Debounce of the folder watcher (ms). */
    readonly debounceMs?: number;
}

export class RiskLensService {
    private readonly cache = new Map<string, CachedAnalysis>();
    private readonly watchers = new Map<number, { readonly dir: string; close(): void }>();

    private readonly deps: RiskLensServiceDeps;

    constructor(deps: RiskLensServiceDeps) {
        this.deps = deps;
    }

    /** The lens of `absolutePath` in the window's analysis, or null (no analysis, or a file it does not know). */
    async riskOf(key: number, absolutePath: string): Promise<RiskLensInfo | null> {
        const dir = this.deps.analysisDir(key);
        this.watch(key, dir);
        if (!dir) {
            return null;
        }
        const analysis = await this.read(dir);
        if (!analysis) {
            return null;
        }
        const folder = analysis.folder ?? this.deps.workspaceRoot(key);
        if (!folder || !isInside(folder, path.resolve(absolutePath))) {
            return null;
        }
        return riskLensInfo(analysis.sources, path.relative(folder, path.resolve(absolutePath)).split(path.sep).join('/'));
    }

    /**
     * #1005: the window's analysis folder, the folder it analysed and the
     * file's path in it (forward slashes), or null when no analysis holds the
     * file. "Ask This File" answers from the same analysis as the lens.
     */
    async fileOf(key: number, absolutePath: string): Promise<{ readonly analysisDir: string; readonly folder: string; readonly relativePath: string } | null> {
        const dir = this.deps.analysisDir(key);
        this.watch(key, dir);
        const analysis = dir ? await this.read(dir) : null;
        const folder = analysis ? analysis.folder ?? this.deps.workspaceRoot(key) : null;
        if (!dir || !folder || !isInside(folder, path.resolve(absolutePath))) {
            return null;
        }
        return { analysisDir: dir, folder, relativePath: path.relative(folder, path.resolve(absolutePath)).split(path.sep).join('/') };
    }

    /** A window closed: its watcher goes. */
    forget(key: number): void {
        this.watchers.get(key)?.close();
        this.watchers.delete(key);
    }

    dispose(): void {
        for (const key of [...this.watchers.keys()]) {
            this.forget(key);
        }
        this.cache.clear();
    }

    private async read(dir: string): Promise<CachedAnalysis | null> {
        const signature = await signatureOf(dir);
        const cached = this.cache.get(dir);
        if (cached && cached.signature === signature) {
            return cached;
        }
        try {
            const sources = await readRiskSources(dir);
            const entry = { signature, sources, folder: analysedFolderOf(sources.records) };
            this.cache.set(dir, entry);
            return entry;
        } catch {
            this.cache.delete(dir);
            return null;
        }
    }

    /** One watcher per window, on its current analysis folder (recursive: forecast/ and evolution/ appear later). */
    private watch(key: number, dir: string | null): void {
        const current = this.watchers.get(key);
        if (current?.dir === dir) {
            return;
        }
        this.forget(key);
        if (!dir) {
            return;
        }
        let timer: NodeJS.Timeout | null = null;
        let watcher: fs.FSWatcher | null = null;
        try {
            watcher = fs.watch(dir, { recursive: true }, (_event, file) => {
                const name = String(file ?? '').split(path.sep).join('/');
                // Only what the lens reads: data.json, the graph, the forecast, the evolution manifests.
                if (name && !/^(data\.json|dependency-graph\.json|forecast(\/forecast\.json)?|evolution(\/revision-\d+(\/manifest\.json)?)?)$/.test(name)) {
                    return;
                }
                if (timer) {
                    clearTimeout(timer);
                }
                timer = setTimeout(() => {
                    timer = null;
                    this.cache.delete(dir);
                    this.deps.notify(key);
                }, this.deps.debounceMs ?? 400);
            });
            watcher.on('error', () => this.forget(key));
        } catch {
            watcher = null;
        }
        this.watchers.set(key, {
            dir,
            close: () => {
                if (timer) {
                    clearTimeout(timer);
                }
                watcher?.close();
            },
        });
    }
}
