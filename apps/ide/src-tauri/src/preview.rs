//! The local preview (#949, M9 of epic #941): the core's side of
//! src/main/preview/previewService.ts.
//!
//! A preview is a webview of the window (`Window::add_child`, like the scene
//! view in scene.rs) laid over the slot of its editor tab. It shows a page of
//! a development server on this computer only: http(s) on `localhost`,
//! `127.0.0.1` or `[::1]`, any port. Anything else is refused when it is opened
//! and when the page navigates; a new window is refused too. It runs in its
//! own ephemeral (incognito) data store and is granted no permission.
//!
//! The page gets no IDE bridge. Its one initialization script is the element
//! picker (src/previewPicker, out/previewPicker/index.js), which sends one
//! command, `codexr_preview`, allowed by capabilities/preview.json to webviews
//! labelled `preview-*` on loopback pages only. The core checks the label and
//! the page's address again and hands the message to the sidecar, which takes
//! a picked element only while the person has the picker armed for that tab.
//!
//! Navigation, reload, back and forward are scripts the IDE runs in the page
//! (`preview.eval`), never something the page can ask for.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

use crate::host::Shell;
use crate::scene::{scene_rect, zoomed};
use crate::sidecar::Sidecar;

/// Every preview webview's label starts so (capabilities/preview.json grants `preview-*`).
pub const PREVIEW_LABEL_PREFIX: &str = "preview-";

/// The previews the sidecar opened.
#[derive(Default)]
pub struct Previews {
    labels: Mutex<HashSet<String>>,
}

impl Previews {
    fn insert(&self, label: &str) {
        self.labels.lock().unwrap().insert(label.to_string());
    }

    fn remove(&self, label: &str) {
        self.labels.lock().unwrap().remove(label);
    }

    /// Whether `label` is a preview the sidecar opened.
    pub fn contains(&self, label: &str) -> bool {
        self.labels.lock().unwrap().contains(label)
    }
}

/// Whether `url` is a page a preview may show: http(s) on a loopback host
/// (`localhost`, `127.0.0.1`, `[::1]`), any port, no credentials. The same rule
/// as `isLocalPreviewUrl` in the shared core (agent-prompts/pageElements.ts).
pub fn is_local_page(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

fn label_param(params: &Value) -> Result<String, String> {
    let label = params.get("webview").and_then(Value::as_str).ok_or("missing webview")?;
    if !label.starts_with(PREVIEW_LABEL_PREFIX) {
        return Err(format!("{label} is not a preview."));
    }
    Ok(label.to_string())
}

fn url_param(params: &Value) -> Result<Url, String> {
    let url: Url = params.get("url").and_then(Value::as_str).ok_or("missing url")?.parse().map_err(|error| format!("bad url: {error}"))?;
    if !is_local_page(&url) {
        return Err(format!("Refused to show {url}: only pages on this computer (localhost, 127.0.0.1, [::1])."));
    }
    Ok(url)
}

fn preview_webview(app: &AppHandle, shell: &Shell, params: &Value) -> Result<tauri::Webview, String> {
    let label = label_param(params)?;
    if !shell.previews.contains(&label) {
        return Err(format!("no preview {label}"));
    }
    app.get_webview(&label).ok_or_else(|| format!("no preview {label}"))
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

/// No permission for a preview: camera, microphone, geolocation, notifications... all denied.
fn deny_all<R: tauri::Runtime>(_webview: tauri::Webview<R>, kind: PermissionKind) -> PermissionResponse {
    if kind == PermissionKind::Autoplay {
        return PermissionResponse::Default;
    }
    PermissionResponse::Deny
}

/// The `preview.*` host operations (src/main/preview/previewService.ts). Like the
/// scene's, they run on a host thread, never the main thread (scene.rs `handle`).
pub fn handle(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, op: &str, params: &Value) -> Result<Value, String> {
    match op {
        "preview.create" => create(app, shell, sidecar, params),
        "preview.navigate" => {
            let webview = preview_webview(app, shell, params)?;
            webview.navigate(url_param(params)?).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "preview.setBounds" => {
            place(&preview_webview(app, shell, params)?, params.get("bounds"))?;
            Ok(Value::Null)
        }
        "preview.eval" => {
            let script = params.get("script").and_then(Value::as_str).ok_or("missing script")?;
            preview_webview(app, shell, params)?.eval(script).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "preview.capture" => capture(&preview_webview(app, shell, params)?, params),
        "preview.close" => {
            let label = label_param(params)?;
            shell.previews.remove(&label);
            if let Some(webview) = app.get_webview(&label) {
                webview.close().map_err(|error| error.to_string())?;
            }
            Ok(Value::Null)
        }
        _ => Err(format!("Unknown host operation {op}.")),
    }
}

fn create(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, params: &Value) -> Result<Value, String> {
    let label = label_param(params)?;
    let window_label = params.get("window").and_then(Value::as_str).ok_or("missing window")?;
    let window = app.get_window(window_label).ok_or_else(|| format!("no window {window_label}"))?;
    let url = url_param(params)?;
    if app.get_webview(&label).is_some() {
        return Err(format!("{label} already exists."));
    }
    shell.previews.insert(&label);

    let blocked = sidecar.clone();
    let blocked_label = label.clone();
    let loads = sidecar.clone();
    let load_label = label.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        // In memory: nothing the page stores outlives the tab.
        .incognito(true)
        // Opened beside the workbench: a click on it focuses it, opening does not.
        .focused(false)
        // The element picker, before the page's own scripts (src/previewPicker).
        .initialization_script(shell.preview_picker())
        .on_navigation(move |url| {
            let allowed = is_local_page(url) || url.scheme() == "about";
            if !allowed {
                eprintln!("[codexr-ide] Preview: blocked navigation to {url}");
                blocked.notify("preview.message", json!({ "webview": blocked_label, "url": url.as_str(), "message": { "type": "blocked" } }));
            }
            allowed
        })
        .on_new_window(|url, _features| {
            eprintln!("[codexr-ide] Preview: blocked a new window for {url}");
            NewWindowResponse::Deny
        })
        .on_permission_request(deny_all)
        .on_page_load(move |_webview, payload| {
            let event = if payload.event() == PageLoadEvent::Finished { "loaded" } else { "loading" };
            loads.notify("preview.message", json!({ "webview": load_label, "url": payload.url().as_str(), "message": { "type": event } }));
        });
    let rect = params.get("bounds").and_then(scene_rect);
    let factor = crate::menu::zoom_factor_of(app, window_label);
    let (x, y, width, height) = rect.map(|rect| zoomed(rect, factor)).unwrap_or((0.0, 0.0, 1.0, 1.0));
    let webview = window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width, height)).map_err(|error| {
        shell.previews.remove(&label);
        error.to_string()
    })?;
    if rect.is_none() {
        let _ = webview.hide();
    }
    eprintln!("[codexr-ide] Preview {label} opened");
    Ok(Value::Null)
}

/// The crop of a picked element, in the page's CSS pixels, and the page's viewport.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, PartialEq)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport_width: f64,
}

/// The visible part of the element's box (CSS pixels), or None when nothing of it shows.
/// Only the Linux screenshot uses it outside the tests.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn crop_of(params: &Value) -> Option<Crop> {
    let number = |value: &Value, key: &str| value.get(key).and_then(Value::as_f64).filter(|n| n.is_finite());
    let rect = params.get("rect")?;
    let viewport = params.get("viewport")?;
    let (viewport_width, viewport_height) = (number(viewport, "width")?, number(viewport, "height")?);
    if viewport_width < 1.0 || viewport_height < 1.0 {
        return None;
    }
    let left = number(rect, "x")?.max(0.0);
    let top = number(rect, "y")?.max(0.0);
    let right = (number(rect, "x")? + number(rect, "width")?).min(viewport_width);
    let bottom = (number(rect, "y")? + number(rect, "height")?).min(viewport_height);
    if right - left < 1.0 || bottom - top < 1.0 {
        return None;
    }
    Some(Crop { x: left.floor(), y: top.floor(), width: (right - left).ceil(), height: (bottom - top).ceil(), viewport_width })
}

/// A picked element's screenshot, cropped from what the preview shows, as base64 PNG.
/// WebKitGTK only: Tauri exposes no snapshot of WebView2 or WKWebView, so there the
/// element is sent without one (the sidecar treats an error as "no screenshot").
#[cfg(target_os = "linux")]
fn capture(webview: &tauri::Webview, params: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let crop = crop_of(params).ok_or("Nothing of the element is visible.")?;
    let (send, receive) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |platform| {
            use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
            let view = platform.inner();
            view.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&webkit2gtk::gio::Cancellable>, move |result| {
                let _ = send.send(result.map_err(|error| error.to_string()).and_then(|surface| crop_png(&surface, &crop)));
            });
        })
        .map_err(|error| error.to_string())?;
    let png = receive.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "The snapshot did not come.".to_string())??;
    Ok(json!({ "mimeType": "image/png", "data": base64::engine::general_purpose::STANDARD.encode(png) }))
}

#[cfg(not(target_os = "linux"))]
fn capture(_webview: &tauri::Webview, _params: &Value) -> Result<Value, String> {
    Err("This system webview offers no snapshot to the IDE.".into())
}

/// The longest side of a screenshot sent to the agent, in pixels.
#[cfg(target_os = "linux")]
const MAX_SHOT_SIDE: f64 = 1600.0;

#[cfg(target_os = "linux")]
fn crop_png(surface: &cairo::Surface, crop: &Crop) -> Result<Vec<u8>, String> {
    let image = cairo::ImageSurface::try_from(surface.clone()).map_err(|_| "The snapshot is not an image.".to_string())?;
    // The snapshot is in device pixels; the box is in the page's CSS pixels.
    let scale = if image.width() > 0 { f64::from(image.width()) / crop.viewport_width } else { 1.0 };
    let (width, height) = (crop.width * scale, crop.height * scale);
    let shrink = (MAX_SHOT_SIDE / width.max(height)).min(1.0);
    let target = cairo::ImageSurface::create(cairo::Format::ARgb32, (width * shrink).round().max(1.0) as i32, (height * shrink).round().max(1.0) as i32)
        .map_err(|error| error.to_string())?;
    let context = cairo::Context::new(&target).map_err(|error| error.to_string())?;
    context.scale(shrink, shrink);
    context.set_source_surface(&image, -crop.x * scale, -crop.y * scale).map_err(|error| error.to_string())?;
    context.paint().map_err(|error| error.to_string())?;
    drop(context);
    let mut png = Vec::new();
    target.write_to_png(&mut png).map_err(|error| error.to_string())?;
    Ok(png)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    #[test]
    fn only_pages_on_this_computer_are_previewed() {
        assert!(is_local_page(&url("http://localhost:5173/")));
        assert!(is_local_page(&url("http://127.0.0.1/")));
        assert!(is_local_page(&url("https://[::1]:8443/app?x=1")));
        assert!(!is_local_page(&url("http://example.org:5173/")));
        assert!(!is_local_page(&url("http://localhost.evil.test/")));
        assert!(!is_local_page(&url("http://user:pw@localhost:3000/")));
        assert!(!is_local_page(&url("http://10.0.0.2:3000/")));
        assert!(!is_local_page(&url("file:///etc/passwd")));
        assert!(!is_local_page(&url("codexr://app/index.html")));
    }

    #[test]
    fn only_preview_labels_are_previews() {
        assert!(label_param(&json!({ "webview": "preview-1" })).is_ok());
        assert!(label_param(&json!({ "webview": "scene-1" })).is_err());
        assert!(label_param(&json!({ "webview": "main" })).is_err());
        assert!(url_param(&json!({ "url": "http://example.org/" })).is_err());
    }

    #[test]
    fn the_crop_is_the_visible_part_of_the_box() {
        let viewport = json!({ "width": 800, "height": 600 });
        assert_eq!(
            crop_of(&json!({ "rect": { "x": 10.4, "y": 20, "width": 100, "height": 30 }, "viewport": viewport })),
            Some(Crop { x: 10.0, y: 20.0, width: 100.0, height: 30.0, viewport_width: 800.0 })
        );
        assert_eq!(
            crop_of(&json!({ "rect": { "x": -50, "y": 580, "width": 100, "height": 100 }, "viewport": viewport })),
            Some(Crop { x: 0.0, y: 580.0, width: 50.0, height: 20.0, viewport_width: 800.0 })
        );
        assert_eq!(crop_of(&json!({ "rect": { "x": 900, "y": 0, "width": 10, "height": 10 }, "viewport": viewport })), None);
        assert_eq!(crop_of(&json!({ "rect": { "x": 0, "y": 0, "width": 10, "height": 10 } })), None);
    }
}
