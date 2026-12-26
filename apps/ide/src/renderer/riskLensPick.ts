import type { RiskLensInfo } from '../shared/riskLens.ts';
import { t } from '../shared/i18n/i18n.ts';
import { pickListView, type PaletteAction, type PaletteView, type PickItem } from './commands/paletteModel.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * #641: what the risk lens (#637) opens, in the IDE's own quick input: the
 * reasons ("Be careful because"), the precautions ("Before editing"), then
 * "Show in XR" (the window's scene switches to the Code Forecast and focuses
 * the file) and "Ask agent about this risk" (the briefing drafted in the
 * active chat's composer, never sent). No DOM here, so it is unit-tested in Node.
 */

export const SHOW_IN_XR_ID = 'risk:show-in-xr';
export const ASK_AGENT_ID = 'risk:ask-agent';

/**
 * The part of the quick input's provider (commands/quickInput.ts) the pick fills.
 * Restated here because quickInput.ts is DOM code, and this module is checked
 * and tested under the Node config.
 */
export interface RiskPickProvider {
    view(value: string): PaletteView;
    accept(action: PaletteAction): void;
    readonly label?: string;
    readonly placeholder?: string;
}

export interface RiskPickDeps {
    openQuickInput(provider: RiskPickProvider): void;
    /** Reveals a workspace path in the window's scene, in the Code Forecast; false when no scene shows it. */
    revealInForecast(path: string): Promise<boolean>;
    /** Inserts the text in the active (or a new) chat without sending it; false when no chat opened. */
    draft(text: string): Promise<boolean>;
    onStatus(message: string): void;
}

/** "$(sync) In a dependency cycle" -> "In a dependency cycle": the quick input shows text, not codicons. */
export const withoutCodicons = (text: string): string => text.replace(/\$\([a-z0-9-]+\)\s*/gi, '').trim();

export function riskPickItems(risk: RiskLensInfo): PickItem[] {
    return [
        ...risk.findings.map((finding, index): PickItem => ({
            id: `finding:${index}`,
            label: `${t('riskLens.careful')}: ${withoutCodicons(finding.label)}`,
            description: finding.why,
        })),
        ...risk.advice.map((advice, index): PickItem => ({ id: `advice:${index}`, label: `${t('riskLens.beforeEditing')}: ${advice}` })),
        { id: SHOW_IN_XR_ID, label: t('riskLens.showInXr'), description: t('riskLens.showInXrDetail') },
        { id: ASK_AGENT_ID, label: t('riskLens.askAgent'), description: t('riskLens.askAgentDetail') },
    ];
}

/** Opens the pick for `path` (a workspace path) and runs what the person chose. */
export function openRiskPick(deps: RiskPickDeps, path: string, risk: RiskLensInfo): void {
    const items = riskPickItems(risk);
    deps.openQuickInput({
        label: withoutCodicons(risk.title),
        placeholder: t('riskLens.placeholder', { path: risk.path }),
        view: (value) => pickListView(items, value),
        accept: (action) => {
            if (action.kind !== 'pick') {
                return;
            }
            void runRiskAction(deps, action.id, path, risk);
        },
    });
}

export async function runRiskAction(deps: RiskPickDeps, id: string, path: string, risk: RiskLensInfo): Promise<void> {
    try {
        if (id === SHOW_IN_XR_ID) {
            const shown = await deps.revealInForecast(path);
            deps.onStatus(shown ? t('riskLens.shownInXr', { path: risk.path }) : t('riskLens.noScene', { path: risk.path }));
        } else if (id === ASK_AGENT_ID) {
            if (await deps.draft(risk.prompt)) {
                deps.onStatus(t('riskLens.drafted', { path: risk.path }));
            }
        }
    } catch (error) {
        deps.onStatus(errorText(error));
    }
}
