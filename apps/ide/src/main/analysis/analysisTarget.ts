import fs from 'node:fs/promises';
import { ANALYSIS_KIND_INFO, kindAppliesTo, type AnalysisKind } from '../../shared/analysisKinds.ts';
import { isInside, resolveInWorkspace } from '../workspace/workspacePath.ts';

/**
 * #398: what an analysis request from the renderer names, checked before the
 * core sees it. The renderer is untrusted: the path must be a workspace path
 * inside the open folder (also once symlinks are followed), exist, and be what
 * the kind analyses (a file of a measured language, an HTML file for the DOM,
 * a folder, or `''` for the project).
 */
export type AnalysisTargetResult =
    | { readonly ok: true; readonly absolute: string }
    | { readonly ok: false; readonly message: string };

export async function resolveAnalysisTarget(folder: string, kind: AnalysisKind, relativePath: unknown): Promise<AnalysisTargetResult> {
    const { target, label } = ANALYSIS_KIND_INFO[kind];
    if (target === 'project') {
        if (relativePath !== '') {
            throw new Error('A project analysis takes the open folder itself.');
        }
        return { ok: true, absolute: folder };
    }
    // Throws on anything that is not a plain workspace path (a bug or a hostile renderer).
    const absolute = resolveInWorkspace(folder, relativePath);
    const shown = String(relativePath) || 'the folder';
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    let real: string;
    let realRoot: string;
    try {
        [stat, real, realRoot] = await Promise.all([fs.stat(absolute), fs.realpath(absolute), fs.realpath(folder)]);
    } catch {
        return { ok: false, message: `${shown} no longer exists.` };
    }
    if (!isInside(realRoot, real)) {
        return { ok: false, message: `${shown} leads outside the open folder.` };
    }
    if (target === 'directory') {
        return stat.isDirectory() ? { ok: true, absolute } : { ok: false, message: `${label} needs a folder; ${shown} is not one.` };
    }
    if (!stat.isFile()) {
        return { ok: false, message: `${label} needs a file; ${shown} is not one.` };
    }
    return kindAppliesTo(kind, { type: 'file', path: absolute })
        ? { ok: true, absolute }
        : { ok: false, message: `${label} does not apply to ${shown}.` };
}
