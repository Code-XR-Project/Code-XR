/**
 * Where the city climate's storms come from (#992). The climate never trains
 * a model: it reads a failure probability per file from a source.
 *
 *   forecast-fix  Code Forecast's bug-fix probability (#618/#626), the default.
 *   lm-lora       The fine-tuned failure predictor trained on the project
 *                 (#1033, forecastLearned.ts): replaces the forecast for the
 *                 files it scored; the others keep the forecast.
 *   external      `.codexr/predictions/failure-risk.json` in the analysed
 *                 folder: what any other predictor writes (the repo-trained
 *                 model of the night's idea 4, a CI job, a research
 *                 prototype). Validated here; when it is unusable the
 *                 forecast stays in charge and the reason is shown.
 *
 * Pure: the host reads the file and passes its text.
 */
import { EXTERNAL_RISK_FILE, type ClimateRiskInfo, type ExternalRiskDocument } from './climateModels';

/** A failure probability per city file, plus up to three short reasons. */
export interface RiskSource {
    info: ClimateRiskInfo;
    risk: Map<string, { p: number; reasons: string[] }>;
}

/** The part of a forecast file the default source reads. */
export interface ForecastRiskFile {
    path: string;
    pFix: number;
    reasons?: { fix?: Array<{ label: string; value: number }> };
    /** The fine-tuned model's numbers for this file (#1038), when it scored it. */
    learned?: { pFix: number; rankFix: number };
}

/** The part of the forecast's `learned` block the lm-lora source reads. */
export interface LearnedRiskModel {
    model: { label: string };
    commitsSince?: number | null;
    files: number;
}

function describe(reason: { label: string; value: number }): string {
    const value = Number(reason.value) || 0;
    return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ${reason.label}`;
}

export function forecastRiskSource(files: ReadonlyArray<ForecastRiskFile>): RiskSource {
    const risk = new Map<string, { p: number; reasons: string[] }>();
    for (const file of files) {
        risk.set(file.path, { p: clamp01(file.pFix), reasons: (file.reasons?.fix ?? []).slice(0, 3).map(describe) });
    }
    return { info: { id: 'forecast-fix', label: 'Code Forecast bug-fix risk', files: risk.size }, risk };
}

function normalisePath(value: string): string {
    return String(value || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

/** The document when it has the expected shape (schema version 1 and a files array), else null. */
function externalDocument(data: unknown): (Partial<ExternalRiskDocument> & { files: unknown[] }) | null {
    const doc = data as Partial<ExternalRiskDocument> | null;
    return doc && typeof doc === 'object' && doc.schemaVersion === 1 && Array.isArray(doc.files)
        ? doc as Partial<ExternalRiskDocument> & { files: unknown[] }
        : null;
}

/** The usable rows of an external file, keyed by the city's own spelling of each path. */
function externalRows(rows: ReadonlyArray<unknown>, cityFiles: ReadonlyArray<string>): { risk: Map<string, { p: number; reasons: string[] }>; invalid: number } {
    const exact = new Map(cityFiles.map((file) => [normalisePath(file), file]));
    const folded = new Map(cityFiles.map((file) => [normalisePath(file).toLowerCase(), file]));
    const risk = new Map<string, { p: number; reasons: string[] }>();
    let invalid = 0;
    for (const row of rows) {
        const entry = (row ?? {}) as { path?: unknown; pFailure?: unknown; reasons?: unknown };
        const p = Number(entry.pFailure);
        const path = typeof entry.path === 'string' ? normalisePath(entry.path) : '';
        if (!path || !Number.isFinite(p) || p < 0 || p > 1) { invalid += 1; continue; }
        const city = exact.get(path) ?? folded.get(path.toLowerCase());
        if (city) {
            risk.set(city, { p, reasons: reasonsOf(entry.reasons) });
        }
    }
    return { risk, invalid };
}

function reasonsOf(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((reason): reason is string => typeof reason === 'string' && !!reason).slice(0, 3).map((reason) => reason.slice(0, 80))
        : [];
}

/**
 * Parses an external predictions file against the city's files. Returns the
 * source, or { rejected } with the reason the file cannot be used.
 */
export function externalRiskSource(text: string, cityFiles: ReadonlyArray<string>): RiskSource | { rejected: string } {
    let data: unknown;
    try { data = JSON.parse(String(text)); } catch (error) {
        return { rejected: `${EXTERNAL_RISK_FILE} is not valid JSON (${error instanceof Error ? error.message : String(error)})` };
    }
    const doc = externalDocument(data);
    if (!doc) {
        return { rejected: `${EXTERNAL_RISK_FILE} needs { "schemaVersion": 1, "model": "...", "files": [{ "path", "pFailure" }] }` };
    }
    const { risk, invalid } = externalRows(doc.files, cityFiles);
    if (!risk.size) {
        return { rejected: `${EXTERNAL_RISK_FILE} names none of the city's files${invalid ? ` (${invalid} invalid entries)` : ''}` };
    }
    const model = (typeof doc.model === 'string' ? doc.model.trim().slice(0, 60) : '') || 'external predictor';
    return {
        info: { id: 'external', label: model, model, path: EXTERNAL_RISK_FILE, files: risk.size },
        risk,
    };
}

/**
 * The fine-tuned model's source: its bug-fix probability for the files it
 * scored, the forecast's for the rest; null when it scored none of them.
 */
export function learnedRiskSource(forecastFiles: ReadonlyArray<ForecastRiskFile>, learned: LearnedRiskModel | null | undefined): RiskSource | null {
    if (!learned) { return null; }
    const forecast = forecastRiskSource(forecastFiles);
    let scored = 0;
    for (const file of forecastFiles) {
        if (!file.learned) { continue; }
        scored += 1;
        const reasons = [`#${file.learned.rankFix} of ${learned.files} for the fine-tuned model`, ...(forecast.risk.get(file.path)?.reasons ?? []).slice(0, 2)];
        forecast.risk.set(file.path, { p: clamp01(file.learned.pFix), reasons });
    }
    if (!scored) { return null; }
    const label = String(learned.model.label || 'fine-tuned model').slice(0, 60);
    return { info: { id: 'lm-lora', label, model: label, files: scored, commitsSince: learned.commitsSince ?? null }, risk: forecast.risk };
}

/**
 * The storms' source: the external file when it is usable, the forecast
 * otherwise (carrying the external file's rejection, if any). Files the
 * external file leaves out keep the forecast's probability, so a partial
 * prediction never leaves holes in the sky.
 */
export function chooseRiskSource(forecastFiles: ReadonlyArray<ForecastRiskFile>, externalText: string | null | undefined, learned?: LearnedRiskModel | null): RiskSource {
    // Under an external file: the fine-tuned model when it scored files, else the forecast.
    const forecast = learnedRiskSource(forecastFiles, learned) ?? forecastRiskSource(forecastFiles);
    if (externalText === null || externalText === undefined) { return forecast; }
    const external = externalRiskSource(externalText, forecastFiles.map((file) => file.path));
    if ('rejected' in external) {
        return { info: { ...forecast.info, rejected: external.rejected }, risk: forecast.risk };
    }
    const merged = new Map(forecast.risk);
    external.risk.forEach((value, key) => { merged.set(key, value); });
    return { info: external.info, risk: merged };
}

function clamp01(value: number): number {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
}
