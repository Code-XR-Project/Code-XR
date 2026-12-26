import * as fs from 'fs';
import * as path from 'path';
import { asRecord, type JsonRecord } from '../common/jsonRecord';

/**
 * The files an analysis leaves in its folder, read by the services that draw
 * over the city (Agent Flow, the forecast, the futures). Each one takes the
 * metrics it needs from a row; which file a row speaks of is the same for all.
 */

const MAX_BYTES = 64 * 1024 * 1024;

/** The JSON of `<dir>/<name>`; undefined while it is not there, or when it is broken or too large to read. */
export function readArtefact(dir: string, name: string): unknown {
    const file = path.join(dir, name);
    try {
        return fs.statSync(file).size > MAX_BYTES ? undefined : JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
}

/** When the analysis' data.json was written; undefined without one. */
export function analysisMeasuredAt(dir: string): number | undefined {
    return fs.statSync(path.join(dir, 'data.json'), { throwIfNoEntry: false })?.mtimeMs;
}

/** The rows of the analysis' data.json, one per file; none without an analysis. */
export function readAnalysisRows(dir: string): JsonRecord[] {
    const rows = readArtefact(dir, 'data.json');
    return Array.isArray(rows) ? rows.map(asRecord).filter((row) => row !== null) : [];
}

/** The file a row speaks of, with forward slashes; given the analysed folder, an absolute path is made relative to it. Null when it names none. */
export function rowPath(row: JsonRecord, root?: string): string | null {
    const raw = [row['relativePath'], row['filePath']].find((value) => typeof value === 'string');
    if (!raw) {
        return null;
    }
    return (root !== undefined && path.isAbsolute(raw) ? path.relative(root, raw) : raw).replace(/\\/g, '/').replace(/^\.?\/+/, '');
}
