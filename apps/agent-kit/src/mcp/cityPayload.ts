import * as path from 'node:path';

/**
 * What the in-chat city (#1106) receives with the `show_city` result: one
 * compact record per file of the analysis' data.json, under short keys, so a
 * project of a thousand files stays well under a hundred kilobytes.
 */

export interface CityFile {
    /** Path relative to the analysed folder, with forward slashes. */
    readonly p: string;
    readonly lang: string;
    readonly loc: number;
    readonly cc: number;
    readonly cog: number;
    readonly fn: number;
    readonly mi: number | null;
    readonly heat: number;
}

export interface CityPayload {
    readonly project: string;
    readonly target: string;
    readonly analysedAt: string | null;
    readonly sceneUrl: string | null;
    /** Whether the action tools (focus_file) are offered, so the view shows "Show in the XR scene". */
    readonly canAct: boolean;
    /** Only files under this folder (relative), when the agent asked for one. */
    readonly folder: string | null;
    readonly files: readonly CityFile[];
    /** How many smaller files were left out to keep the view light. */
    readonly truncated: number;
    [key: string]: unknown;
}

export const CITY_FILE_LIMIT = 1500;

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function relativeOf(row: Record<string, unknown>, target: string): string {
    const relative = typeof row['relativePath'] === 'string' ? row['relativePath'] as string : '';
    if (relative) {
        return relative.replace(/\\/g, '/');
    }
    const absolute = typeof row['filePath'] === 'string' ? row['filePath'] as string : '';
    return absolute ? path.relative(target, absolute).replace(/\\/g, '/') : String(row['fileName'] ?? '');
}

export function toCityFile(row: Record<string, unknown>, target: string): CityFile {
    const mi = row['minMaintainabilityIndex'] ?? row['averageMaintainabilityIndex'];
    return {
        p: relativeOf(row, target),
        lang: typeof row['language'] === 'string' ? row['language'] as string : '',
        loc: num(row['codeLines'] ?? row['totalLines']),
        cc: num(row['maxComplexity'] ?? row['cyclomaticComplexityNumber']),
        cog: num(row['maxCognitiveComplexity']),
        fn: num(row['functionCount']),
        mi: typeof mi === 'number' && Number.isFinite(mi) ? Math.round(mi * 10) / 10 : null,
        heat: Math.round(num(row['heat']) * 1000) / 1000,
    };
}

/** Normalises the agent's folder argument to the analysis' relative form ('' = everything). */
export function folderFilter(folder: string | null, projectRoot: string, target: string): string {
    if (!folder) {
        return '';
    }
    const absolute = path.resolve(projectRoot, folder);
    const relative = path.relative(target, absolute).replace(/\\/g, '/');
    return relative.startsWith('..') ? folder.replace(/\\/g, '/').replace(/^\.\/|\/$/g, '') : relative;
}

export function cityPayload(
    rows: readonly unknown[],
    context: { readonly project: string; readonly projectRoot: string; readonly target: string; readonly analysedAt: string | null; readonly sceneUrl: string | null; readonly canAct: boolean; readonly folder: string | null },
    limit: number = CITY_FILE_LIMIT,
): CityPayload {
    const prefix = folderFilter(context.folder, context.projectRoot, context.target);
    const files = rows
        .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && (row as Record<string, unknown>)['status'] !== 'error')
        .map((row) => toCityFile(row, context.target))
        .filter((file) => file.p && (!prefix || file.p === prefix || file.p.startsWith(`${prefix}/`)));
    const kept = files.length > limit ? files.slice().sort((a, b) => b.loc - a.loc).slice(0, limit) : files;
    return {
        project: context.project,
        target: context.target,
        analysedAt: context.analysedAt,
        sceneUrl: context.sceneUrl,
        canAct: context.canAct,
        folder: prefix || null,
        files: kept,
        truncated: files.length - kept.length,
    };
}

/** The text agents read beside the view (clients that do not render MCP Apps see only this). */
export function cityText(payload: CityPayload, viewShown: boolean): string {
    const top = payload.files.slice().sort((a, b) => b.cc - a.cc).slice(0, 5);
    const lines = [
        `Code-XR city of ${payload.project}${payload.folder ? `/${payload.folder}` : ''}: ${payload.files.length} files${payload.truncated ? ` (${payload.truncated} smaller files left out)` : ''}.`,
        viewShown
            ? 'The interactive city is shown to the person: buildings are files, height is complexity, colour is maintainability; they can click a building for its risk.'
            : 'This client shows tool results as text, so the person does not see the city here.',
        ...(payload.sceneUrl ? [`Full XR scene: ${payload.sceneUrl} (open_scene opens it).`] : []),
        ...(top.length ? ['Tallest buildings (max complexity):', ...top.map((file) => `- ${file.p}: ${file.cc} (${file.loc} lines)`)] : []),
    ];
    return lines.join('\n');
}
