import type { AnalysisAction, AnalysisInfo, SceneModes } from '../../shared/codexr.ts';
import { elapsedLabel } from './serversModel.ts';

/**
 * #399 (CI7): the view model of the Scene and Active analyses sections:
 * the analysis picker's entries, and how an analysis session reads. Pure,
 * so it is unit-tested; sceneSection.ts and analysesSection.ts draw it.
 */

export interface ModeChoice {
    /** '' for the placeholder shown while the scene is on its Analyses menu. */
    readonly value: string;
    readonly label: string;
    readonly disabled: boolean;
    /** Why it cannot open, as a tooltip. */
    readonly title: string;
}

export interface ModePicker {
    /** False when the scene offers no analysis to switch to (or none is known yet). */
    readonly visible: boolean;
    readonly choices: readonly ModeChoice[];
    readonly selected: string;
}

const PLACEHOLDER: ModeChoice = { value: '', label: 'Choose an analysis...', disabled: true, title: 'The scene shows its Analyses menu.' };

/**
 * The analyses the scene's own menu offers, in its order. One it cannot open
 * stays listed but disabled, with its reason; while the scene is on its menu
 * (or has no view yet) a disabled placeholder is selected.
 */
export function modePicker(modes: SceneModes | null): ModePicker {
    if (!modes || modes.modes.length === 0) {
        return { visible: false, choices: [], selected: '' };
    }
    const choices: ModeChoice[] = modes.modes.map((mode) => ({
        value: mode.id,
        label: mode.enabled ? mode.label : `${mode.label} (unavailable)`,
        disabled: !mode.enabled,
        title: mode.enabled ? '' : mode.reason ?? '',
    }));
    const shown = modes.modes.some((mode) => mode.id === modes.active);
    return shown && modes.active !== null
        ? { visible: true, choices, selected: modes.active }
        : { visible: true, choices: [PLACEHOLDER, ...choices], selected: '' };
}

/** The picker after the scene moved to `active` (an event), keeping the entries it had. */
export function withActive(modes: SceneModes | null, active: string): SceneModes | null {
    return modes ? { ...modes, active } : null;
}

export function modeLabel(modes: SceneModes | null, id: string): string {
    return modes?.modes.find((mode) => mode.id === id)?.label ?? id;
}

const MODE_LABELS: Readonly<Record<AnalysisInfo['analysisMode'], string>> = { XR: 'XR', LivePanel: 'LivePanel', VisualizeDOM: 'DOM' };

/** `XR · deep · folder`, `LivePanel · file`. */
export function analysisDescription(analysis: AnalysisInfo): string {
    return [MODE_LABELS[analysis.analysisMode], ...(analysis.isDeep && analysis.targetType === 'directory' ? ['deep'] : []), analysis.targetType === 'file' ? 'file' : 'folder'].join(' · ');
}

const STATUS_LABELS: Readonly<Record<AnalysisInfo['status'], string>> = {
    creating: 'Starting',
    analyzing: 'Analysing',
    monitoring: 'Running',
    error: 'Failed',
    closed: 'Closed',
};

export function analysisStatusLabel(analysis: AnalysisInfo): string {
    return STATUS_LABELS[analysis.status];
}

/** `Running · port 3000 · 5 min`, `Failed: Python stopped`. */
export function analysisDetail(analysis: AnalysisInfo, now: number): string {
    if (analysis.status === 'error') {
        return analysis.error ? `Failed: ${analysis.error}` : 'Failed';
    }
    const port = analysis.url ? portOf(analysis.url) : null;
    const elapsed = elapsedLabel(analysis.startedAt, now);
    return [analysisStatusLabel(analysis), ...(port ? [`port ${port}`] : []), ...(elapsed ? [elapsed] : [])].join(' · ');
}

function portOf(url: string): string | null {
    try {
        return new URL(url).port || null;
    } catch {
        return null;
    }
}

export function closeAnalysisQuestion(analysis: AnalysisInfo): string {
    return analysis.serverId
        ? `Close the analysis of ${analysis.name}?\n\nIts server stops: its scene closes, and anyone connected to it leaves.`
        : `Close the analysis of ${analysis.name}?`;
}

export function analysisActionDone(action: AnalysisAction, analysis: AnalysisInfo): string {
    return action === 'close' ? `The analysis of ${analysis.name} was closed.` : '';
}
