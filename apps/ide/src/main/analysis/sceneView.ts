import { BrowserWindow, WebContentsView, session, type Session, type WebContents } from '../host/desktop.ts';
import { SCENE_LOAD_TIMEOUT_MS, type SceneBounds, type SceneLoadState } from '../../shared/api.ts';
import { log } from '../log.ts';
import { loadWithin } from './sceneRefresh.ts';
import { localSceneOrigin } from './sceneUrl.ts';
import { allowXrPermission, XR_ARM_MS, type XrArm } from './sceneXrPolicy.ts';
import { allowMicrophonePermission } from './sceneMicrophonePolicy.ts';
import { SCENE_BRIDGE_INTERNALS } from '../../shared/sceneBridge.ts';

/**
 * The analysis scene beside the code (#16): a second webview of the window,
 * laid over the slot the renderer reserves, one per window (#483: the Rust
 * core's src-tauri/src/scene.rs, driven through src/sidecar/tauriHost.ts
 * `WebContentsView`).
 *
 * It is a separate page, not an <iframe> in the app's renderer, so the app's
 * CSP keeps frames to extensions' webviews (`codexr-webview:`) and the scene,
 * which is served over the network, can never reach `window.codexr`: it has
 * its own incognito session (`codexr-scene`) that grants no permission but
 * XR after Enter XR and the microphone for voice commands (#687), and
 * its only bridge (src/sceneBridge) exposes one call, `CodeXRHostBridge.
 * openInEditor`, which the sidecar checks against the open folder. The core
 * lets it navigate only within the local server it was opened on, and its
 * libraries come from that server (localSceneLibraries in the shared core),
 * so it needs no CDN. #487: the permission handler below answers the
 * webview's requests through the core (src-tauri/src/permissions.rs); a
 * screen capture goes to the engine's own picker.
 */

const SCENE_PARTITION = 'codexr-scene';
let sceneSession: Session | null = null;

function lockedSession(): Session {
    if (!sceneSession) {
        sceneSession = session.fromPartition(SCENE_PARTITION);
        // No camera, geolocation... XR only for a few seconds after the
        // person pressed Enter XR, and only for that scene (#19, sceneXrPolicy.ts);
        // the microphone only for the scene's own page (#687, sceneMicrophonePolicy.ts).
        sceneSession.setPermissionRequestHandler((contents, permission, callback, details) => {
            const win = windowOfScene(contents);
            const arm = win ? xrArms.get(win.id) ?? null : null;
            if (allowXrPermission(arm, permission, details.requestingUrl, Date.now())) {
                log.info(`Scene view: granted ${permission} to enter XR`);
                callback(true);
                return;
            }
            // #687: the microphone for a voice command, from the scene's own server only.
            if (allowMicrophonePermission(permission, details, contents.getURL())) {
                log.info('Scene view: granted the microphone for a voice command');
                callback(true);
                return;
            }
            log.warn(`Scene view: denied permission request: ${permission}`);
            callback(false);
        });
        // COLLAB-IDE-1: the virtual screen's Share button. A system webview takes no
        // stream picked here, so the handler's presence lets the engine run its own
        // picker, for a request from the scene's own origin only (the core checks it).
        sceneSession.setDisplayMediaRequestHandler(() => {});
    }
    return sceneSession;
}

const views = new Map<number, WebContentsView>();

/** #19: per window, the scene the person just asked to enter in XR. */
const xrArms = new Map<number, XrArm>();

/**
 * Shows `url` in `win`'s scene view, replacing what it showed. Refuses anything but a local Code-XR server.
 * O10 (#512): resolves with how the load ended, `timeout` after `timeoutMs`
 * (a Tauri webview reports no failed load, so one could otherwise hang the caller).
 * The placeholder's Reload calls it again: a fresh view, never one whose creation may still hang.
 */
export async function showScene(win: BrowserWindow, url: string, timeoutMs = SCENE_LOAD_TIMEOUT_MS): Promise<SceneLoadState> {
    const origin = localSceneOrigin(url);
    if (!origin) {
        throw new Error(`Refused to show ${url}: not a local Code-XR server.`);
    }
    closeScene(win);
    const view = new WebContentsView({ webPreferences: { session: lockedSession() } });
    view.setVisible(false);
    win.contentView.addChildView(view);
    views.set(win.id, view);
    win.once('closed', () => views.delete(win.id));
    return loadWithin(view.webContents.loadURL(url), timeoutMs);
}


/** Places the scene over the renderer's slot, or hides it (null). */
export function setSceneBounds(win: BrowserWindow, bounds: SceneBounds | null): void {
    const view = views.get(win.id);
    if (!view) {
        return;
    }
    if (bounds) {
        view.setBounds(bounds);
        view.setVisible(true);
    } else {
        view.setVisible(false);
    }
}

export function closeScene(win: BrowserWindow): void {
    const view = views.get(win.id);
    if (!view) {
        return;
    }
    views.delete(win.id);
    if (!win.isDestroyed()) {
        win.contentView.removeChildView(view);
    }
    view.webContents.close();
}

/**
 * #19: whether the window's scene can start an immersive session here (a
 * headset and its runtime that the webview sees). False without a scene.
 */
export async function sceneSupportsImmersiveXr(win: BrowserWindow): Promise<boolean> {
    const view = views.get(win.id);
    if (!view) {
        return false;
    }
    const supported: unknown = await view.webContents.executeJavaScript(
        'navigator.xr ? navigator.xr.isSessionSupported("immersive-vr").catch(() => false) : false',
    );
    return supported === true;
}

/**
 * #19: asks the window's scene to offer XR. A webview cannot be handed the
 * person's gesture, which WebXR needs (#483), so the scene shows its own
 * Enter XR button (src/sceneBridge) for the person to press inside it; the
 * XR permission is armed for this scene only, briefly.
 */
export async function enterSceneXr(win: BrowserWindow): Promise<void> {
    const view = views.get(win.id);
    const origin = view ? localSceneOrigin(view.webContents.getURL()) : null;
    if (!view || !origin) {
        throw new Error('This window shows no scene.');
    }
    xrArms.set(win.id, { origin, until: Date.now() + XR_ARM_MS });
    setTimeout(() => xrArms.delete(win.id), XR_ARM_MS).unref();
    const offer: unknown = await view.webContents.executeJavaScript(`window.${SCENE_BRIDGE_INTERNALS}.offerEnterXr()`);
    if (offer === 'no-scene') {
        throw new Error('This scene has no XR mode (a LivePanel is a 2D page).');
    }
    if (offer !== 'offered') {
        throw new Error('No XR headset is available to the scene any more.');
    }
}

/** The URL the window's scene shows, for the smoke run and tests. */
export function sceneUrlOf(win: BrowserWindow): string | null {
    return views.get(win.id)?.webContents.getURL() ?? null;
}

/** The window whose scene view `contents` is, or null: anything else that sends is not a scene. */
export function windowOfScene(contents: WebContents): BrowserWindow | null {
    for (const [windowId, view] of views) {
        if (view.webContents === contents) {
            return BrowserWindow.fromId(windowId);
        }
    }
    return null;
}
