import { t } from '../shared/i18n/i18n.ts';
import { ANALYSIS_KIND_INFO, ANALYSIS_KINDS, DEFAULT_LAST_ANALYSIS_KIND, type AnalysisKind } from '../shared/analysisKinds.ts';
import type { AnalysisStartResult, AutoStartMode, CodeXRApi, PythonEnvStatus } from '../shared/api.ts';
import { el, icon } from './dom.ts';
import { INFO_ICON, LIVEPANEL_ICON, PLAY_ICON, XR_ICON } from './codexr/codexrIcons.ts';

/**
 * The "Analyse" section of the Code-XR view (#16, #396): starts an analysis of the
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
    switch (mode) {
        case 'XR': return deep ? { how: t('analysis.how.xrDeep'), ready: t('analysis.ready.xrDeep') } : { how: t('analysis.how.xr'), ready: t('analysis.ready.xr') };
        case 'LivePanel': return deep ? { how: t('analysis.how.livePanelDeep'), ready: t('analysis.ready.livePanelDeep') } : { how: t('analysis.how.livePanel'), ready: t('analysis.ready.livePanel') };
        case 'VisualizeDOM': return { how: t('analysis.how.dom'), ready: t('analysis.ready.dom') };
    }
}

/** The project kinds, as the view's buttons: the first (XR deep, the extension's default) is the primary one. */
// #851: after the primary one, XR before LivePanel, so the rows read as two pairs.
const PROJECT_BUTTONS: readonly AnalysisKind[] = ['project-xr-deep', ...ANALYSIS_KINDS
    .filter((kind) => kind !== 'project-xr-deep' && ANALYSIS_KIND_INFO[kind].target === 'project')
    .sort((a, b) => Number(ANALYSIS_KIND_INFO[a].mode !== 'XR') - Number(ANALYSIS_KIND_INFO[b].mode !== 'XR'))];

export function createAnalysisRunView(
    container: HTMLElement,
    api: CodeXRApi['analysis'],
    callbacks: {
        onStatus(message: string): void;
        /** #153: an analysis started (shown as a progress notification until it ends). */
        onStarted?(title: string, automatic: boolean): void;
        /** `quiet`: nothing went wrong, the start was skipped (#1050), so nothing is announced. */
        onFinished?(ok: boolean, message: string, quiet?: boolean): void;
        /** #1050: whether an automatic analysis may start now (not while a study condition has the views off). */
        autoAllowed?(): boolean;
    },
): AnalysisRunView {
    // #851 (R8): one primary action (the extension's default, XR deep), the other
    // project analyses as quiet rows under it; the full menu label is each one's tooltip.
    const buttons = PROJECT_BUTTONS.map((kind, index) => {
        const info = ANALYSIS_KIND_INFO[kind];
        const button = index === 0
            ? el('button', { className: 'ui-button is-primary codexr-analyse-primary', attrs: { type: 'button', title: info.label, 'data-testid': `analyse-${kind}` } }, [
                icon(PLAY_ICON), el('span', { text: t('analysis.primary') }),
            ])
            : el('button', { className: 'codexr-action', attrs: { type: 'button', title: info.label, 'aria-label': info.label, 'data-testid': `analyse-${kind}` } }, [
                icon(info.mode === 'XR' ? XR_ICON : LIVEPANEL_ICON),
                el('span', { className: 'codexr-action-label', text: info.mode }),
                el('span', { className: 'codexr-action-detail', text: info.deep ? t('analysis.withSubfolders') : t('analysis.topFolderOnly') }),
            ]);
        button.addEventListener('click', () => start(false, { kind, path: '' }));
        return button;
    });
    const [primary, ...others] = buttons;
    const note = el('p', { className: 'ui-field-hint codexr-hint', attrs: { 'data-testid': 'analysis-note' } });
    const auto = el('input', { className: 'ui-switch', attrs: { type: 'checkbox', role: 'switch', id: 'analysis-auto-start', 'data-testid': 'analysis-auto-start' } });
    const autoLabel = el('label', { className: 'codexr-switch-row', attrs: { for: 'analysis-auto-start' } }, [el('span', { text: t('analysis.autoStart') }), auto]);
    // #396: `container` is the Analyse section of the Code-XR view, which draws its header.
    // #851: the long introduction is the tooltip of an info mark beside the other analyses' label.
    const intro = t('analysis.intro');
    container.append(el('div', { className: 'env-body codexr-analyse' }, [
        ...(primary ? [primary] : []),
        note,
        el('div', { className: 'codexr-subhead' }, [
            el('span', { className: 'ui-section-label', text: t('analysis.other') }),
            el('span', { className: 'codexr-info', attrs: { tabindex: '0', role: 'img', title: intro, 'aria-label': intro, 'data-testid': 'analysis-intro' } }, [icon(INFO_ICON)]),
        ]),
        el('div', { className: 'codexr-actions', attrs: { role: 'group', 'aria-label': t('analysis.other') } }, others),
        autoLabel,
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
        note.textContent = running ? t('analysis.note.running')
            : !hasFolder ? t('analysis.note.noFolder')
            : !pythonReady ? t('analysis.note.noPython')
            : '';
        note.hidden = note.textContent === '';
    };

    function start(automatic: boolean, request: AnalysisRequest = { kind: 'project-xr-deep', path: '' }): void {
        if (automatic && callbacks.autoAllowed?.() === false) {
            // #1050: no city, no launch animation and no toast in a condition without the views.
            autoRoot = null;
            return;
        }
        running = true;
        if (!automatic) {
            last = request.kind;
        }
        update();
        const { how, ready } = describe(request.kind);
        const what = ANALYSIS_KIND_INFO[request.kind].target === 'project' ? t('analysis.theProject') : request.path || t('analysis.theFolder');
        const title = automatic ? t('analysis.startedAuto', { how }) : t('analysis.started', { what, how });
        callbacks.onStatus(title);
        callbacks.onStarted?.(title, automatic);
        api.analyse(request.kind, request.path, { auto: automatic }).then((result: AnalysisStartResult) => {
            if (!result.ok && result.reason === 'skipped') {
                callbacks.onStatus('');
                callbacks.onFinished?.(false, result.message, true);
                return;
            }
            callbacks.onStatus(result.ok ? t('analysis.done') : result.message);
            callbacks.onFinished?.(result.ok, result.ok ? t('analysis.readyBeside', { ready }) : result.message);
        }, (error: unknown) => {
            callbacks.onStatus(t('analysis.failed', { error: String(error) }));
            callbacks.onFinished?.(false, t('analysis.failed', { error: String(error) }));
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
                callbacks.onStatus(t('analysis.waitingForDependencies'));
            }
            startPendingAuto();
        },
    };
}
