/**
 * Agent Flow meets Code Forecast (#633, docs/agent-flow/forecast-weather.md):
 * joins the project's latest forecast (src/core/forecast/) to an Agent Flow
 * dataset by path, so the agent's city can show storms over the buildings
 * the forecast flags and call out a write that lands on one.
 *
 * Pure and host-neutral. The forecast's shapes are restated structurally
 * (ForecastDataset satisfies them) so agent-flow keeps importing nothing
 * from other core folders; the model never runs here, nor in the browser.
 */
import type {
    AgentFlowDataset,
    AgentFlowForecast,
    AgentFlowForecastFile,
    AgentFlowForecastReason,
    AgentFlowForecastTurn,
    AgentFlowRiskyEdit,
    AgentFlowWeather,
} from './agentFlowModels';

/** The reasons a card has room for. */
export const AGENT_FLOW_FORECAST_REASONS = 3;

/** The part of one forecast file the join reads (forecastModels.ts ForecastFile). */
export interface ForecastFileLike {
    path: string;
    pChange: number;
    pFix: number;
    rankChange: number;
    rankFix: number;
    weather: AgentFlowWeather;
    recent?: { changes?: number; fixes?: number };
    reasons?: { change?: AgentFlowForecastReason[]; fix?: AgentFlowForecastReason[] };
}

/** The part of a forecast dataset the join reads (forecastModels.ts ForecastDataset). */
export interface ForecastDatasetLike {
    status: string;
    message?: string;
    revision: number;
    generatedAt: number;
    files: ForecastFileLike[];
}

/** Where the forecast of the analysed folder stands (the forecast service's entity, plus its dataset). */
export interface AgentFlowForecastState {
    status: 'idle' | 'loading' | 'ready' | 'error';
    message?: string;
    dataset: ForecastDatasetLike | null;
}

/** A forecast path or a city path, as one key: forward slashes, no leading `./` or `/`. */
export function normalizeForecastPath(value: string): string {
    return String(value || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

/** Exact path first, then the same path in another case (Windows, macOS). */
function forecastLookup(files: ForecastFileLike[]): (path: string) => ForecastFileLike | undefined {
    const exact = new Map<string, ForecastFileLike>();
    const folded = new Map<string, ForecastFileLike>();
    for (const file of files) {
        const key = normalizeForecastPath(file.path);
        if (!key) { continue; }
        exact.set(key, file);
        if (!folded.has(key.toLowerCase())) { folded.set(key.toLowerCase(), file); }
    }
    return (path) => {
        const key = normalizeForecastPath(path);
        return exact.get(key) ?? folded.get(key.toLowerCase());
    };
}

function round(value: number, digits: number): number {
    const k = 10 ** digits;
    return Math.round((Number(value) || 0) * k) / k;
}

const FLAGGED: ReadonlySet<string> = new Set(['storm', 'rain', 'cloud']);

function count(value: unknown): number {
    return Math.max(0, Math.round(Number(value) || 0));
}

/** A storm is a fix risk; rain and clouds are change risks: the card explains the one it shows. */
function cardReasons(file: ForecastFileLike): AgentFlowForecastReason[] {
    const reasons = file.weather === 'storm' ? file.reasons?.fix : file.reasons?.change;
    return (reasons ?? []).slice(0, AGENT_FLOW_FORECAST_REASONS).map((reason) => ({
        ...(reason.feature ? { feature: String(reason.feature) } : {}),
        label: String(reason.label),
        value: Number(reason.value) || 0,
    }));
}

function cityEntry(index: number, file: ForecastFileLike): AgentFlowForecastFile | null {
    if (!FLAGGED.has(file.weather)) { return null; }
    return {
        file: index,
        weather: file.weather as AgentFlowForecastFile['weather'],
        pFix: round(file.pFix, 4),
        pChange: round(file.pChange, 4),
        rankFix: file.rankFix,
        rankChange: file.rankChange,
        recentChanges: count(file.recent?.changes),
        recentFixes: count(file.recent?.fixes),
        reasons: cardReasons(file),
    };
}

/**
 * The forecast entry of each city file, by index. A file the agent moved
 * (a step's `moves`, in step order) keeps the forecast of the path it came
 * from when its new path has none: the history the model learned is the
 * old path's.
 */
export function joinForecastFiles(dataset: Pick<AgentFlowDataset, 'files' | 'steps'>, forecast: ForecastDatasetLike): AgentFlowForecastFile[] {
    const lookup = forecastLookup(Array.isArray(forecast.files) ? forecast.files : []);
    const byFile = new Map<number, AgentFlowForecastFile>();
    dataset.files.forEach((file, index) => {
        const match = lookup(file.path);
        const entry = match ? cityEntry(index, match) : null;
        if (entry) { byFile.set(index, entry); }
    });
    for (const step of dataset.steps) {
        for (const [from, to] of step.moves ?? []) {
            const source = byFile.get(from);
            if (!source || byFile.has(to) || !dataset.files[to]) { continue; }
            byFile.set(to, { ...source, file: to, forecastPath: dataset.files[from].path });
        }
    }
    return [...byFile.values()].sort((a, b) => a.file - b.file);
}

/** The risky edits (writes on storm buildings) and what each turn did to the storms. */
export function forecastTurns(dataset: Pick<AgentFlowDataset, 'steps' | 'turns'>, entries: AgentFlowForecastFile[]): { riskyEdits: AgentFlowRiskyEdit[]; turns: AgentFlowForecastTurn[] } {
    const storms = new Set(entries.filter((entry) => entry.weather === 'storm').map((entry) => entry.file));
    const riskyEdits: AgentFlowRiskyEdit[] = [];
    const perTurn = new Map<number, { storm: Set<number>; risky: Set<number> }>();
    for (const turn of dataset.turns) { perTurn.set(turn.index, { storm: new Set(), risky: new Set() }); }
    for (const step of dataset.steps) {
        const touched = step.files.filter((file) => storms.has(file));
        if (touched.length === 0) { continue; }
        let turn = perTurn.get(step.turn);
        if (!turn) { turn = { storm: new Set(), risky: new Set() }; perTurn.set(step.turn, turn); }
        for (const file of touched) {
            turn.storm.add(file);
            if (step.kind === 'write' && !step.noEffect) {
                turn.risky.add(file);
                riskyEdits.push({ seq: step.seq, turn: step.turn, file });
            }
        }
    }
    const turns = [...perTurn.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([turn, sets]) => ({ turn, stormFiles: [...sets.storm].sort((a, b) => a - b), riskyFiles: [...sets.risky].sort((a, b) => a - b) }));
    return { riskyEdits, turns };
}

/**
 * The `forecast` block of an Agent Flow dataset, or undefined when the
 * server has none to offer (never computed, no forecast on this server).
 */
/** The block for a forecast that is not (yet) there to draw, or null when there is one. */
function pendingForecast(state: AgentFlowForecastState): AgentFlowForecast | null {
    const empty = { revision: 0, generatedAt: 0, files: [], storms: 0, riskyEdits: [], turns: [] };
    if (state.status === 'loading' && !state.dataset) {
        return { status: 'loading', message: state.message || 'Computing the code forecast...', ...empty };
    }
    if (state.status === 'error' || !state.dataset) {
        return { status: 'unavailable', message: state.message || 'The code forecast could not be computed.', ...empty };
    }
    const forecast = state.dataset;
    if (forecast.status !== 'ready') {
        return { status: 'unavailable', message: forecast.message || 'Not enough history for a forecast.', ...empty, revision: forecast.revision, generatedAt: forecast.generatedAt };
    }
    return null;
}

export function buildAgentFlowForecast(dataset: Pick<AgentFlowDataset, 'files' | 'steps' | 'turns'>, state: AgentFlowForecastState | null | undefined): AgentFlowForecast | undefined {
    if (!state || state.status === 'idle') { return undefined; }
    const pending = pendingForecast(state);
    if (pending || !state.dataset) { return pending ?? undefined; }
    const forecast = state.dataset;
    const files = joinForecastFiles(dataset, forecast);
    const { riskyEdits, turns } = forecastTurns(dataset, files);
    return {
        status: 'ready',
        revision: forecast.revision,
        generatedAt: forecast.generatedAt,
        files,
        storms: files.filter((entry) => entry.weather === 'storm').length,
        riskyEdits,
        turns,
    };
}
