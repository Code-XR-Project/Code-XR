import type { mountExperimentView as MountExperimentView } from '@codexr/experiment-mode/view.js';
import type { ExperimentApi, ExperimentStatus, ExperimentViewModel } from '../../shared/experiment.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import './experiment.css';

/**
 * #1027: experiment mode in the IDE's window. The study screens are the
 * shared package's (`mountExperimentView`), inside a floating panel: a large
 * sheet for the setup, consent and questionnaires, a card docked at the
 * bottom right while a task is on screen, so the participant keeps working
 * in the IDE beside it. The status bar carries the recording indicator
 * whenever a session records, in every window.
 *
 * What only the renderer sees is reported here: files activated in the
 * editor and the scene panel shown or hidden. While the block's condition
 * turns the Code-XR views off, `onSceneAllowed(false)` lets the workbench
 * close the scene it shows.
 */

export interface ExperimentPanelDeps {
    readonly api: ExperimentApi;
    /** Where the recording indicator goes (the start of the status bar). */
    readonly statusSlot: HTMLElement;
    onSceneAllowed(allowed: boolean): void;
    onError(message: string): void;
}

export interface ExperimentPanel {
    open(): void;
    fileOpened(path: string): void;
    sceneVisible(visible: boolean): void;
    /** #1050: false while the study's current condition has the Code-XR views off. */
    sceneAllowed(): boolean;
    readonly element: HTMLElement;
}

type MountedView = ReturnType<typeof MountExperimentView>;

function injectStyles(EXPERIMENT_CSS: string): void {
    if (!document.getElementById('codexr-experiment-css')) {
        const style = document.createElement('style');
        style.id = 'codexr-experiment-css';
        style.textContent = EXPERIMENT_CSS;
        document.head.append(style);
    }
}

export function createExperimentPanel(deps: ExperimentPanelDeps): ExperimentPanel {
    const body = el('div', { className: 'xp-body' });
    const collapse = el('button', { className: 'ui-button ghost', text: '–', attrs: { type: 'button', title: t('experiment.collapse'), 'aria-label': t('experiment.collapse'), 'data-testid': 'experiment-collapse' } });
    const close = el('button', { className: 'ui-button ghost', text: '×', attrs: { type: 'button', title: t('experiment.close'), 'aria-label': t('experiment.close'), 'data-testid': 'experiment-panel-close' } });
    const panel = el('section', { className: 'xp-panel', attrs: { hidden: '', role: 'dialog', 'aria-label': t('experiment.panel'), 'data-testid': 'experiment-panel', 'data-size': 'large' } }, [
        el('header', { className: 'xp-head' }, [el('span', { className: 'xp-head-title', text: t('experiment.panel') }), collapse, close]),
        body,
    ]);
    document.body.append(panel);
    const indicator = el('button', { className: 'status-item status-experiment', attrs: { type: 'button', hidden: '', 'data-testid': 'experiment-status' } });
    deps.statusSlot.prepend(indicator);

    let model: ExperimentViewModel | null = null;
    let status: ExperimentStatus | null = null;
    let collapsed = false;
    let sceneShown = false;
    // #1083: the study screens (the shared package's view and its CSS, ~50 KB) load the first
    // time the panel is shown, not at start-up: most sessions never open experiment mode.
    let view: MountedView | null = null;
    let loading: Promise<void> | null = null;
    const ensureView = (): Promise<void> => {
        loading ??= import('@codexr/experiment-mode/view.js').then(({ EXPERIMENT_CSS, mountExperimentView }) => {
            injectStyles(EXPERIMENT_CSS);
            view = mountExperimentView(body, {
                post: (message) => {
                    deps.api.send(message).catch((error: unknown) => deps.onError(error instanceof Error ? error.message : String(error)));
                },
            });
            if (model) {
                view.update(model);
            }
        }).catch((error: unknown) => {
            loading = null;
            deps.onError(error instanceof Error ? error.message : String(error));
        });
        return loading;
    };
    const reveal = (): void => {
        panel.hidden = false;
        void ensureView();
    };

    const layout = (): void => {
        const compact = model?.mode === 'session' && model.phase === 'task';
        panel.dataset.size = compact ? 'compact' : 'large';
        panel.dataset.collapsed = String(compact && collapsed);
        collapse.hidden = !compact;
        // A recording session cannot be closed away, only minimised: the indicator and the task stay reachable.
        close.hidden = status?.recording === true;
    };

    const showModel = (next: ExperimentViewModel): void => {
        model = next;
        view?.update(next);
        layout();
    };

    const showStatus = (next: ExperimentStatus): void => {
        const sceneWas = status?.sceneAllowed ?? true;
        const wasRecording = status?.recording === true;
        status = next;
        // A scene already on screen when recording starts counts from then on.
        if (next.recording && !wasRecording && sceneShown) {
            deps.api.record('scene.shown').catch(() => undefined);
        }
        indicator.hidden = !next.recording;
        indicator.dataset.paused = String(next.paused);
        const participant = next.participantId ?? '';
        indicator.textContent = `● ${t(next.paused ? 'experiment.recordingPaused' : 'experiment.recording', { participant })}`;
        indicator.title = t('experiment.recordingTitle', { participant });
        if (next.recording) {
            reveal();
        }
        if (sceneWas !== next.sceneAllowed) {
            deps.onSceneAllowed(next.sceneAllowed);
        }
        layout();
    };

    collapse.addEventListener('click', () => {
        collapsed = !collapsed;
        collapse.textContent = collapsed ? '+' : '–';
        collapse.title = t(collapsed ? 'experiment.expand' : 'experiment.collapse');
        layout();
    });
    close.addEventListener('click', () => {
        panel.hidden = true;
        void deps.api.send({ type: 'close' });
    });
    indicator.addEventListener('click', () => {
        reveal();
        collapsed = false;
        layout();
    });
    deps.api.onModel(showModel);
    deps.api.onStatus(showStatus);
    void deps.api.snapshot().then((snapshot) => {
        showModel(snapshot.model);
        showStatus(snapshot.status);
    }).catch((error: unknown) => deps.onError(error instanceof Error ? error.message : String(error)));

    const report = (kind: 'file.opened' | 'scene.shown' | 'scene.hidden', path?: string): void => {
        if (status?.recording) {
            deps.api.record(kind, path === undefined ? undefined : { path }).catch(() => undefined);
        }
    };

    return {
        element: panel,
        open: () => {
            reveal();
            collapsed = false;
            layout();
        },
        fileOpened: (path) => report('file.opened', path),
        sceneVisible: (visible) => {
            sceneShown = visible;
            report(visible ? 'scene.shown' : 'scene.hidden');
        },
        sceneAllowed: () => status?.sceneAllowed ?? true,
    };
}
