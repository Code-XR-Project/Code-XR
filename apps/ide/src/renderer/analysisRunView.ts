import { ANALYSIS_KIND_INFO, ANALYSIS_KINDS, DEFAULT_LAST_ANALYSIS_KIND, type AnalysisKind } from '../shared/analysisKinds.ts';
import type { AnalysisStartResult, AutoStartMode, CodeXRApi, PythonEnvStatus } from '../shared/api.ts';
import { el } from './dom.ts';

/**
 * The "Analyse" section of the Analysis view (#16): starts an analysis of the
 * open folder. The button is only enabled with a ready Python environment, and
 * the main process checks again, so nothing here can trigger a download.
 *
 * #139: with "Analyse in XR when a folder opens" on (the default), a folder
 * that opens is analysed unasked; without a ready Python environment the
 * analysis waits for one, and never sets it up by itself.
 */
export interface AnalysisRunView {
    setPython(status: PythonEnvStatus): void;
    setHasFolder(hasFolder: boolean): void;
    /** A folder has just opened in this window. */
    folderOpened(root: string): void;
    /**
     * #398: any kind of the catalogue (menus, palette, these buttons) on
     * `path`, a workspace path (`''` for a project kind); false when it cannot
     * start now. The kind becomes the window's "Run Last".
     */
    analyse(kind: AnalysisKind, path?: string): boolean;
    readonly canAnalyse: () => boolean;
    /** #398: the kind "Run Last" starts in this window: the last one started here, else the extension's default. */
    lastKind(): AnalysisKind;
    /** #398: `canAnalyse` or `lastKind` changed (the editor's context menu follows them). */
    onDidChange(listener: () => void): void;
}

/** What to analyse: a kind, on the open folder (`''`) or one of its files or folders (a workspace path). */
interface AnalysisRequest {
    readonly kind: AnalysisKind;
    readonly path: string;
}

/** How an analysis is named while it runs, and once its view is ready. */
function describe(kind: AnalysisKind): { readonly how: string; readonly ready: string } {
    const { mode, deep } = ANALYSIS_KIND_INFO[kind];
    const depth = deep ? ' (deep)' : '';
    switch (mode) {
        case 'XR': return { how: `in XR${depth}`, ready: `The XR${depth} scene` };
        case 'LivePanel': return { how: `as a LivePanel${depth}`, ready: `The LivePanel${depth}` };
        case 'VisualizeDOM': return { how: 'as a DOM scene', ready: 'The DOM scene' };
    }
}

/** The project kinds, as the view's buttons: the first (XR deep, the extension's default) is the primary one. */
const PROJECT_BUTTONS: readonly AnalysisKind[] = ['project-xr-deep', ...ANALYSIS_KINDS.filter((kind) => kind !== 'project-xr-deep' && ANALYSIS_KIND_INFO[kind].target === 'project')];

export function createAnalysisRunView(
    container: HTMLElement,
    api: CodeXRApi['analysis'],
    callbacks: {
        onStatus(message: string): void;
        /** #153: an analysis started (shown as a progress notification until it ends). */
        onStarted?(title: string, automatic: boolean): void;
        onFinished?(ok: boolean, message: string): void;
    },
): AnalysisRunView {
    const buttons = PROJECT_BUTTONS.map((kind, index) => {
        const button = el('button', { className: index === 0 ? 'primary-button' : 'secondary-button', text: ANALYSIS_KIND_INFO[kind].label, attrs: { type: 'button', 'data-testid': `analyse-${kind}` } });
        button.addEventListener('click', () => start(false, { kind, path: '' }));
        return button;
    });
    const note = el('p', { className: 'muted small', attrs: { 'data-testid': 'analysis-note' } });
    const auto = el('input', { attrs: { type: 'checkbox', id: 'analysis-auto-start', 'data-testid': 'analysis-auto-start' } });
    const autoLabel = el('label', { className: 'checkbox-row small', attrs: { for: 'analysis-auto-start' } }, [auto, el('span', { text: 'Analyse in XR when a folder opens' })]);
    container.append(el('section', { className: 'env-section', attrs: { 'aria-labelledby': 'analysis-run-heading' } }, [
        el('h3', { className: 'side-bar-subtitle', text: 'Analyse', attrs: { id: 'analysis-run-heading' } }),
        el('div', { className: 'env-body' }, [
            el('p', { className: 'small', text: 'Every file of the open folder as an XR scene or a 2D LivePanel beside the code; deep follows the subfolders. A file or a folder is analysed from its menu in the explorer (Code-XR: Analysis).' }),
            el('div', { className: 'env-actions' }, buttons),
            autoLabel,
            note,
        ]),
    ]));

    let pythonReady = false;
    let hasFolder = false;
    let running = false;
    let autoMode: AutoStartMode | null = null;
    /** A folder opened while auto-start was on but Python was not ready yet. */
    let pendingAuto = false;
    /** The folder of the automatic analysis waiting or running, so a folder announced twice is analysed once. */
    let autoRoot: string | null = null;
    let last: AnalysisKind = DEFAULT_LAST_ANALYSIS_KIND;
    const listeners = new Set<() => void>();
    const update = (): void => {
        for (const button of buttons) {
            button.disabled = running || !pythonReady || !hasFolder;
        }
        for (const listener of listeners) {
            listener();
        }
        note.textContent = running ? 'Analysing… the scene opens when it is ready.'
            : !hasFolder ? 'Open a folder to analyse it.'
            : !pythonReady ? 'Set up the Python environment above first.'
            : '';
    };

    function start(automatic: boolean, request: AnalysisRequest = { kind: 'project-xr-deep', path: '' }): void {
        running = true;
        if (!automatic) {
            last = request.kind;
        }
        update();
        const { how, ready } = describe(request.kind);
        const what = ANALYSIS_KIND_INFO[request.kind].target === 'project' ? 'the project' : request.path || 'the folder';
        const title = automatic ? `Analysing the opened project ${how}…` : `Analysing ${what} ${how}…`;
        callbacks.onStatus(title);
        callbacks.onStarted?.(title, automatic);
        api.analyse(request.kind, request.path, { auto: automatic }).then((result: AnalysisStartResult) => {
            callbacks.onStatus(result.ok ? 'Analysis ready.' : result.message);
            callbacks.onFinished?.(result.ok, result.ok ? `${ready} is ready beside the code.` : result.message);
        }, (error: unknown) => {
            callbacks.onStatus(`The analysis failed: ${String(error)}`);
            callbacks.onFinished?.(false, `The analysis failed: ${String(error)}`);
        }).finally(() => {
            running = false;
            if (automatic && !pendingAuto) {
                autoRoot = null;
            }
            update();
            // A folder that opened while this one was analysed has its turn now.
            startPendingAuto();
        });
    }

    function startPendingAuto(): void {
        if (!pendingAuto || autoMode === null || running || !hasFolder) {
            return;
        }
        if (autoMode === 'off') {
            pendingAuto = false;
            autoRoot = null;
            return;
        }
        if (pythonReady) {
            pendingAuto = false;
            start(true);
        }
    }

    auto.addEventListener('change', () => {
        const mode: AutoStartMode = auto.checked ? 'xr-deep' : 'off';
        api.setAutoStart(mode).then((saved) => {
            autoMode = saved;
            auto.checked = saved !== 'off';
        }, (error: unknown) => {
            auto.checked = autoMode !== 'off';
            callbacks.onStatus(`Could not save the choice: ${String(error)}`);
        });
    });
    api.autoStart().then((mode) => {
        autoMode = mode;
        auto.checked = mode !== 'off';
        startPendingAuto();
    }, (error: unknown) => callbacks.onStatus(`Could not read the analysis settings: ${String(error)}`));
    update();

    const canAnalyse = (): boolean => !running && pythonReady && hasFolder;
    return {
        canAnalyse,
        analyse(kind: AnalysisKind, path = ''): boolean {
            if (!canAnalyse()) {
                return false;
            }
            start(false, { kind, path: ANALYSIS_KIND_INFO[kind].target === 'project' ? '' : path });
            return true;
        },
        lastKind: () => last,
        onDidChange(listener: () => void): void {
            listeners.add(listener);
        },
        setPython(status: PythonEnvStatus): void {
            pythonReady = status.state === 'ready';
            update();
            startPendingAuto();
        },
        setHasFolder(value: boolean): void {
            hasFolder = value;
            if (!value) {
                pendingAuto = false;
                autoRoot = null;
            }
            update();
        },
        folderOpened(root: string): void {
            if (root === autoRoot) {
                return;
            }
            autoRoot = root;
            pendingAuto = true;
            if (autoMode === 'xr-deep' && !pythonReady) {
                callbacks.onStatus('The XR analysis starts once the analysis dependencies are installed.');
            }
            startPendingAuto();
        },
    };
}
