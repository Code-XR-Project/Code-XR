import { t } from '../../shared/i18n/i18n.ts';
import type { CodeXRApi, SceneInfo } from '../../shared/api.ts';
import type { CodeXrViewApi, SceneModes } from '../../shared/codexr.ts';
import { closeIcon, el, icon } from '../dom.ts';
import { CHEVRON_DOWN_ICON, HEADSET_ICON, INFO_ICON, OPEN_EXTERNAL_ICON, REVEAL_ICON, SHARE_ICON, STOP_SHARE_ICON, XR_ICON } from './codexrIcons.ts';
import { analysedFilesLabel, analysisKindLabel, displayAddress, enterXrNote, enterXrState, INITIAL_SHARE_VIEW, ipcErrorMessage, reduceShare, shareControls, type ShareAction, type ShareView } from '../sceneHeaderModel.ts';
import type { CodeXrSection } from './codexrView.ts';
import { modeLabel, modePicker, withActive } from './sceneModel.ts';

/**
 * #399 (CI7): the Scene section of the Code-XR view: the scene this window
 * shows, its analysis (switched for everyone in the room, through the
 * message the scene's own menu sends), and its controls: Enter XR, open in
 * the browser, join from a headset, share, reveal the active file, close.
 *
 * Like the scene's header it never names a server: every call acts on "this
 * window's scene" in the main process.
 */
export interface SceneSection {
    show(scene: SceneInfo): void;
    close(): void;
}

export function createSceneSection(
    section: CodeXrSection,
    api: { readonly analysis: CodeXRApi['analysis']; readonly codexr: CodeXrViewApi },
    hooks: {
        onStatus(message: string): void;
        onError(message: string): void;
        /** Marks the active editor's file in the scene, or says why not. */
        revealActiveFile(): void;
        closeScene(): void;
        /** Whether Settings allows sharing beyond this computer. */
        sharingAllowed(): boolean;
    },
): SceneSection {
    const empty = el('p', { className: 'muted small codexr-empty', attrs: { 'data-testid': 'codexr-scene-empty' }, text: t('scene.empty') });

    // #851 (R8): a card for what the scene is (kind, name on up to two lines, files, address),
    // the analysis picker as a styled select, then the actions as quiet icon rows.
    const kind = el('span', { className: 'ui-badge is-accent codexr-scene-kind', attrs: { 'data-testid': 'codexr-scene-kind' } });
    const title = el('span', { className: 'codexr-scene-name', attrs: { 'data-testid': 'codexr-scene-title' } });
    const files = el('span', { className: 'codexr-scene-files', attrs: { 'data-testid': 'codexr-scene-files' } });
    const local = el('span', { className: 'codexr-address-value', attrs: { 'data-testid': 'codexr-scene-local' } });
    const publicUrl = el('span', { className: 'codexr-address-value', attrs: { 'data-testid': 'codexr-scene-public' } });
    const publicLine = el('div', { className: 'codexr-address' }, [el('span', { className: 'codexr-address-label', text: t('scene.shared') }), publicUrl]);

    const mode = el('select', { className: 'codexr-select', attrs: { id: 'codexr-scene-mode', 'data-testid': 'codexr-scene-mode' } });
    const analysisHelp = t('scene.analysisHelp');
    const modeField = el('div', { className: 'codexr-field' }, [
        el('div', { className: 'codexr-subhead' }, [
            el('label', { className: 'ui-section-label', text: t('scene.analysis'), attrs: { for: 'codexr-scene-mode' } }),
            el('span', { className: 'codexr-info', attrs: { tabindex: '0', role: 'img', title: analysisHelp, 'aria-label': analysisHelp } }, [icon(INFO_ICON)]),
        ]),
        el('div', { className: 'codexr-select-wrap' }, [mode, icon(CHEVRON_DOWN_ICON, 'codexr-select-chevron')]),
    ]);

    const action = (path: string, text: string, testId: string, titleText: string): { readonly button: HTMLButtonElement; readonly label: HTMLElement } => {
        const label = el('span', { className: 'codexr-action-label', text });
        const button = el('button', { className: 'codexr-action', attrs: { type: 'button', title: titleText, 'data-testid': testId } }, [icon(path), label]);
        return { button, label };
    };
    const enter = el('button', { className: 'ui-button codexr-scene-enter', attrs: { type: 'button', title: t('scene.enterXrTitle'), 'data-testid': 'codexr-scene-enter-xr' } }, [
        icon(XR_ICON), el('span', { text: t('scene.enterXr') }),
    ]);
    const browser = action(OPEN_EXTERNAL_ICON, t('codexr.openInBrowser'), 'codexr-scene-open-browser', t('scene.openInBrowserTitle')).button;
    const headsetToggle = action(HEADSET_ICON, t('scene.onHeadset'), 'codexr-scene-on-headset', t('scene.onHeadsetTitle')).button;
    headsetToggle.setAttribute('aria-expanded', 'false');
    headsetToggle.setAttribute('aria-controls', 'codexr-scene-headset');
    const shareAction = action(SHARE_ICON, t('scene.share'), 'codexr-scene-share', t('scene.shareTitle'));
    const share = shareAction.button;
    const stop = action(STOP_SHARE_ICON, t('scene.stopSharing'), 'codexr-scene-stop-sharing', t('scene.stopSharingTitle')).button;
    const reveal = action(REVEAL_ICON, t('scene.revealActive'), 'codexr-scene-reveal', t('scene.revealActiveTitle')).button;
    // The scene's close is a header button of the section, like the Servers' Stop all.
    const close = el('button', { className: 'icon-button', attrs: { type: 'button', title: t('scene.closeTitle'), 'aria-label': t('scene.close'), 'data-testid': 'codexr-scene-close' } }, [closeIcon()]);
    section.actions.append(close);
    const noteText = el('span', { className: 'codexr-notice-text', attrs: { role: 'status' } });
    const note = el('div', { className: 'codexr-notice', attrs: { 'data-testid': 'codexr-scene-note' } }, [icon(INFO_ICON), noteText]);
    const headset = el('div', { className: 'codexr-headset', attrs: { id: 'codexr-scene-headset', 'data-testid': 'codexr-scene-headset' } });

    const body = el('div', { className: 'env-body codexr-scene', attrs: { 'data-testid': 'codexr-scene' } }, [
        el('div', { className: 'codexr-scene-card' }, [
            el('div', { className: 'codexr-scene-head' }, [kind, files]),
            title,
            el('div', { className: 'codexr-address' }, [el('span', { className: 'codexr-address-label', text: t('scene.local') }), local]),
            publicLine,
        ]),
        modeField,
        enter,
        el('div', { className: 'codexr-actions', attrs: { role: 'group', 'aria-label': t('codexr.section.scene') } }, [browser, headsetToggle, share, stop, reveal]),
        note,
        headset,
    ]);
    section.body.replaceChildren(empty, body);

    let scene: SceneInfo | null = null;
    let modes: SceneModes | null = null;
    let modeRequest = 0;
    let shareView: ShareView = INITIAL_SHARE_VIEW;
    let headsetOpen = false;
    let headsetRequest = 0;

    function say(message: string): void {
        // #851: at most three lines in the narrow column; the whole sentence on hover.
        noteText.textContent = message;
        note.title = message;
        note.hidden = message === '';
    }

    function drawModes(): void {
        const picker = modePicker(modes);
        modeField.hidden = !picker.visible;
        mode.replaceChildren(...picker.choices.map((choice) => {
            const option = el('option', { text: choice.label, attrs: { value: choice.value } });
            option.disabled = choice.disabled;
            if (choice.title) {
                option.title = choice.title;
            }
            return option;
        }));
        mode.value = picker.selected;
    }

    function loadModes(): void {
        const asked = ++modeRequest;
        api.codexr.sceneModes().then((next) => {
            if (asked === modeRequest) {
                modes = next;
                drawModes();
            }
        }, (reason: unknown) => hooks.onError(`Could not read the scene's analyses: ${ipcErrorMessage(reason)}`));
    }

    function drawShare(): void {
        const controls = shareControls(shareView);
        const allowed = hooks.sharingAllowed();
        share.hidden = !controls.shareVisible;
        // The side bar is narrow: the header's longer label only while the tunnel starts.
        shareAction.label.textContent = shareView.status === 'starting' ? controls.shareLabel : t('scene.share');
        share.disabled = controls.shareDisabled || !allowed;
        share.title = allowed ? t('scene.shareTitle') : t('scene.shareOff');
        stop.hidden = !controls.stopVisible;
        stop.disabled = controls.stopDisabled;
        publicLine.hidden = controls.publicUrl === null;
        publicUrl.textContent = controls.publicUrl ?? '';
        publicUrl.title = controls.publicUrl ?? '';
        if (controls.error !== null) {
            say(controls.error);
        }
    }

    function dispatch(action: ShareAction): void {
        shareView = reduceShare(shareView, action);
        drawShare();
        if (headsetOpen && (action.type === 'update' || action.type === 'reset')) {
            drawHeadset();
        }
    }

    function drawHeadset(): void {
        headset.hidden = !headsetOpen;
        headsetToggle.setAttribute('aria-expanded', String(headsetOpen));
        if (!headsetOpen) {
            headset.replaceChildren();
            return;
        }
        const asked = ++headsetRequest;
        // #518: the QR encoder loads with the first headset panel (sceneQr.ts).
        Promise.all([api.analysis.headsetLink(), import('../sceneQr.ts')]).then(([link, { qrSvg }]) => {
            if (asked !== headsetRequest) {
                return;
            }
            headset.replaceChildren(...(link
                ? [
                    qrSvg(link, 'codexr-scene-headset-qr'),
                    el('p', { className: 'ui-field-hint', text: t('scene.headsetHelp') }),
                    el('p', { className: 'codexr-address-value', text: link, attrs: { title: link } }),
                ]
                : [el('p', { className: 'ui-field-hint', text: 'A standalone headset needs an address it can reach: share the scene, and the code to scan appears here.' })]));
        }, (reason: unknown) => hooks.onError(`Could not read the headset address: ${ipcErrorMessage(reason)}`));
    }

    function draw(): void {
        empty.hidden = scene !== null;
        body.hidden = scene === null;
        close.hidden = scene === null;
        section.setBadge(scene === null ? '' : '1');
        if (!scene) {
            return;
        }
        kind.textContent = analysisKindLabel(scene.kind);
        title.textContent = scene.target;
        title.title = scene.targetPath;
        files.textContent = analysedFilesLabel(scene.files);
        files.hidden = files.textContent === '';
        local.textContent = displayAddress(scene.url);
        local.title = scene.url;
        // A LivePanel is a 2D page: nothing to enter (#483: nor where the IDE has no WebXR).
        enter.hidden = !enterXrState(scene).visible;
    }

    mode.addEventListener('change', () => {
        const target = mode.value;
        if (!target || target === modes?.active) {
            return;
        }
        mode.disabled = true;
        api.codexr.switchSceneMode(target).then((result) => {
            if (result.ok) {
                modes = withActive(modes, target);
                hooks.onStatus(`The scene now shows ${modeLabel(modes, target)}.`);
            } else {
                hooks.onError(result.message);
            }
            drawModes();
        }, (reason: unknown) => {
            hooks.onError(ipcErrorMessage(reason));
            drawModes();
        }).finally(() => {
            mode.disabled = false;
        });
    });
    enter.addEventListener('click', () => {
        say('');
        enter.disabled = true;
        api.analysis.enterXr().then((result) => say(enterXrNote(result)), (reason: unknown) => say(ipcErrorMessage(reason)))
            .finally(() => {
                enter.disabled = false;
            });
    });
    browser.addEventListener('click', () => {
        api.analysis.openSceneInBrowser().catch((reason: unknown) => hooks.onError(`Could not open the browser: ${ipcErrorMessage(reason)}`));
    });
    headsetToggle.addEventListener('click', () => {
        headsetOpen = !headsetOpen;
        drawHeadset();
    });
    share.addEventListener('click', () => {
        const shown = scene;
        say('');
        dispatch({ type: 'share' });
        api.analysis.shareScene().then(
            (state) => { if (shown === scene) { dispatch({ type: 'update', share: state }); } },
            (reason: unknown) => { if (shown === scene) { dispatch({ type: 'failed', message: ipcErrorMessage(reason) }); } },
        );
    });
    stop.addEventListener('click', () => {
        const shown = scene;
        say('');
        dispatch({ type: 'stop' });
        api.analysis.stopSharingScene().then(
            (state) => { if (shown === scene) { dispatch({ type: 'update', share: state }); } },
            (reason: unknown) => { if (shown === scene) { dispatch({ type: 'failed', message: ipcErrorMessage(reason) }); } },
        );
    });
    reveal.addEventListener('click', () => hooks.revealActiveFile());
    close.addEventListener('click', () => hooks.closeScene());

    api.analysis.onDidChangeSceneShare((event) => {
        if (scene && event.url === scene.url) {
            dispatch({ type: 'update', share: event.share });
        }
    });
    api.analysis.onDidChangeSceneFiles((event) => {
        if (scene && event.url === scene.url) {
            files.textContent = analysedFilesLabel(event.files);
            files.hidden = files.textContent === '';
        }
    });
    api.codexr.onDidChangeSceneMode((event) => {
        if (scene && event.url === scene.url) {
            modes = withActive(modes, event.active);
            drawModes();
            // What the scene can open may have changed too (a graph computed...).
            loadModes();
        }
    });
    // Settings may turn sharing off or on.
    api.codexr.onDidChangeServers(() => drawShare());

    say('');
    headset.hidden = true;
    draw();
    return {
        show(next: SceneInfo): void {
            const changed = scene?.url !== next.url;
            scene = next;
            if (changed) {
                say(enterXrState(next).note);
                modes = null;
                drawModes();
                headsetOpen = false;
                drawHeadset();
            }
            dispatch({ type: 'reset', share: next.share });
            draw();
            loadModes();
        },
        close(): void {
            scene = null;
            modes = null;
            modeRequest += 1;
            headsetOpen = false;
            drawHeadset();
            draw();
        },
    };
}
