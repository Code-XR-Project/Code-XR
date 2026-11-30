import type { CodeXRApi, SceneInfo } from '../../shared/api.ts';
import type { CodeXrViewApi, SceneModes } from '../../shared/codexr.ts';
import { el } from '../dom.ts';
import { analysedFilesLabel, analysisKindLabel, displayAddress, INITIAL_SHARE_VIEW, ipcErrorMessage, reduceShare, shareControls, type ShareAction, type ShareView } from '../sceneHeaderModel.ts';
import { qrSvg } from '../sceneXrControls.ts';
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
    const empty = el('p', { className: 'muted small codexr-empty', attrs: { 'data-testid': 'codexr-scene-empty' }, text: 'No scene is open. Analyse the project above: its scene opens beside the code.' });

    const kind = el('span', { className: 'codexr-chip', attrs: { 'data-testid': 'codexr-scene-kind' } });
    const title = el('span', { className: 'codexr-row-name', attrs: { 'data-testid': 'codexr-scene-title' } });
    const files = el('span', { className: 'codexr-row-detail muted', attrs: { 'data-testid': 'codexr-scene-files' } });
    const local = el('span', { className: 'codexr-address-value', attrs: { 'data-testid': 'codexr-scene-local' } });
    const publicUrl = el('span', { className: 'codexr-address-value', attrs: { 'data-testid': 'codexr-scene-public' } });
    const publicLine = el('div', { className: 'codexr-address' }, [el('span', { className: 'codexr-address-label muted', text: 'Shared' }), publicUrl]);

    const mode = el('select', { className: 'settings-select codexr-scene-mode', attrs: { id: 'codexr-scene-mode', 'data-testid': 'codexr-scene-mode' } });
    const modeField = el('div', { className: 'codexr-field' }, [
        el('label', { className: 'codexr-field-label', text: 'Analysis', attrs: { for: 'codexr-scene-mode' } }),
        mode,
        el('p', { className: 'muted small codexr-field-help', text: 'Switches the scene for everyone in it, as its own Analyses menu does.' }),
    ]);

    const button = (text: string, testId: string, titleText: string): HTMLButtonElement =>
        el('button', { className: 'secondary-button', text, attrs: { type: 'button', title: titleText, 'data-testid': testId } });
    const enter = button('Enter XR', 'codexr-scene-enter-xr', 'Enter the scene on a headset connected to this computer');
    const browser = button('Open in browser', 'codexr-scene-open-browser', 'Open the scene in your browser');
    const headsetToggle = button('On a headset', 'codexr-scene-on-headset', 'The address and QR code a standalone headset opens');
    headsetToggle.setAttribute('aria-expanded', 'false');
    headsetToggle.setAttribute('aria-controls', 'codexr-scene-headset');
    const share = button('Share', 'codexr-scene-share', 'Share the scene beyond this computer through a Cloudflare quick tunnel');
    const stop = button('Stop sharing', 'codexr-scene-stop-sharing', 'Stop sharing and revoke remote sessions');
    const reveal = button('Reveal active file', 'codexr-scene-reveal', 'Mark the file open in the editor in the scene');
    const close = button('Close scene', 'codexr-scene-close', 'Close the scene (its server keeps running)');
    const note = el('p', { className: 'muted small codexr-field-help', attrs: { role: 'status', 'data-testid': 'codexr-scene-note' } });
    const headset = el('div', { className: 'codexr-headset', attrs: { id: 'codexr-scene-headset', 'data-testid': 'codexr-scene-headset' } });

    const body = el('div', { className: 'env-body codexr-scene', attrs: { 'data-testid': 'codexr-scene' } }, [
        el('div', { className: 'codexr-scene-head' }, [kind, title, files]),
        el('div', { className: 'codexr-address' }, [el('span', { className: 'codexr-address-label muted', text: 'Local' }), local]),
        publicLine,
        modeField,
        el('div', { className: 'env-actions' }, [enter, browser, headsetToggle]),
        el('div', { className: 'env-actions' }, [share, stop, reveal, close]),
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
        note.textContent = message;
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
        share.textContent = shareView.status === 'starting' ? controls.shareLabel : 'Share';
        share.disabled = controls.shareDisabled || !allowed;
        share.title = allowed ? 'Share the scene beyond this computer through a Cloudflare quick tunnel' : 'Cross-network connections are off (Settings).';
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
        api.analysis.headsetLink().then((link) => {
            if (asked !== headsetRequest) {
                return;
            }
            headset.replaceChildren(...(link
                ? [
                    qrSvg(link, 'codexr-scene-headset-qr'),
                    el('p', { className: 'muted small', text: 'On the headset, scan this code or type the link, then enter the pairing code this window shows.' }),
                    el('p', { className: 'codexr-address-value', text: link, attrs: { title: link } }),
                ]
                : [el('p', { className: 'muted small', text: 'A standalone headset needs an address it can reach: share the scene, and the code to scan appears here.' })]));
        }, (reason: unknown) => hooks.onError(`Could not read the headset address: ${ipcErrorMessage(reason)}`));
    }

    function draw(): void {
        empty.hidden = scene !== null;
        body.hidden = scene === null;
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
        // A LivePanel is a 2D page: nothing to enter.
        enter.hidden = scene.kind.startsWith('livepanel');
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
        api.analysis.enterXr().then((result) => say(result.ok ? '' : result.message), (reason: unknown) => say(ipcErrorMessage(reason)))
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
                say('');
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
