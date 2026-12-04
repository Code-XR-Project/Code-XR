//! R1 feasibility spike (docs/ide/tauri-migration.md): does the IDE's web stack
//! (Monaco and its workers, xterm, pdf.js, A-Frame scenes over WebGL) run in the
//! system webview that Tauri 2 uses on this OS?
//!
//! One window. Its main webview loads `codexr://app/index.html` (on Windows the
//! webview reaches the same handler as `http://codexr.localhost/`), runs the
//! probes and calls `report`, which prints one `CODEXR_SPIKE_RESULT <json>` line
//! and exits: 0 when every core probe passed, 1 when one failed, 2 on a 90 s
//! timeout. The scene probe first runs in a second webview of the same window
//! (multiwebview, Tauri's `unstable` feature), then in an iframe.

use std::io::Write;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::http::{header, Response, StatusCode};
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, WebviewUrl};

const TIMEOUT: Duration = Duration::from_secs(90);
const WIDTH: f64 = 1280.0;
const HEIGHT: f64 = 800.0;

struct Spike {
    started: Instant,
    scene: Mutex<Option<Value>>,
}

/// The URL of a page of the spike, as the webview of this OS spells the `codexr` scheme.
fn page_url(page: &str) -> WebviewUrl {
    #[cfg(any(windows, target_os = "android"))]
    let base = "http://codexr.localhost/";
    #[cfg(not(any(windows, target_os = "android")))]
    let base = "codexr://app/";
    WebviewUrl::CustomProtocol(format!("{base}{page}").parse().expect("valid spike URL"))
}

/// Serves the built frontend (embedded in the binary by `generate_context!`) under `codexr://`.
fn serve(app: &AppHandle, path: &str) -> Response<Vec<u8>> {
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match app.asset_resolver().get(path.to_string()) {
        Some(asset) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, asset.mime_type)
            .body(asset.bytes)
            .expect("valid response"),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain")
            .body(format!("not found: {path}").into_bytes())
            .expect("valid response"),
    }
}

fn env_flags() -> Value {
    let mut flags = serde_json::Map::new();
    for (key, value) in std::env::vars() {
        if key.starts_with("WEBKIT_") || key.starts_with("WEBVIEW2_") || key == "LIBGL_ALWAYS_SOFTWARE" || key == "GDK_BACKEND" {
            flags.insert(key, Value::String(value));
        }
    }
    Value::Object(flags)
}

fn finish(line: String, code: i32) -> ! {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
    std::process::exit(code);
}

/// Opens the scene page in a second webview of the main window (multiwebview).
/// Async on purpose: creating a webview from a synchronous command deadlocks on
/// Windows (WebView2 needs the main thread the sync command is blocking).
#[tauri::command]
async fn open_scene_webview(app: AppHandle) -> Result<String, String> {
    let window = app.get_window("main").ok_or("no main window")?;
    let builder = WebviewBuilder::new("scene", page_url("scene.html?mode=webview"));
    let webview = window
        .add_child(builder, LogicalPosition::new(WIDTH / 2.0, 0.0), LogicalSize::new(WIDTH / 2.0, HEIGHT))
        .map_err(|error| error.to_string())?;
    Ok(webview.url().map(|url| url.to_string()).unwrap_or_default())
}

#[tauri::command]
async fn close_scene_webview(app: AppHandle) -> Result<(), String> {
    match app.get_webview("scene") {
        Some(webview) => webview.close().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}

/// Called by the scene page when it runs in the second webview.
#[tauri::command]
fn scene_report(state: State<'_, Spike>, result: Value) {
    *state.scene.lock().unwrap() = Some(result);
}

/// Progress from the page, so a run that never reports shows how far it got.
#[tauri::command]
fn progress(step: String) {
    eprintln!("[spike] page: {step}");
}

#[tauri::command]
fn take_scene(state: State<'_, Spike>) -> Option<Value> {
    state.scene.lock().unwrap().take()
}

/// The end of the run: one result line on stdout, then exit.
#[tauri::command]
fn report(state: State<'_, Spike>, result: Value) {
    let ok = result.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let line = json!({
        "ok": ok,
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "tauri": tauri::VERSION,
        "webviewVersion": tauri::webview_version().unwrap_or_else(|error| format!("unknown: {error}")),
        "env": env_flags(),
        "rustElapsedMs": state.started.elapsed().as_millis() as u64,
        "page": result,
    });
    finish(format!("CODEXR_SPIKE_RESULT {line}"), if ok { 0 } else { 1 });
}

fn main() {
    let started = Instant::now();
    std::thread::spawn(|| {
        std::thread::sleep(TIMEOUT);
        finish(format!("CODEXR_SPIKE_TIMEOUT {{\"afterSeconds\":{}}}", TIMEOUT.as_secs()), 2);
    });

    tauri::Builder::default()
        .manage(Spike { started, scene: Mutex::new(None) })
        .register_asynchronous_uri_scheme_protocol("codexr", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            eprintln!("[spike] scheme request {}", request.uri());
            // Off the webview's thread, as the IDE's handler would be (file reads, archives).
            std::thread::spawn(move || responder.respond(serve(&app, &path)));
        })
        .invoke_handler(tauri::generate_handler![progress, open_scene_webview, close_scene_webview, scene_report, take_scene, report])
        .setup(|app| {
            let window = WindowBuilder::new(app, "main")
                .title("Code-XR Tauri spike")
                .inner_size(WIDTH, HEIGHT)
                .build()?;
            window.add_child(
                WebviewBuilder::new("main", page_url("index.html"))
                    .on_page_load(|webview, payload| eprintln!("[spike] page load {:?} {} ({})", payload.event(), payload.url(), webview.label())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(WIDTH, HEIGHT),
            )?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the spike");
}
