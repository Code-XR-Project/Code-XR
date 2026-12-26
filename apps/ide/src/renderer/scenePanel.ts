import type { CodeXRApi, SceneAddress, SceneInfo, SceneLoadState, SceneUpdatedEvent } from '../shared/api.ts';
import { t } from '../shared/i18n/i18n.ts';
import { closeIcon, el, icon } from './dom.ts';
import { createSceneXrControls } from './sceneXrControls.ts';
import { COPY_ICON, SHARE_ICON, STOP_SHARE_ICON } from './codexr/codexrIcons.ts';
import {
    analysedFilesLabel, analysisKindLabel, displayAddress, INITIAL_SHARE_VIEW, initialSceneLoad, reduceShare, SCENE_LOADING, SCENE_PLACEHOLDER_TIMEOUT_MS, SceneReports,
    SCENE_STATUS_TICK_MS, initialSceneStatus, sceneFreshness, sceneLoadView, scenePlaceholderText, sceneStatusLabel, sceneStatusTitle, sceneStatusVisible, shareControls,
    type SceneLoadView, type ShareAction, type ShareView,
} from './sceneHeaderModel.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * The analysis scene beside the code (#16). The scene itself is drawn by the
 * main process in a separate, locked-down view laid over `slot`; this panel
 * only reserves the space, keeps the main process told where it is, and
 * offers the header: what ran and on what, where it is served, and (#155)
 * sharing it through a Cloudflare tunnel.
 *
 * The header never names a server or sends an address: every request acts on
 * "this window's scene" in the main process, and copying is done there too.
 */
export interface ScenePanel {
    show(scene: SceneInfo): void;
    close(): void;
    /** CI12: takes the native view off the screen while a layer of the page (the guided tour) must be seen over it. */
    setSuspended(suspended: boolean): void;
}

/** #720: the scene placeholder's error tile (a circle with an exclamation mark). */
const PLACEHOLDER_ERROR_ICON = 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 8v5M12 16h.01';
const COPIED_MS = 1500;
/** O10 (#512): how long the chip stays highlighted after a refresh (no highlight under reduced motion: styles.css). */
const UPDATED_HIGHLIGHT_MS = 1200;

function copyButton(label: string, testId: string): HTMLButtonElement {
    return el('button', { className: 'icon-button scene-copy', attrs: { type: 'button', title: label, 'aria-label': label, 'data-testid': testId } }, [icon(COPY_ICON)]);
}

export function createScenePanel(
    area: HTMLElement,
    api: CodeXRApi['analysis'],
    callbacks: { setVisible(visible: boolean): void; onError(message: string): void },
): ScenePanel {
    const kind = el('span', { className: 'ui-badge is-accent scene-kind', attrs: { 'data-testid': 'scene-kind' } });
    const title = el('span', { className: 'scene-title', attrs: { 'data-testid': 'scene-title' } });
    const files = el('span', { className: 'scene-files', attrs: { 'data-testid': 'scene-files' } });
    const close = el('button', { className: 'icon-button', attrs: { type: 'button', title: 'Close the scene', 'aria-label': 'Close the scene' } }, [closeIcon()]);
    // O10 (#512): where the scene's analysis stands against the disk.
    const status = el('span', { className: 'scene-status', attrs: { 'data-testid': 'scene-status' } });
    const follow = el('button', { className: 'ui-button is-sm scene-follow', text: t('scene.status.follow'), attrs: { type: 'button', title: t('scene.status.followTitle'), 'data-testid': 'scene-follow' } });

    const localAddress = el('span', { className: 'scene-address', attrs: { 'data-testid': 'scene-local-address' } });
    const copyLocal = copyButton('Copy the local address', 'scene-copy-local');
    // #851 (R8): the toolbar's buttons are ghost icon buttons with a label that folds away in a narrow column.
    const shareLabel = el('span', { className: 'scene-tool-label', text: 'Share through Cloudflare' });
    const share = el('button', { className: 'scene-tool scene-share', attrs: { type: 'button', title: 'Share the scene beyond this computer through a Cloudflare quick tunnel', 'aria-label': 'Share through Cloudflare', 'data-testid': 'scene-share' } }, [icon(SHARE_ICON), shareLabel]);
    const stop = el('button', { className: 'scene-tool scene-share', attrs: { type: 'button', title: 'Stop sharing and revoke remote sessions', 'aria-label': 'Stop sharing', 'data-testid': 'scene-stop-sharing' } }, [
        icon(STOP_SHARE_ICON), el('span', { className: 'scene-tool-label', text: 'Stop sharing' }),
    ]);

    const publicAddress = el('span', { className: 'scene-address', attrs: { 'data-testid': 'scene-public-address' } });
    const copyPublic = copyButton('Copy the invitation link (guests join through it and a pairing code)', 'scene-copy-public');
    const publicRow = el('div', { className: 'scene-header-row' }, [
        el('span', { className: 'scene-address-label', text: 'Cloudflare' }), publicAddress, copyPublic,
    ]);
    const error = el('div', { className: 'scene-share-error', attrs: { role: 'status', 'data-testid': 'scene-share-error' } });

    // `report` is declared below; the controls only call it after a click or a scene change.
    const xr = createSceneXrControls(api, { onError: (message) => callbacks.onError(message), relayout: () => report() });
    const header = el('header', { className: 'scene-header', attrs: { 'data-testid': 'scene-header' } }, [
        el('div', { className: 'scene-header-row scene-title-row' }, [kind, title, files, status, follow, close]),
        // CI1: one row for where the scene is served and what to do with it (two before, plus an XR row).
        // #851: a 32px toolbar; the address and its copy button read as one field.
        el('div', { className: 'scene-header-row scene-actions-row' }, [
            el('span', { className: 'scene-address-field' }, [localAddress, copyLocal]), xr.row, el('span', { className: 'scene-header-spacer' }), share, stop,
        ]),
        publicRow,
        error,
        xr.note,
        xr.headset,
    ]);
    // O10 (#512): shown in the slot until the page loaded, and after it failed, under the (hidden) native view.
    // #720: the shared empty-state pattern: a spinner while the page loads, an error tile once it failed.
    const placeholderSpinner = el('span', { className: 'ui-spinner scene-placeholder-spinner', attrs: { 'aria-hidden': 'true' } });
    const placeholderIcon = el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true', hidden: '' } }, [icon(PLACEHOLDER_ERROR_ICON)]);
    const placeholderText = el('p', { className: 'scene-placeholder-text ui-empty-text', attrs: { role: 'status' } });
    const reload = el('button', { className: 'ui-button is-sm', text: t('scene.placeholder.reload'), attrs: { type: 'button', title: t('scene.placeholder.reloadTitle'), 'data-testid': 'scene-reload' } });
    const rerun = el('button', { className: 'ui-button is-sm', text: t('scene.placeholder.rerun'), attrs: { type: 'button', title: t('scene.placeholder.rerunTitle'), 'data-testid': 'scene-rerun' } });
    const placeholderActions = el('div', { className: 'scene-placeholder-actions ui-empty-actions' }, [reload, rerun]);
    const placeholder = el('div', { className: 'scene-placeholder ui-empty', attrs: { 'data-testid': 'scene-placeholder' } }, [placeholderSpinner, placeholderIcon, placeholderText, placeholderActions]);
    const slot = el('div', { className: 'scene-slot', attrs: { 'data-testid': 'scene-slot' } }, [placeholder]);
    area.replaceChildren(header, slot);

    let open = false;
    let suspended = false;
    let current: SceneInfo | null = null;
    let shareView: ShareView = INITIAL_SHARE_VIEW;
    let frame = 0;
    let load: SceneLoadView = SCENE_LOADING;
    /** What the main process reported, kept for a scene the panel does not show yet (#550, #576). */
    const reports = new SceneReports();
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    let sceneStatus: SceneUpdatedEvent | null = null;
    let updatedAt = Date.now();
    let reportedStatusAt = Date.now();
    let highlightTimer: ReturnType<typeof setTimeout> | undefined;
    const report = (): void => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
            const rect = slot.getBoundingClientRect();
            // O10: the native view stays hidden until its page loaded, so the placeholder shows.
            // A timeout reveals it anyway: the page may have loaded without the engine saying so,
            // and a working scene must never stay hidden behind the placeholder.
            const revealed = load.kind === 'loaded' || (load.kind === 'failed' && load.state === 'timeout');
            const visible = open && !suspended && revealed && rect.width > 0 && rect.height > 0;
            api.setSceneBounds(visible ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null)
                .catch((reason: unknown) => callbacks.onError(`Could not place the scene: ${String(reason)}`));
        });
    };
    new ResizeObserver(report).observe(slot);
    window.addEventListener('resize', report);

    function dispatch(action: ShareAction): void {
        shareView = reduceShare(shareView, action);
        const controls = shareControls(shareView);
        share.hidden = !controls.shareVisible;
        shareLabel.textContent = controls.shareLabel;
        share.setAttribute('aria-label', controls.shareLabel);
        share.disabled = controls.shareDisabled;
        share.setAttribute('aria-busy', String(shareView.status === 'starting'));
        stop.hidden = !controls.stopVisible;
        stop.disabled = controls.stopDisabled;
        publicRow.hidden = controls.publicUrl === null;
        publicAddress.textContent = controls.publicUrl ?? '';
        publicAddress.title = controls.publicUrl ?? '';
        error.hidden = controls.error === null;
        error.textContent = controls.error ?? '';
        error.title = controls.error ?? '';
        if (action.type === 'update' || action.type === 'reset') {
            xr.shareChanged();
        }
    }
    dispatch({ type: 'reset', share: { status: 'stopped' } });

    function copy(button: HTMLButtonElement, which: SceneAddress): void {
        const label = button.getAttribute('aria-label') ?? '';
        api.copySceneAddress(which).then(() => {
            button.classList.add('is-copied');
            button.title = 'Copied';
            setTimeout(() => {
                button.classList.remove('is-copied');
                button.title = label;
            }, COPIED_MS);
        }, (reason: unknown) => callbacks.onError(`Could not copy: ${errorText(reason)}`));
    }
    copyLocal.addEventListener('click', () => copy(copyLocal, 'local'));
    copyPublic.addEventListener('click', () => copy(copyPublic, 'invitation'));

    share.addEventListener('click', () => {
        const scene = current;
        dispatch({ type: 'share' });
        api.shareScene().then(
            (state) => {
                if (scene === current) { dispatch({ type: 'update', share: state }); }
            },
            (reason: unknown) => {
                if (scene === current) { dispatch({ type: 'failed', message: errorText(reason) }); }
            },
        );
    });
    stop.addEventListener('click', () => {
        const scene = current;
        dispatch({ type: 'stop' });
        api.stopSharingScene().then(
            (state) => {
                if (scene === current) { dispatch({ type: 'update', share: state }); }
            },
            (reason: unknown) => {
                if (scene === current) { dispatch({ type: 'failed', message: errorText(reason) }); }
            },
        );
    });
    api.onDidChangeSceneShare((event) => {
        if (current && event.url === current.url) {
            dispatch({ type: 'update', share: event.share });
        }
    });

    // #16: a save re-runs the analysis; the header follows the new count.
    api.onDidChangeSceneFiles((event) => {
        if (current && event.url === current.url) {
            files.textContent = analysedFilesLabel(event.files);
            files.hidden = files.textContent === '';
        }
    });

    function renderStatus(): void {
        if (!sceneStatusVisible(sceneStatus, load)) {
            status.hidden = true;
            follow.hidden = true;
            return;
        }
        const freshness = sceneFreshness(sceneStatus, updatedAt, Date.now());
        status.hidden = false;
        status.textContent = sceneStatusLabel(freshness);
        status.title = sceneStatusTitle(freshness);
        status.dataset['state'] = freshness.kind;
        follow.hidden = freshness.kind !== 'not-following';
    }
    renderStatus();
    // "Updated 12 s ago" moves on while nothing happens.
    setInterval(() => {
        if (open && sceneStatus) {
            renderStatus();
        }
    }, SCENE_STATUS_TICK_MS);

    function highlightUpdate(): void {
        clearTimeout(highlightTimer);
        status.classList.remove('is-updated');
        // Restarts the highlight when refreshes come close together.
        void status.offsetWidth;
        status.classList.add('is-updated');
        highlightTimer = setTimeout(() => status.classList.remove('is-updated'), UPDATED_HIGHLIGHT_MS);
    }

    api.onDidOpenScene(() => reports.opened());
    api.onDidUpdateScene((event) => {
        if (reports.status === null || event.url !== reports.status.url || event.revision > reports.status.revision) {
            reportedStatusAt = Date.now();
        }
        reports.status = event;
        if (!current || event.url !== current.url) {
            return;
        }
        const refreshed = sceneStatus !== null && event.revision > sceneStatus.revision;
        if (refreshed) {
            updatedAt = Date.now();
            highlightUpdate();
        }
        sceneStatus = event;
        if (event.files !== undefined) {
            files.textContent = analysedFilesLabel(event.files);
            files.hidden = files.textContent === '';
        }
        renderStatus();
    });
    follow.addEventListener('click', () => {
        follow.disabled = true;
        api.setFollowsChanges(true)
            .catch((reason: unknown) => callbacks.onError(errorText(reason)))
            .finally(() => { follow.disabled = false; });
    });

    function setLoad(next: SceneLoadView): void {
        load = next;
        clearTimeout(loadTimer);
        if (next.kind === 'loading') {
            const scene = current;
            loadTimer = setTimeout(() => {
                if (scene === current && load.kind === 'loading') {
                    setLoad(sceneLoadView('timeout'));
                }
            }, SCENE_PLACEHOLDER_TIMEOUT_MS);
        }
        placeholder.hidden = next.kind === 'loaded';
        if (next.kind === 'failed' && next.state === 'timeout') {
            callbacks.onError(t('scene.placeholder.timeoutRevealed'));
        }
        placeholderText.textContent = scenePlaceholderText(next);
        placeholderActions.hidden = next.kind !== 'failed';
        placeholderSpinner.hidden = next.kind !== 'loading';
        placeholderIcon.hidden = next.kind !== 'failed';
        placeholder.classList.toggle('is-error', next.kind === 'failed');
        reload.disabled = false;
        rerun.disabled = false;
        renderStatus();
        report();
    }
    api.onDidLoadScene((event) => {
        reports.load = event;
        if (current && event.url === current.url) {
            setLoad(sceneLoadView(event.state));
        }
    });
    reload.addEventListener('click', () => {
        const scene = current;
        setLoad(SCENE_LOADING);
        api.reloadScene().then(
            (state: SceneLoadState) => {
                if (scene === current) { setLoad(sceneLoadView(state)); }
            },
            (reason: unknown) => {
                if (scene === current) {
                    setLoad(sceneLoadView('failed'));
                    callbacks.onError(errorText(reason));
                }
            },
        );
    });
    rerun.addEventListener('click', () => {
        reload.disabled = true;
        rerun.disabled = true;
        // A new scene opens through onDidOpenScene when the analysis is done.
        api.rerunScene().then(
            (result) => {
                if (!result.ok) {
                    callbacks.onError(result.message);
                }
            },
            (reason: unknown) => callbacks.onError(errorText(reason)),
        ).finally(() => {
            reload.disabled = false;
            rerun.disabled = false;
        });
    });

    function hide(): void {
        open = false;
        current = null;
        reports.closed();
        clearTimeout(loadTimer);
        callbacks.setVisible(false);
        report();
    }
    close.addEventListener('click', () => {
        hide();
        api.closeScene().catch((reason: unknown) => callbacks.onError(String(reason)));
    });

    return {
        show(scene: SceneInfo): void {
            // It was closed while the startup animation was still playing.
            if (!reports.announced) {
                return;
            }
            open = true;
            current = scene;
            kind.textContent = analysisKindLabel(scene.kind);
            title.textContent = scene.target;
            title.title = scene.targetPath;
            files.textContent = analysedFilesLabel(scene.files);
            files.hidden = files.textContent === '';
            sceneStatus = initialSceneStatus(scene.url, reports.status);
            updatedAt = sceneStatus ? reportedStatusAt : Date.now();
            if (sceneStatus?.files !== undefined) {
                files.textContent = analysedFilesLabel(sceneStatus.files);
                files.hidden = files.textContent === '';
            }
            setLoad(initialSceneLoad(scene.url, reports.load));
            const address = displayAddress(scene.url);
            localAddress.textContent = address;
            localAddress.title = address;
            dispatch({ type: 'reset', share: scene.share });
            xr.show(scene);
            callbacks.setVisible(true);
            report();
        },
        close: hide,
        setSuspended(value: boolean): void {
            suspended = value;
            report();
        },
    };
}
