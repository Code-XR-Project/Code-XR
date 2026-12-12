//! The analysis scene beside the code (#483, R5 of epic #477): the core's side
//! of the scene view (src/main/analysis/sceneView.ts).
//!
//! The scene is a second webview of the window (`Window::add_child`, Tauri's
//! `unstable` multiwebview), laid over the slot the renderer reserves and
//! moved, resized, hidden and shown as the sidecar asks. It
//! is a separate page, never an iframe of the app: it is served by the local
//! Code-XR analysis server (`http://127.0.0.1:<port>/`), so it never reaches
//! `window.codexr`, and it runs in its own ephemeral (incognito) data store.
//!
//! Its only bridge to the IDE is the initialization script built from
//! src/sceneBridge (out/sceneBridge/index.js), which calls one command,
//! `codexr_scene`, allowed by capabilities/scene.json to webviews labelled
//! `scene-*` on loopback pages only. The core checks the label and the
//! page's origin again and forwards the message to the sidecar, where the
//! IDE's checks decide (ipc.ts: the path must be inside the
//! open folder).
//!
//! Navigation stays on the scene's own server and new windows are refused.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

use crate::host::Shell;
use crate::sidecar::Sidecar;

/// Every scene webview's label starts so (capabilities/scene.json grants `scene-*`).
pub const SCENE_LABEL_PREFIX: &str = "scene-";
/// The largest side the renderer may ask for, as sceneUrl.ts `sanitizeBounds` caps it.
const MAX_SIDE: f64 = 16384.0;

/// The scenes the sidecar opened: webview label to the origin it may show.
#[derive(Default)]
pub struct Scenes {
    origins: Mutex<HashMap<String, String>>,
}

impl Scenes {
    fn insert(&self, label: &str, origin: String) {
        self.origins.lock().unwrap().insert(label.to_string(), origin);
    }

    fn remove(&self, label: &str) {
        self.origins.lock().unwrap().remove(label);
    }

    /// The origin the scene webview `label` was opened on, if it is a scene.
    pub fn origin_of(&self, label: &str) -> Option<String> {
        self.origins.lock().unwrap().get(label).cloned()
    }
}

/// The origin of a page served by Code-XR's own local server, or None for
/// anything else: http(s) on a loopback host with an explicit port and no
/// credentials. The same rule as `localSceneOrigin` in sceneUrl.ts.
pub fn local_scene_origin(url: &Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    if !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        return None;
    }
    let port = url.port()?;
    Some(format!("{}://{}:{}", url.scheme(), host, port))
}

/// Whether `url` is a page of the scene opened on `origin`.
pub fn is_scene_page(url: &Url, origin: &str) -> bool {
    local_scene_origin(url).as_deref() == Some(origin)
}

/// Whole, positive logical pixels for a webview's place, or None (hide it).
pub fn scene_rect(bounds: &Value) -> Option<(f64, f64, f64, f64)> {
    let number = |key: &str| bounds.get(key).and_then(Value::as_f64).filter(|n| n.is_finite());
    let (x, y, width, height) = (number("x")?, number("y")?, number("width")?, number("height")?);
    let clamp = |n: f64| n.round().clamp(0.0, MAX_SIDE);
    let (width, height) = (clamp(width), clamp(height));
    if width < 1.0 || height < 1.0 {
        return None;
    }
    Some((clamp(x), clamp(y), width, height))
}

fn label_param(params: &Value) -> Result<String, String> {
    let label = params.get("webview").and_then(Value::as_str).ok_or("missing webview")?;
    if !label.starts_with(SCENE_LABEL_PREFIX) {
        return Err(format!("{label} is not a scene view."));
    }
    Ok(label.to_string())
}

fn scene_webview(app: &AppHandle, params: &Value) -> Result<tauri::Webview, String> {
    let label = label_param(params)?;
    app.get_webview(&label).ok_or_else(|| format!("no scene view {label}"))
}

/// #487: the renderer measures the slot in CSS pixels; with the page zoomed (View > Zoom In) a
/// CSS pixel is `factor` window pixels, so the scene view follows the zoomed slot.
pub fn zoomed(rect: (f64, f64, f64, f64), factor: f64) -> (f64, f64, f64, f64) {
    let (x, y, width, height) = rect;
    ((x * factor).round(), (y * factor).round(), (width * factor).round(), (height * factor).round())
}

fn place(webview: &tauri::Webview, bounds: Option<&Value>) -> Result<(), String> {
    let factor = crate::menu::zoom_factor_of(webview.app_handle(), webview.window().label());
    match bounds.and_then(scene_rect).map(|rect| zoomed(rect, factor)) {
        Some((x, y, width, height)) => {
            webview.set_position(LogicalPosition::new(x, y)).map_err(|error| error.to_string())?;
            webview.set_size(LogicalSize::new(width, height)).map_err(|error| error.to_string())?;
            webview.show().map_err(|error| error.to_string())
        }
        None => webview.hide().map_err(|error| error.to_string()),
    }
}

/// The `scene.*` host operations (src/sidecar/tauriHost.ts `WebContentsView`).
/// They run on a host thread of their own (sidecar.rs), never on the main
/// thread: `add_child` waits for it, and on Windows a webview created from
/// the main thread's own call deadlocks (R1 spike).
pub fn handle(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, op: &str, params: &Value) -> Result<Value, String> {
    match op {
        "scene.create" => create(app, shell, sidecar, params),
        "scene.navigate" => {
            let webview = scene_webview(app, params)?;
            let url: Url = params.get("url").and_then(Value::as_str).ok_or("missing url")?.parse().map_err(|error| format!("bad url: {error}"))?;
            let origin = shell.scenes.origin_of(webview.label()).ok_or("not a scene")?;
            if !is_scene_page(&url, &origin) {
                return Err(format!("Refused to show {url}: not this scene's server."));
            }
            webview.navigate(url).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "scene.setBounds" => {
            place(&scene_webview(app, params)?, params.get("bounds"))?;
            Ok(Value::Null)
        }
        "scene.eval" => {
            let script = params.get("script").and_then(Value::as_str).ok_or("missing script")?;
            scene_webview(app, params)?.eval(script).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "scene.close" => {
            let label = label_param(params)?;
            shell.scenes.remove(&label);
            if let Some(webview) = app.get_webview(&label) {
                webview.close().map_err(|error| error.to_string())?;
            }
            sidecar.notify("window.event", json!({ "window": label, "event": "destroyed" }));
            Ok(Value::Null)
        }
        _ => Err(format!("Unknown host operation {op}.")),
    }
}

fn create(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, params: &Value) -> Result<Value, String> {
    let label = label_param(params)?;
    let window_label = params.get("window").and_then(Value::as_str).ok_or("missing window")?;
    let window = app.get_window(window_label).ok_or_else(|| format!("no window {window_label}"))?;
    let url: Url = params.get("url").and_then(Value::as_str).ok_or("missing url")?.parse().map_err(|error| format!("bad url: {error}"))?;
    let origin = local_scene_origin(&url).ok_or_else(|| format!("Refused to show {url}: not a local Code-XR server."))?;
    if app.get_webview(&label).is_some() {
        return Err(format!("{label} already exists."));
    }
    shell.scenes.insert(&label, origin.clone());

    let navigation_origin = origin.clone();
    let loads = sidecar.clone();
    let load_label = label.clone();
    let load_origin = origin.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        // In memory: nothing the scene stores outlives it.
        .incognito(true)
        // #578: the scene opens beside the workbench, it never takes the keyboard
        // (Tauri focuses a new webview by default). A click on it still focuses it.
        .focused(false)
        // CodeXRHostBridge, before the page's own scripts (src/sceneBridge).
        .initialization_script(shell.scene_bridge())
        .on_navigation(move |url| {
            let allowed = is_scene_page(url, &navigation_origin) || url.scheme() == "about";
            if !allowed {
                eprintln!("[codexr-ide] Scene view: blocked navigation to {url}");
            }
            allowed
        })
        .on_new_window(|url, _features| {
            eprintln!("[codexr-ide] Scene view: blocked a new window for {url}");
            NewWindowResponse::Deny
        })
        // #487: XR after Enter XR, screen capture on its own server, nothing else (permissions.rs).
        .on_permission_request(crate::permissions::decide)
        .on_page_load(move |_webview, payload| {
            if payload.event() == PageLoadEvent::Finished && is_scene_page(payload.url(), &load_origin) {
                loads.notify("window.event", json!({ "window": load_label, "event": "loaded", "url": payload.url().as_str() }));
            }
        });
    let rect = params.get("bounds").and_then(scene_rect);
    let factor = crate::menu::zoom_factor_of(app, window_label);
    let (x, y, width, height) = rect.map(|rect| zoomed(rect, factor)).unwrap_or((0.0, 0.0, 1.0, 1.0));
    let webview = window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width, height)).map_err(|error| {
        shell.scenes.remove(&label);
        error.to_string()
    })?;
    #[cfg(target_os = "linux")]
    crate::permissions::allow_screen_capture(&webview);
    #[cfg(windows)]
    crate::permissions::guard_screen_capture(&webview);
    let visible = params.get("visible").and_then(Value::as_bool).unwrap_or(true);
    if rect.is_none() || !visible {
        let _ = webview.hide();
    }
    eprintln!("[codexr-ide] Scene view {label} opened on {origin}");
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    #[test]
    fn only_a_local_server_with_a_port_is_a_scene() {
        assert_eq!(local_scene_origin(&url("http://127.0.0.1:3000/index.html?x=1")).as_deref(), Some("http://127.0.0.1:3000"));
        assert_eq!(local_scene_origin(&url("https://localhost:3443/")).as_deref(), Some("https://localhost:3443"));
        assert_eq!(local_scene_origin(&url("http://[::1]:8080/")).as_deref(), Some("http://[::1]:8080"));
        assert_eq!(local_scene_origin(&url("http://127.0.0.1/")), None);
        assert_eq!(local_scene_origin(&url("http://example.org:3000/")), None);
        assert_eq!(local_scene_origin(&url("http://localhost.evil.test:3000/")), None);
        assert_eq!(local_scene_origin(&url("http://user:pw@127.0.0.1:3000/")), None);
        assert_eq!(local_scene_origin(&url("file:///etc/passwd")), None);
        assert_eq!(local_scene_origin(&url("codexr://app/index.html")), None);
    }

    #[test]
    fn a_scene_stays_on_its_own_server() {
        let origin = "http://127.0.0.1:3000";
        assert!(is_scene_page(&url("http://127.0.0.1:3000/other.html"), origin));
        assert!(!is_scene_page(&url("http://127.0.0.1:3001/"), origin));
        assert!(!is_scene_page(&url("https://127.0.0.1:3000/"), origin));
        assert!(!is_scene_page(&url("http://localhost:3000/"), origin));
    }

    #[test]
    fn a_zoomed_page_moves_the_scene_with_its_slot() {
        assert_eq!(zoomed((10.0, 20.0, 300.0, 200.0), 1.0), (10.0, 20.0, 300.0, 200.0));
        assert_eq!(zoomed((10.0, 20.0, 300.0, 200.0), 1.2), (12.0, 24.0, 360.0, 240.0));
    }

    #[test]
    fn bounds_are_whole_positive_pixels_or_hidden() {
        assert_eq!(scene_rect(&json!({ "x": 10.4, "y": 20.6, "width": 300.2, "height": 200.5 })), Some((10.0, 21.0, 300.0, 201.0)));
        assert_eq!(scene_rect(&json!({ "x": -5, "y": 0, "width": 99999, "height": 10 })), Some((0.0, 0.0, MAX_SIDE, 10.0)));
        assert_eq!(scene_rect(&json!({ "x": 0, "y": 0, "width": 0, "height": 10 })), None);
        assert_eq!(scene_rect(&json!({ "x": 0, "y": 0, "width": "wide", "height": 10 })), None);
        assert_eq!(scene_rect(&Value::Null), None);
    }
}
