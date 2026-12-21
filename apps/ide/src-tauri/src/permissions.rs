//! Webview permissions (#487): the sidecar's session permission handlers.
//! Every webview the core opens (the app's windows, the scene views)
//! asks here for what its page requests (`on_permission_request`: WebKitGTK's
//! `permission-request` signal, WebView2's `PermissionRequested`, WKWebView's
//! media capture delegate), and the sidecar's session handler decides
//! (`permission.request`, src/sidecar/tauriHost.ts `handlePermissionRequest`):
//! nothing for the app's pages, XR right after Enter XR for a scene, and
//! screen capture for a scene on its own server.
//!
//! The answer is needed synchronously (the engines call on the main thread),
//! so the request waits for the sidecar for at most `ANSWER_WITHIN`, and a
//! missing answer, or no sidecar, denies. Autoplay is left to the engine:
//! no handler asks about it.
//!
//! What this cannot reach, by engine:
//! - WKWebView reports only camera and microphone to its delegate; without a
//!   handler wry granted them, so this matters most there. Geolocation and
//!   notifications have no WKWebView API and stay unavailable to pages.
//! - WebView2 starts a screen capture (`getDisplayMedia`) without a
//!   permission request: `ScreenCaptureStarting` (screen_capture below) asks
//!   the same question there.
//! - WebKitGTK exposes `getUserMedia` and `getDisplayMedia` only with its media
//!   stream setting (`enable_media_stream`), which the scene views (voice
//!   commands, the virtual screen) and the app's windows (#951: dictation in the
//!   chat) turn on; every request still comes here, and a screen capture
//!   from a window is refused. The capture itself goes through the desktop
//!   portal's own picker (PipeWire).

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, Runtime, Webview};

use crate::sidecar::Sidecar;

/// The sidecar answers in milliseconds; a page's request is not left hanging longer than this.
const ANSWER_WITHIN: Duration = Duration::from_secs(5);

/// What the sidecar's answer means for the engine.
pub fn response_of(answer: Option<&Value>) -> PermissionResponse {
    if answer.and_then(Value::as_bool) == Some(true) {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

/// Asks the sidecar whether `label`, showing `url`, may have `kind` (its wry name), and waits for the answer.
pub fn ask(sidecar: &Arc<Sidecar>, label: &str, kind: &str, url: &str) -> PermissionResponse {
    if !sidecar.is_alive() {
        return PermissionResponse::Deny;
    }
    let (send, receive) = std::sync::mpsc::channel();
    let sidecar = sidecar.clone();
    let params = json!({ "webview": label, "kind": kind, "url": url });
    tauri::async_runtime::spawn(async move {
        let _ = send.send(sidecar.request("permission.request", params).await.ok());
    });
    let answer = receive.recv_timeout(ANSWER_WITHIN).ok().flatten();
    let response = response_of(answer.as_ref());
    eprintln!("[codexr-ide] Permission {kind} for {label} ({url}): {response}");
    response
}

/// The handler every webview of the core is built with.
pub fn decide<R: Runtime>(webview: Webview<R>, kind: PermissionKind) -> PermissionResponse {
    if kind == PermissionKind::Autoplay {
        return PermissionResponse::Default;
    }
    let Some(sidecar) = webview.try_state::<Arc<Sidecar>>().map(|state| state.inner().clone()) else {
        return PermissionResponse::Deny;
    };
    let url = webview.url().map(|url| url.to_string()).unwrap_or_default();
    ask(&sidecar, webview.label(), &kind.to_string(), &url)
}

/// On WebKitGTK `getUserMedia` and `getDisplayMedia` exist only with the media stream setting on:
/// the scene views (voice commands, the virtual screen, COLLAB-IDE-1) and the app's windows
/// (#951: dictation in the chat composer). What a page may then have is still decided per
/// request by `decide` (the sidecar's session handlers).
#[cfg(target_os = "linux")]
pub fn enable_media_stream(webview: &tauri::Webview) {
    let _ = webview.with_webview(|platform| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = WebViewExt::settings(&platform.inner()) {
            settings.set_enable_media_stream(true);
        }
    });
}

/// WebView2 starts a capture without a permission request: `ScreenCaptureStarting`
/// (WebView2 1.0.2420+) asks the sidecar the same question, for every webview of the core.
#[cfg(windows)]
pub fn guard_screen_capture(webview: &tauri::Webview) {
    let label = webview.label().to_string();
    let app = webview.app_handle().clone();
    let _ = webview.with_webview(move |platform| {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_27;
        use webview2_com::ScreenCaptureStartingEventHandler;
        use windows_core::Interface;
        // SAFETY: COM calls on the webview's own thread, as with_webview runs them.
        unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let Ok(core) = core.cast::<ICoreWebView2_27>() else {
                eprintln!("[codexr-ide] This WebView2 has no ScreenCaptureStarting: its own picker decides about screen capture.");
                return;
            };
            let handler = ScreenCaptureStartingEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let allowed = match (app.try_state::<Arc<Sidecar>>(), app.get_webview(&label)) {
                    (Some(sidecar), Some(webview)) => {
                        let url = webview.url().map(|url| url.to_string()).unwrap_or_default();
                        ask(sidecar.inner(), &label, "display-capture", &url) == PermissionResponse::Allow
                    }
                    _ => false,
                };
                args.SetCancel(!allowed)?;
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(error) = core.add_ScreenCaptureStarting(&handler, &mut token) {
                eprintln!("[codexr-ide] Could not watch screen capture: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_explicit_yes_allows() {
        assert_eq!(response_of(Some(&json!(true))), PermissionResponse::Allow);
        assert_eq!(response_of(Some(&json!(false))), PermissionResponse::Deny);
        assert_eq!(response_of(Some(&json!("yes"))), PermissionResponse::Deny);
        assert_eq!(response_of(None), PermissionResponse::Deny);
    }

    #[test]
    fn the_names_the_sidecar_maps_are_wrys() {
        // src/sidecar/tauriHost.ts sessionPermission() maps these names.
        for (kind, name) in [
            (PermissionKind::Microphone, "microphone"),
            (PermissionKind::Camera, "camera"),
            (PermissionKind::DisplayCapture, "display-capture"),
            (PermissionKind::Midi, "midi"),
            (PermissionKind::PointerLock, "pointer-lock"),
            (PermissionKind::FileSystemAccess, "file-system-access"),
            (PermissionKind::ClipboardRead, "clipboard-read"),
            (PermissionKind::Other, "other"),
        ] {
            assert_eq!(kind.to_string(), name);
        }
    }
}
