/**
 * The scene view's bridge (#483): what an analysis page may ask of the IDE
 * (open a file in the editor), plus what the IDE needs to reach into the scene now that a webview's `eval` returns nothing and
 * cannot count as the person's gesture.
 *
 * The Rust core injects this script, built as one IIFE into out/sceneBridge/,
 * as an initialization script of the scene webview only: it runs before the
 * page's own scripts. It talks to the IDE through one command, `codexr_scene
 * { message }`, which capabilities/scene.json allows to scene views on
 * loopback pages only, and which the core and the sidecar check again.
 *
 * - `CodeXRHostBridge.openInEditor(target)`: a file of the
 *   analysed project in the editor (checked here, in the core, and in main/analysis/sceneMessages.ts).
 * - `CodeXRHostBridge.addSceneNote(note)` (#591): a note on a building or
 *   district for the active agent chat (checked in the sidecar).
 * - `CodeXRHostBridge.saveFile({ name, data })` (#1128): a file the scene made
 *   (an Agent Flow video or replay, base64) in a save dialog: a system
 *   webview has no download manager of its own.
 * - `__codexrSceneReply(id, ok, value)`: the answer of a script the IDE ran
 *   (`sceneEvalScript` in shared/sceneBridge.ts).
 * - `__codexrScene.offerEnterXr()`: Enter XR in the header. An immersive
 *   session needs a gesture inside the scene's own page, which the IDE cannot
 *   simulate here, so the scene shows its own Enter XR button for the person
 *   to press, where the webview exposes WebXR and a headset is there.
 */
import { SCENE_BRIDGE_INTERNALS, SCENE_EVAL_REPLY, toSceneEditorTarget, toSceneSaveFile, type SceneBridgeMessage } from '../shared/sceneBridge.ts';
import { jsonSafe } from '../shared/webviewEval.ts';

interface TauriInternals {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

interface XrSystem {
    isSessionSupported(mode: string): Promise<boolean>;
}

interface AScene extends HTMLElement {
    enterVR?(): unknown;
}

/** What `offerEnterXr` did: the button is shown, the webview or headset cannot, or the page is no 3D scene. */
type XrOffer = 'offered' | 'unsupported' | 'no-scene';

const OVERLAY_ID = 'codexr-ide-enter-xr';

function overlayButton(scene: AScene): HTMLElement {
    const box = document.createElement('div');
    box.id = OVERLAY_ID;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Enter XR');
    box.style.cssText = [
        'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)', 'z-index:2147483647',
        'display:flex', 'gap:8px', 'align-items:center', 'padding:10px 12px', 'border-radius:8px',
        'background:rgba(20,24,31,0.92)', 'color:#fff', 'font:14px system-ui,sans-serif', 'box-shadow:0 4px 16px rgba(0,0,0,0.4)',
    ].join(';');
    const text = document.createElement('span');
    text.textContent = 'Put on the headset, then press';
    const enter = document.createElement('button');
    enter.type = 'button';
    enter.textContent = 'Enter XR';
    enter.style.cssText = 'font:600 14px system-ui,sans-serif;padding:8px 14px;border:0;border-radius:6px;background:#2f6feb;color:#fff;cursor:pointer';
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = 'Cancel';
    dismiss.style.cssText = 'font:14px system-ui,sans-serif;padding:8px 10px;border:1px solid #556;border-radius:6px;background:transparent;color:#fff;cursor:pointer';
    // A real click inside the scene: the user activation WebXR's requestSession needs.
    enter.addEventListener('click', () => {
        box.remove();
        Promise.resolve(scene.enterVR?.()).catch((error: unknown) => {
            console.error('[codexr] Entering XR failed.', error);
        });
    });
    dismiss.addEventListener('click', () => box.remove());
    box.append(text, enter, dismiss);
    return box;
}

async function offerEnterXr(): Promise<XrOffer> {
    const scene = document.querySelector<AScene>('a-scene');
    if (!scene || typeof scene.enterVR !== 'function') {
        return 'no-scene';
    }
    const xr = (navigator as Navigator & { xr?: XrSystem }).xr;
    if (!xr || !await xr.isSessionSupported('immersive-vr').catch(() => false)) {
        return 'unsupported';
    }
    document.getElementById(OVERLAY_ID)?.remove();
    document.body.append(overlayButton(scene));
    return 'offered';
}

function define(name: string, value: unknown): void {
    Object.defineProperty(window, name, { value, writable: false, configurable: false, enumerable: false });
}

function install(): void {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
    if (!internals) {
        console.error('[codexr] Tauri internals are missing: CodeXRHostBridge is not available.');
        return;
    }
    // Taken once, before any page script runs.
    const tauriInvoke = internals.invoke.bind(internals);
    const send = (message: SceneBridgeMessage): void => {
        tauriInvoke('codexr_scene', { message }).catch((error: unknown) => console.error('[codexr] The IDE refused a scene message.', error));
    };

    define('CodeXRHostBridge', Object.freeze({
        openInEditor(target: unknown): void {
            const checked = toSceneEditorTarget(target);
            if (checked) {
                send({ type: 'open-in-editor', target: checked });
            }
        },
        addSceneNote(note: unknown): void {
            const safe = jsonSafe(note);
            if (typeof safe === 'object' && safe !== null && !Array.isArray(safe)) {
                send({ type: 'scene-note', note: safe as Record<string, unknown> });
            }
        },
        // #1128: an Agent Flow video or replay the person asked to save.
        saveFile(file: unknown): void {
            const checked = toSceneSaveFile(file);
            if (checked) {
                send({ type: 'save-file', file: checked });
            }
        },
        // #1021: the person dropped a function floor on another building and pressed "Send to agent".
        proposeRefactor(proposal: unknown): void {
            const safe = jsonSafe(proposal);
            if (typeof safe === 'object' && safe !== null && !Array.isArray(safe)) {
                send({ type: 'scene-refactor', proposal: safe as Record<string, unknown> });
            }
        },
    }));
    define(SCENE_EVAL_REPLY, (id: unknown, ok: unknown, value: unknown): void => {
        if (typeof id === 'string' && typeof ok === 'boolean') {
            send({ type: 'eval-result', id, ok, value: jsonSafe(value) });
        }
    });
    define(SCENE_BRIDGE_INTERNALS, Object.freeze({ offerEnterXr }));
}

// Injected into every page of the scene view, in the top frame only.
if (window.top === window) {
    install();
}
