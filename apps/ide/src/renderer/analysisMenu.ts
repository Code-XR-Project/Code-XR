import { t } from '../shared/i18n/i18n.ts';
import { ANALYSIS_KIND_INFO, applicableKinds, kindAppliesTo, type AnalysisKind, type AnalysisSubject, type AnalysisTarget } from '../shared/analysisKinds.ts';
import type { ContextMenuItem } from './contextMenuModel.ts';

/**
 * #398: the analyses a context menu offers on a file, a folder or the open
 * folder, as the extension's menus do: "Run Last: <kind>" at the top level
 * when the last kind applies there, and the "Code-XR: Analysis" submenu with
 * every kind that applies (file, folder, project, DOM; separated by target).
 * Pure: `main.ts` hands in what runs.
 */

export interface AnalysisMenuOptions {
    /** An analysis can start now (Python ready, a folder open, none running). */
    readonly enabled: boolean;
    readonly lastKind: AnalysisKind;
    /** Starts `kind` on `path` (a workspace path; `''` for a project kind). */
    run(kind: AnalysisKind, path: string): void;
    /** Prefix of the entries' test ids (`explorer-menu`, `tab-menu`). */
    readonly testPrefix: string;
}

export function analysisSubmenuLabel(): string {
    return t('analysisMenu.submenu');
}

/** The workspace path a kind runs on, from what the menu was opened on. */
export function pathForKind(kind: AnalysisKind, subject: AnalysisSubject): string {
    return ANALYSIS_KIND_INFO[kind].target === 'project' || subject.type === 'project' ? '' : subject.path;
}

export function runLastLabel(kind: AnalysisKind): string {
    return t('analysisMenu.runLast', { label: ANALYSIS_KIND_INFO[kind].label });
}

export function analysisMenuItems(subject: AnalysisSubject, options: AnalysisMenuOptions): ContextMenuItem[] {
    const { enabled, lastKind, run, testPrefix } = options;
    const submenu: ContextMenuItem[] = [];
    let previous: AnalysisTarget | null = null;
    for (const kind of applicableKinds(subject)) {
        if (previous !== null && (kind.target !== previous || kind.mode === 'VisualizeDOM')) {
            submenu.push({ separator: true });
        }
        previous = kind.target;
        submenu.push({ label: kind.label, enabled, run: () => run(kind.id, pathForKind(kind.id, subject)), testId: `${testPrefix}-analysis-${kind.id}` });
    }
    const items: ContextMenuItem[] = [];
    if (kindAppliesTo(lastKind, subject)) {
        items.push({ label: runLastLabel(lastKind), enabled, run: () => run(lastKind, pathForKind(lastKind, subject)), testId: `${testPrefix}-analysis-run-last` });
    }
    items.push({ label: analysisSubmenuLabel(), submenu, testId: `${testPrefix}-analysis` });
    return items;
}

/** The parent folder of a workspace path (`src/a.ts` -> `src`, `a.ts` -> `''`, the open folder). */
export function parentPath(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '' : path.slice(0, slash);
}

/**
 * The command palette's target for a kind: the open folder for a project
 * kind, the active editor's file for a file kind (when it applies), its
 * folder for a folder kind; null when there is none.
 */
export function paletteTarget(kind: AnalysisKind, activeFile: string | null): string | null {
    switch (ANALYSIS_KIND_INFO[kind].target) {
        case 'project': return '';
        case 'directory': return activeFile === null ? null : parentPath(activeFile);
        case 'file': return activeFile !== null && kindAppliesTo(kind, { type: 'file', path: activeFile }) ? activeFile : null;
    }
}
