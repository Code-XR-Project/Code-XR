import type { RiskLensInfo } from '../../shared/riskLens.ts';
import { monaco } from './monaco.ts';

/**
 * #641: the risk lens (#637) in Monaco. Line 1 of a file the window's
 * analysis knows says how risky it is to edit, from the same assessment the
 * agents get from get_file_risk (`@codexr/core/agent-context/riskLens`, read
 * in the main process): "$(zap) High risk · Storm: 41% bug-fix · in a
 * dependency cycle · why?". Clicking it opens the reasons, the precautions,
 * "Show in XR" and "Ask agent" (the workbench owns that quick pick).
 *
 * The lens describes the file on disk, as the analysis measured it: while a
 * tab has unsaved changes it keeps saying so, since the risk is about the
 * file's history and structure, not about the lines being typed.
 */

export interface RiskLens {
    /** The analysis changed (a scene opened, refreshed or closed; a forecast appeared): ask again. */
    refresh(): void;
    /** Whether the lens shows at all (the Code-XR metrics switch). */
    setEnabled(enabled: boolean): void;
}

export const OPEN_RISK_COMMAND = 'codexr.riskLens.open';

export function installRiskLens(scheme: string, hooks: {
    /** The risk of a file of the open folder (a workspace path), or null. */
    riskOf(path: string): Promise<RiskLensInfo | null>;
    /** The lens was clicked. */
    open(path: string, risk: RiskLensInfo): void;
}): RiskLens {
    let enabled = true;
    let byPath = new Map<string, Promise<RiskLensInfo | null>>();
    const known = new Map<string, RiskLensInfo>();
    const changed = new monaco.Emitter<monaco.languages.CodeLensProvider>();
    const pathOf = (model: monaco.editor.ITextModel): string => model.uri.path.replace(/^\//, '');

    monaco.editor.registerCommand(OPEN_RISK_COMMAND, (_accessor, path: unknown) => {
        const risk = typeof path === 'string' ? known.get(path) : undefined;
        if (typeof path === 'string' && risk) {
            hooks.open(path, risk);
        }
    });

    function riskOf(path: string): Promise<RiskLensInfo | null> {
        let pending = byPath.get(path);
        if (!pending) {
            pending = hooks.riskOf(path).catch(() => null);
            byPath.set(path, pending);
        }
        return pending;
    }

    const provider: monaco.languages.CodeLensProvider = {
        onDidChange: changed.event,
        async provideCodeLenses(model) {
            const path = pathOf(model);
            const risk = enabled ? await riskOf(path) : null;
            if (!risk || model.isDisposed()) {
                return { lenses: [], dispose(): void {} };
            }
            known.set(path, risk);
            return {
                lenses: [{
                    range: new monaco.Range(1, 1, 1, 1),
                    command: { id: OPEN_RISK_COMMAND, title: risk.title, arguments: [path], tooltip: risk.tooltip },
                }],
                dispose(): void {},
            };
        },
    };
    monaco.languages.registerCodeLensProvider({ scheme }, provider);

    return {
        refresh(): void {
            byPath = new Map();
            known.clear();
            changed.fire(provider);
        },
        setEnabled(next): void {
            if (next !== enabled) {
                enabled = next;
                changed.fire(provider);
            }
        },
    };
}
