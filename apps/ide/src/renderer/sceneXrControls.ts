import type { CodeXRApi, SceneInfo } from '../shared/api.ts';
import { closeIcon, el, icon } from './dom.ts';
import { HEADSET_ICON, INFO_ICON, OPEN_EXTERNAL_ICON, XR_ICON } from './codexr/codexrIcons.ts';
import { enterXrNote, enterXrState } from './sceneHeaderModel.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * #19: the scene header's XR row. *Enter XR* starts an immersive session on
 * a headset tethered to this computer (or says why it cannot), *Open in
 * browser* hands the local address to the system browser, and *On a
 * headset* shows the address a standalone headset opens, with its QR code.
 *
 * A standalone headset needs an HTTPS address it can reach, so it goes
 * through the scene's Cloudflare share (#155): the headset joins the same
 * collaboration room as the IDE, which keeps the two in sync, and is let in
 * with the pairing code the IDE shows.
 */
export interface SceneXrControls {
    /** The Enter XR / Open in browser / On a headset buttons, for the header's address row. */
    readonly row: HTMLElement;
    /** Why entering XR did not work, under the row. */
    readonly note: HTMLElement;
    readonly headset: HTMLElement;
    show(scene: SceneInfo): void;
    /** The scene's sharing state changed: an open headset panel re-reads its address. */
    shareChanged(): void;
}

export function createSceneXrControls(api: CodeXRApi['analysis'], callbacks: { onError(message: string): void; relayout(): void }): SceneXrControls {
    // #851 (R8): ghost buttons with an icon, as in the editor's tab bar; in a narrow column the
    // labels fold away (styles.css container query) and the tooltip and accessible name carry them.
    const tool = (path: string, text: string, testId: string, titleText: string): HTMLButtonElement =>
        el('button', { className: 'scene-tool scene-xr-button', attrs: { type: 'button', title: titleText, 'aria-label': text, 'data-testid': testId } }, [
            icon(path), el('span', { className: 'scene-tool-label', text }),
        ]);
    const enter = tool(XR_ICON, 'Enter XR', 'scene-enter-xr', 'Enter the scene on a headset connected to this computer');
    const browser = tool(OPEN_EXTERNAL_ICON, 'Open in browser', 'scene-open-browser', 'Open the scene in your browser (its local address)');
    const onHeadset = tool(HEADSET_ICON, 'On a headset', 'scene-on-headset', 'The address and QR code a standalone headset opens');
    onHeadset.setAttribute('aria-expanded', 'false');
    onHeadset.setAttribute('aria-controls', 'scene-headset');
    // #851: why XR cannot start here is a notice under the toolbar, folded behind this info button
    // until it matters (an Enter XR that failed opens it); the sentence is also the button's tooltip.
    const info = el('button', { className: 'scene-tool scene-xr-info', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'scene-xr-note', 'data-testid': 'scene-xr-info' } }, [icon(INFO_ICON)]);
    const noteText = el('span', { className: 'scene-xr-note-text' });
    const dismiss = el('button', { className: 'icon-button scene-xr-note-close', attrs: { type: 'button', title: 'Hide', 'aria-label': 'Hide this note' } }, [closeIcon()]);
    const note = el('div', { className: 'scene-xr-note', attrs: { id: 'scene-xr-note', role: 'status', 'data-testid': 'scene-xr-note' } }, [icon(INFO_ICON), noteText, dismiss]);
    // CI1: the XR buttons sit on the address row of the header; their note goes under it.
    const row = el('span', { className: 'scene-xr-group', attrs: { role: 'group', 'aria-label': 'XR' } }, [enter, browser, onHeadset, info]);
    const headset = el('div', { className: 'scene-headset', attrs: { id: 'scene-headset', 'data-testid': 'scene-headset' } });

    let scene: SceneInfo | null = null;
    let headsetOpen = false;
    let generation = 0;

    let noteOpen = false;
    function drawNote(): void {
        const message = noteText.textContent ?? '';
        info.hidden = message === '';
        info.title = message;
        info.setAttribute('aria-label', message === '' ? 'About entering XR' : `About entering XR: ${message}`);
        info.setAttribute('aria-expanded', String(noteOpen));
        note.hidden = message === '' || !noteOpen;
        callbacks.relayout();
    }

    /** `open`: show the notice now (an answer to a click); otherwise it waits behind the info button. */
    function say(message: string, open = false): void {
        noteText.textContent = message;
        note.title = message;
        noteOpen = message !== '' && open;
        drawNote();
    }
    info.addEventListener('click', () => {
        noteOpen = !noteOpen;
        drawNote();
    });
    dismiss.addEventListener('click', () => {
        noteOpen = false;
        drawNote();
        info.focus();
    });

    function drawHeadset(): void {
        headset.hidden = !headsetOpen;
        onHeadset.setAttribute('aria-expanded', String(headsetOpen));
        if (!headsetOpen) {
            headset.replaceChildren();
            callbacks.relayout();
            return;
        }
        const asked = ++generation;
        // #518: the QR encoder loads with the first headset panel, not with the page.
        Promise.all([api.headsetLink(), import('./sceneQr.ts')]).then(([link, { qrSvg }]) => {
            if (asked !== generation) {
                return;
            }
            headset.replaceChildren(...(link
                ? [
                    qrSvg(link),
                    el('div', { className: 'scene-headset-text' }, [
                        el('p', { text: 'On the headset, open the browser and scan this code, or type the link. Enter the pairing code this window shows, then press the scene\'s VR button.' }),
                        el('p', { className: 'scene-address', text: link, attrs: { 'data-testid': 'scene-headset-link', title: link } }),
                    ]),
                ]
                : [el('p', { className: 'scene-headset-text', text: 'A standalone headset needs an HTTPS address it can reach: press Share through Cloudflare above, and the code to scan appears here.' })]));
            callbacks.relayout();
        }, (reason: unknown) => callbacks.onError(`Could not read the headset address: ${errorText(reason)}`));
    }

    enter.addEventListener('click', () => {
        say('');
        enter.disabled = true;
        api.enterXr().then((result) => {
            say(enterXrNote(result), true);
        }, (reason: unknown) => say(errorText(reason), true)).finally(() => {
            enter.disabled = false;
        });
    });
    browser.addEventListener('click', () => {
        api.openSceneInBrowser().catch((reason: unknown) => callbacks.onError(`Could not open the browser: ${errorText(reason)}`));
    });
    onHeadset.addEventListener('click', () => {
        headsetOpen = !headsetOpen;
        drawHeadset();
    });

    note.hidden = true;
    info.hidden = true;
    headset.hidden = true;
    return {
        row,
        note,
        headset,
        show(next: SceneInfo): void {
            const sceneChanged = scene?.url !== next.url;
            scene = next;
            // A LivePanel is a 2D page: nothing to enter, but it opens in a browser or on a headset all the same.
            const xr = enterXrState(next);
            enter.hidden = !xr.visible;
            if (sceneChanged) {
                say(xr.note);
                drawHeadset();
            }
        },
        shareChanged(): void {
            if (headsetOpen) {
                drawHeadset();
            }
        },
    };
}
