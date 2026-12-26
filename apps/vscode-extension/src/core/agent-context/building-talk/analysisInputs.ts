/**
 * The analysis artefacts a building reads (data.json, the forecast, the
 * dependency graph and the last evolution movie), parsed once per version
 * of the files instead of once per question (epic #994, performance pass).
 *
 * A person in the scene asks one building after another: on a project of
 * 20,000 files data.json and dependency-graph.json are several MB each, and
 * parsing both for every new building cost ~50 ms per question. The parsed
 * inputs are kept per analysis folder and reused while every file keeps its
 * size and modification time; a re-analysis, a new forecast or a new movie
 * changes a stamp and the next question reads them again. Only the last few
 * analysis folders are kept.
 *
 * vscode-free: shared by the VS Code extension and the Code-XR IDE.
 */
import * as fs from 'fs';
import * as path from 'path';
import { latestEvolutionManifestFile, readAnalysisArtefacts, type AnalysisArtefacts } from '../analysisFiles';

/** Analysis folders kept parsed at once (a person rarely has more open). */
export const ANALYSIS_INPUTS_KEPT = 3;

const inputsCache = new Map<string, { stamp: string; inputs: Promise<AnalysisArtefacts> }>();

async function statStamp(file: string): Promise<string> {
    try {
        const stat = await fs.promises.stat(file);
        return `${stat.size}:${stat.mtimeMs}`;
    } catch {
        return '-';
    }
}

/** A string that changes whenever any artefact the dossier reads changes. */
export async function analysisInputsStamp(root: string): Promise<string> {
    const manifest = await latestEvolutionManifestFile(root) ?? '';
    const stamps = await Promise.all([
        statStamp(path.join(root, 'data.json')),
        statStamp(path.join(root, 'forecast', 'forecast.json')),
        statStamp(path.join(root, 'dependency-graph.json')),
        manifest ? statStamp(manifest) : Promise.resolve('-'),
    ]);
    return `${manifest}|${stamps.join('|')}`;
}

/**
 * The parsed artefacts of the analysis in `root`, reused while none of them
 * changed. Rejects like `readMetrics` when there is no analysis (not cached).
 */
export async function readAnalysisInputs(root: string): Promise<AnalysisArtefacts> {
    const stamp = await analysisInputsStamp(root);
    const hit = inputsCache.get(root);
    if (hit && hit.stamp === stamp) {
        return hit.inputs;
    }
    const inputs = readAnalysisArtefacts(root);
    inputsCache.delete(root);
    inputsCache.set(root, { stamp, inputs });
    inputs.catch(() => {
        if (inputsCache.get(root)?.inputs === inputs) {
            inputsCache.delete(root);
        }
    });
    while (inputsCache.size > ANALYSIS_INPUTS_KEPT) {
        inputsCache.delete(inputsCache.keys().next().value as string);
    }
    return inputs;
}

/** Forgets every parsed analysis (tests, or a host closing its project). */
export function clearAnalysisInputsCache(): void {
    inputsCache.clear();
}
