/**
 * #948 (M8): measures the metric impact of a text change (`metricImpact.ts`)
 * with #946's two-versions primitive (`measureTwoVersions`: both texts in a
 * temporary folder outside the project, one backend run), giving it up after
 * `timeoutMs`. The run is a child process, so no host's interface waits for it.
 *
 * Host-neutral (Node, no `vscode`): the IDE passes its Python runner, the
 * VS Code extension its own; both get the same numbers.
 */

import * as path from 'path';
import { isSupportedExtension } from '../analysis/languages/supportedLanguages';
import { measureTwoVersions, type FileSetMetricsRunner } from '../metrics/fileVersionMeasure';
import type { MetricImpactResult } from './metricImpact';

export interface MeasureTextImpactInput {
    /** The file, relative to its project with forward slashes (its extension picks the language). */
    readonly path: string;
    /** Null when the file does not exist yet. */
    readonly before: string | null;
    readonly after: string;
    readonly run: FileSetMetricsRunner;
    /** Given up after this long (default 15 s). */
    readonly timeoutMs?: number;
    /** Larger texts are not measured (default 2 MB per side). */
    readonly maxChars?: number;
    readonly signal?: AbortSignal;
    readonly tempRoot?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_CHARS = 2_000_000;

/** Whether the backend measures files with this path's extension. */
export function isImpactSupported(filePath: string): boolean {
    const extension = path.extname(filePath);
    return extension !== '' && isSupportedExtension(extension);
}

/** A path the temporary folder can hold: relative, no drive, no climbing; else the base name alone. */
function safePath(filePath: string): string {
    const slashed = filePath.replace(/\\/g, '/');
    const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
    const escapes = slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed) || parts.includes('..');
    return escapes ? (parts.at(-1) ?? 'file') : parts.join('/');
}

/** Why a change is not measured at all, before any run; null when it is measured. */
function refusal(input: MeasureTextImpactInput): MetricImpactResult | null {
    if (!isImpactSupported(input.path)) {
        return { status: 'unsupported' };
    }
    const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;
    return (input.before?.length ?? 0) > maxChars || input.after.length > maxChars ? { status: 'unavailable', reason: 'too-large' } : null;
}

/** A runner that ignores the signal is still given up on time: its answer is raced against it. */
function racing(run: FileSetMetricsRunner, deadline: AbortSignal): FileSetMetricsRunner {
    return (target, files, signal) => new Promise((resolve, reject) => {
        const stop = (): void => reject(new Error('timed out'));
        if (deadline.aborted) {
            stop();
            return;
        }
        deadline.addEventListener('abort', stop, { once: true });
        run(target, files, signal).then(resolve, reject).finally(() => deadline.removeEventListener('abort', stop));
    });
}

export async function measureTextImpact(input: MeasureTextImpactInput): Promise<MetricImpactResult> {
    const refused = refusal(input);
    if (refused) {
        return refused;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const forward = (): void => controller.abort();
    input.signal?.addEventListener('abort', forward, { once: true });
    try {
        const impact = await measureTwoVersions(safePath(input.path), input.before, input.after, racing(input.run, controller.signal), { signal: controller.signal, ...(input.tempRoot ? { tempRoot: input.tempRoot } : {}) });
        if (controller.signal.aborted) {
            return { status: 'unavailable', reason: 'timeout' };
        }
        return impact.measured ? { status: 'ready', impact } : { status: 'unsupported' };
    } catch (error) {
        if (controller.signal.aborted) {
            return { status: 'unavailable', reason: 'timeout' };
        }
        return { status: 'unavailable', reason: 'error', message: error instanceof Error ? error.message : String(error) };
    } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', forward);
    }
}
