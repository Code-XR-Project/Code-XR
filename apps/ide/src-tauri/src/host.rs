//! What the sidecar asks of the desktop (`host.<op>` requests, #482): the
//! Tauri side of src/sidecar/tauriHost.ts. Windows and webviews, file dialogs
//! (plugin-dialog), message boxes (message_box.rs), clipboard (plugin-clipboard-manager), opening links and
//! revealing files (plugin-opener), the trash (crate `trash`), the theme and
//! one key in the OS keyring (crate `keyring`) for the secret store.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};
use tauri::image::Image;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, LogicalSize, Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder, Window};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::assets;
use crate::message_box::{self, MessageBox};
use crate::migration::{self, Migration};
use crate::native::Native;
use crate::preview::{self, Previews};
use crate::scene::{self, Scenes};
use crate::sidecar::Sidecar;
use crate::webviews;

/// What the shell knows beside the sidecar: where the build is, the bridge scripts, the CSP, the scenes.
pub struct Shell {
    out: PathBuf,
    /// The extension's package: its icon (install.rs).
    install_root: PathBuf,
    bridge: String,
    /// The scene view's initialization script (src/sceneBridge), empty when it was not built.
    scene_bridge: String,
    /// The scene views open now (scene.rs).
    pub scenes: Scenes,
    /// The local previews open now (preview.rs, #949).
    pub previews: Previews,
    /// The IDE's policy, handed over by the sidecar as it starts; None until then.
    csp: Mutex<Option<String>>,
    csp_ready: Condvar,
    /// The URL the core loaded the main window with at launch (the sidecar checks it).
    main_url: Mutex<Option<String>>,
    closing: Mutex<HashSet<String>>,
}

/// What is served while no policy can come any more (the sidecar died before sending it).
const LOCKED_CSP: &str = "default-src 'none'";
/// A window whose page has not loaded by then is shown anyway.
/// Whether a window stays hidden until its page has loaded (see `build_window`).
const HIDE_UNTIL_LOADED: bool = cfg!(target_os = "linux");
const SHOW_ANYWAY_AFTER: Duration = Duration::from_secs(10);
/// How long a request of the page waits for the sidecar's policy.
const CSP_WAIT: Duration = Duration::from_secs(60);

impl Shell {
    pub fn new(out: PathBuf, install_root: PathBuf, bridge: String, scene_bridge: String) -> Self {
        Self {
            out,
            install_root,
            bridge,
            scene_bridge,
            scenes: Scenes::default(),
            previews: Previews::default(),
            csp: Mutex::new(None),
            csp_ready: Condvar::new(),
            main_url: Mutex::new(None),
            closing: Mutex::new(HashSet::new()),
        }
    }

    pub fn scene_bridge(&self) -> String {
        self.scene_bridge.clone()
    }

    /// #949: the local preview's element picker (src/previewPicker), read for each new preview; empty when it was not built.
    pub fn preview_picker(&self) -> String {
        std::fs::read_to_string(self.out.join("previewPicker").join("index.js")).unwrap_or_else(|error| {
            eprintln!("[codexr-ide] The preview picker is missing: {error}");
            String::new()
        })
    }

    pub fn renderer_dir(&self) -> PathBuf {
        self.out.join("renderer")
    }

    /// The policy of the app's pages. The window loads while the sidecar boots, so its
    /// first requests wait here (on the protocol's own threads) until the sidecar sends it.
    pub fn csp(&self) -> String {
        let guard = self.csp.lock().unwrap();
        let (guard, _) = self.csp_ready.wait_timeout_while(guard, CSP_WAIT, |csp| csp.is_none()).unwrap();
        guard.clone().unwrap_or_else(|| LOCKED_CSP.into())
    }

    pub fn set_csp(&self, csp: &str) {
        crate::trace("policy received");
        *self.csp.lock().unwrap() = Some(csp.to_string());
        self.csp_ready.notify_all();
    }

    /// The sidecar is gone: nothing waits for its policy any more, and nothing loads.
    pub fn release_csp(&self) {
        let mut csp = self.csp.lock().unwrap();
        if csp.is_none() {
            *csp = Some(LOCKED_CSP.into());
        }
        self.csp_ready.notify_all();
    }

    /// A window the sidecar destroys closes without asking it again.
    pub fn close_allowed(&self, label: &str) -> bool {
        self.closing.lock().unwrap().contains(label)
    }
}

fn str_param<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(Value::as_str)
}

fn required<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    str_param(params, key).ok_or_else(|| format!("missing {key}"))
}

/// A process id parameter (`pid`), as the sidecar sends it.
fn pid_param(params: &Value) -> Result<u32, String> {
    params.get("pid").and_then(Value::as_u64).and_then(|pid| u32::try_from(pid).ok()).ok_or_else(|| "missing pid".to_string())
}

/// A window by label. Not `get_webview_window`: a window with the scene view beside
/// its page holds two webviews, and Tauri no longer sees it as a webview window (#483).
fn window_of(app: &AppHandle, params: &Value) -> Result<Window, String> {
    let label = required(params, "window")?;
    app.get_window(label).ok_or_else(|| format!("no window {label}"))
}

/// The Code-XR logo, the file the extension uses as its icon (the window's and the taskbar's icon).
fn window_icon(shell: &Shell) -> Option<Image<'static>> {
    let file = shell.install_root.join("resources").join("icon.png");
    Image::from_path(file).ok()
}

pub fn show_fatal(app: &AppHandle, message: &str) {
    app.dialog().message(message).title("Code-XR").kind(MessageDialogKind::Error).buttons(MessageDialogButtons::Ok).blocking_show();
}

/// The host requests answered on the reader thread, in the order they came: the
/// scene view's place (a hide after a show must not overtake it). Each only posts
/// to the event loop, so it never blocks the reader.
/// `host.workspace.set` too: the core's copy of a window's folder must be in place
/// before the sidecar's answer that tells the renderer the folder opened (native.rs).
/// `host.terminal.input` and `host.terminal.resize`: what the sidecar types into a task or
/// a program must reach the pty in the order it was sent; on threads of their own, a line
/// and its Enter could swap (#489). Both only queue for the pty's writer or set its size.
/// `host.ipc.open` (#499): after the `host.workspace.set` sent before it, so a page's folder calls find the folder.
/// `host.agentProcess.track` / `untrack` (O22, #524): an untrack must never overtake its track; both only
/// update a set (and on Windows assign the process to a job), so they never block.
pub fn runs_in_order(method: &str) -> bool {
    matches!(
        method,
        "host.scene.setBounds"
            | "host.preview.setBounds"
            | "host.workspace.set"
            | "host.ipc.open"
            | "host.terminal.input"
            | "host.terminal.resize"
            | "host.agentProcess.track"
            | "host.agentProcess.untrack"
    )
}

/// The host requests that may block (they wait for the event loop) but must still
/// apply in the order they came: one after another on one thread of their own, never
/// beside each other. The theme: the picker previews Dark then Light in a row, and two
/// threads racing to `set_theme` left the window on whichever ran last (#489). The menu:
/// the Keyboard Shortcuts recorder suspends the menu's keys and restores them a moment
/// later, and a suspended menu set last kept the keys away from the menu.
pub fn runs_in_sequence(method: &str) -> bool {
    method == "host.theme.set" || method == "host.menu.set"
}

pub fn handle(app: &AppHandle, sidecar: &Arc<Sidecar>, op: &str, params: &Value) -> Result<Value, String> {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    match op {
        "window.create" => create_window(app, &shell, sidecar, params),
        "window.attach" => {
            // The sidecar adopts the window the core opened at launch and hands over the policy.
            shell.set_csp(required(params, "csp")?);
            Ok(shell.main_url.lock().unwrap().clone().map(Value::String).unwrap_or(Value::Null))
        }
        "window.navigate" => {
            let url: Url = required(params, "url")?.parse().map_err(|error| format!("bad url: {error}"))?;
            if !assets::is_app_url(&url) {
                return Err(format!("Refused to load {url}: not the app."));
            }
            let label = required(params, "window")?;
            app.get_webview(label).ok_or_else(|| format!("no webview {label}"))?.navigate(url).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "window.focus" => {
            let window = window_of(app, params)?;
            let _ = window.unminimize();
            window.set_focus().map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "webview.focus" => {
            // The window, then the keyboard into this webview
            // (out of the scene view beside it, when the scene had it).
            let label = required(params, "window")?;
            let webview = app.get_webview(label).ok_or_else(|| format!("no webview {label}"))?;
            let window = webview.window();
            let _ = window.unminimize();
            window.set_focus().map_err(|error| error.to_string())?;
            webview.set_focus().map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "window.show" => {
            window_of(app, params)?.show().map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "window.setTitle" => {
            window_of(app, params)?.set_title(required(params, "title")?).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "window.close" | "window.destroy" => {
            let window = window_of(app, params)?;
            shell.closing.lock().unwrap().insert(window.label().to_string());
            window.destroy().map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        // #523: an agent finished or needs approval while the window is in the background.
        "notification.show" => crate::notifications::show(app, params),
        "dialog.open" => open_dialog(app, params),
        "dialog.save" => save_dialog(app, params),
        "dialog.message" => message_dialog(app, params),
        "clipboard.writeText" => {
            app.clipboard().write_text(required(params, "text")?.to_string()).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "clipboard.readText" => Ok(Value::String(app.clipboard().read_text().unwrap_or_default())),
        "shell.openExternal" => {
            let url = required(params, "url")?;
            let scheme = Url::parse(url).map(|parsed| parsed.scheme().to_string()).unwrap_or_default();
            if !matches!(scheme.as_str(), "http" | "https" | "mailto") && !is_agent_app_link(url) {
                return Err("Only http, https and mailto links open outside the IDE.".into());
            }
            app.opener().open_url(url, None::<&str>).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "shell.showItemInFolder" => {
            app.opener().reveal_item_in_dir(required(params, "path")?).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "shell.openPath" => {
            app.opener().open_path(required(params, "path")?, None::<&str>).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "shell.trashItem" => {
            trash::delete(required(params, "path")?).map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "theme.set" => {
            let theme = match str_param(params, "theme") {
                Some("dark") => Some(Theme::Dark),
                Some("light") => Some(Theme::Light),
                _ => None,
            };
            Ok(crate::theme::set(app, theme))
        }
        "secrets.masterKey" => master_key(),
        // O22 (#524): the commands coding agents run, killed if the sidecar dies (agent_processes.rs).
        "agentProcess.track" => sidecar.agent_processes.track(pid_param(params)?).map(|()| Value::Null),
        "agentProcess.untrack" => {
            sidecar.agent_processes.untrack(pid_param(params)?);
            Ok(Value::Null)
        }
        // #488: the profile migration's marker, and the key the earlier builds' secret store used.
        "migration.get" => Ok(app.try_state::<Arc<Migration>>().map(|migration| migration.get()).unwrap_or(Value::Null)),
        "migration.record" => match app.try_state::<Arc<Migration>>() {
            Some(migration) => migration.record(required(params, "step")?, params.get("value").cloned().unwrap_or(Value::Null)).map(|()| Value::Null),
            None => Err("the migration has not started".to_string()),
        },
        "migration.legacySecretKey" => {
            crate::smoke::hold_if_keyring_hangs();
            migration::legacy_secret_key(&crate::native::user_data_dir())
        }
        "menu.set" => crate::menu::set(app, params),
        // #489: scripts the sidecar runs in an app page (the smoke run), the result line, the smoke run's native probe.
        "webview.eval" => crate::smoke::evaluate(app, params),
        "stdout.line" => crate::smoke::write_result_line(params),
        "smoke.native" => crate::smoke::native_probe(app, params),
        "app.exit" => {
            let code = params.get("code").and_then(Value::as_i64).unwrap_or(0) as i32;
            sidecar.begin_exit();
            // #506: an exit for an error (a failed start-up, src/sidecar/index.ts) says so, with the log's path.
            let started = app.try_state::<Arc<Native>>().is_some_and(|native| native.ipc_is_open());
            if let Some(message) = sidecar.fatal_notice(&crate::sidecar::SidecarExit::Requested(code), started) {
                eprintln!("[codexr-ide] The Node sidecar asked to exit with code {code}.");
                show_fatal(app, &message);
            }
            app.exit(code);
            Ok(Value::Null)
        }
        op if op.starts_with("scene.") => scene::handle(app, &shell, sidecar, op, params),
        op if op.starts_with("preview.") => preview::handle(app, &shell, sidecar, op, params),
        "workspace.set" => app.state::<Arc<Native>>().set_workspace(required(params, "window")?, str_param(params, "root")),
        "ipc.open" => {
            app.state::<Arc<Native>>().open_ipc();
            Ok(Value::Null)
        }
        op if op.starts_with("terminal.") => app.state::<Arc<Native>>().sidecar_terminal(op, params),
        op if op.starts_with("recent.") => app.state::<Arc<Native>>().recent.handle(op, params),
        "app.info" => Ok(json!({
            "version": app.package_info().version.to_string(),
            "tauri": tauri::VERSION,
            "webview": tauri::webview_version().unwrap_or_default(),
        })),
        _ => Err(format!("Unknown host operation {op}.")),
    }
}

/// The main window, opened by the core at launch (before the sidecar is up) so the
/// webview's processes start and the page loads while the sidecar boots. `?locale=`
/// is the core's guess (locale.rs); the sidecar reloads with its own decision if they differ.
pub const MAIN_WINDOW: &str = "main";

pub fn main_window_url(locale: &str, bench: bool, bench_options: &[(String, String)]) -> Url {
    let base = if cfg!(windows) { "http://codexr.localhost/index.html" } else { "codexr://app/index.html" };
    let mut url: Url = base.parse().expect("valid app URL");
    url.query_pairs_mut().append_pair("locale", locale);
    if bench {
        url.query_pairs_mut().append_pair("bench", "1");
        for (name, value) in bench_options {
            url.query_pairs_mut().append_pair(name, value);
        }
    }
    url
}

/// The prefix of a benchmark run's options for its page (scripts/bench.mjs, O30 #533).
const BENCH_OPTION_PREFIX: &str = "--codexr-bench-";

/// O30 (#533): each `--codexr-bench-<name>[=<value>]` argument becomes `bench-<name>=<value>`
/// (`1` with no value) in the main window's query, for the renderer's benchmark driver
/// (src/renderer/bench/benchOptions.ts). Names are letters, digits and dashes; others are ignored.
pub fn bench_options(args: &[String]) -> Vec<(String, String)> {
    args.iter()
        .filter_map(|arg| {
            let option = arg.strip_prefix(BENCH_OPTION_PREFIX)?;
            let (name, value) = option.split_once('=').unwrap_or((option, "1"));
            let valid = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
            valid.then(|| (format!("bench-{name}"), value.to_string()))
        })
        .collect()
}

pub fn open_main_window(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, url: Url) -> Result<(), String> {
    *shell.main_url.lock().unwrap() = Some(url.to_string());
    let spec =
        WindowSpec { label: MAIN_WINDOW.into(), url, title: "Code-XR".into(), width: 1280.0, height: 800.0, min_width: 640.0, min_height: 400.0, show: true };
    build_window(app, shell, sidecar, spec)
}

struct WindowSpec {
    label: String,
    url: Url,
    title: String,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
    show: bool,
}

fn create_window(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, params: &Value) -> Result<Value, String> {
    let url: Url = required(params, "url")?.parse().map_err(|error| format!("bad url: {error}"))?;
    if let Some(csp) = str_param(params, "csp") {
        shell.set_csp(csp);
    }
    let number = |key: &str, fallback: f64| params.get(key).and_then(Value::as_f64).unwrap_or(fallback);
    let spec = WindowSpec {
        label: required(params, "window")?.to_string(),
        url,
        title: str_param(params, "title").unwrap_or("Code-XR").to_string(),
        width: number("width", 1280.0),
        height: number("height", 800.0),
        min_width: number("minWidth", 640.0),
        min_height: number("minHeight", 400.0),
        show: params.get("show").and_then(Value::as_bool).unwrap_or(true),
    };
    build_window(app, shell, sidecar, spec)?;
    Ok(Value::Null)
}

fn build_window(app: &AppHandle, shell: &Arc<Shell>, sidecar: &Arc<Sidecar>, spec: WindowSpec) -> Result<(), String> {
    if !assets::is_app_url(&spec.url) {
        return Err(format!("Refused to open {}: not the app.", spec.url));
    }
    let loads = sidecar.clone();
    let load_label = spec.label.clone();
    let show = spec.show;
    // #499: macOS only, the first load of the page focuses its window if it is not focused (below).
    let first_load = std::sync::atomic::AtomicBool::new(true);
    let mut builder = WebviewWindowBuilder::new(app, &spec.label, WebviewUrl::CustomProtocol(spec.url))
        .title(spec.title)
        .inner_size(spec.width, spec.height)
        .min_inner_size(spec.min_width, spec.min_height)
        // On Linux, shown once the page loaded (ready to show): it spares WebKitGTK a blocking wait, as a visible view painted
        // before its web process is up stalls the UI thread for up to 500 ms
        // (DidUpdateBackingStoreState), measured in the container. Elsewhere it is shown at
        // once: WKWebView and WebView2 treat a page loading in a hidden window as in the
        // background (timers throttled), and neither has that stall.
        .visible(spec.show && !HIDE_UNTIL_LOADED)
        // window.codexr, before the page's own scripts (src/bridge, built to out/bridge/index.js).
        .initialization_script(shell.bridge.clone())
        // #489: a smoke run's pages keep their storage in memory, so every run starts from an empty
        // localStorage (no tab session or layout of an earlier run restored over the probes) and
        // the person's own webview profile is never written.
        // On Windows a folder of the run's own instead (smoke::webview_data_dir: InPrivate kept the page on Light).
        .incognito(crate::smoke::is_smoke_run() && !cfg!(windows))
        // #487: the page's own drag and drop (tabs between groups, the explorer).
        // Tauri's file-drop handler is on by default and, on Windows, takes every drag from
        // WebView2, so HTML5 drag and drop never reaches the page; the IDE uses none of its events.
        .disable_drag_drop_handler()
        // Navigation stays inside the app; everything else is refused (security.ts's rules).
        // The handler also sees the frames' navigations: extensions' webviews may load their pages (#484).
        .on_navigation(|url| {
            let allowed = assets::is_app_url(url) || webviews::is_webview_frame_url(url);
            if !allowed {
                eprintln!("[codexr-ide] Blocked navigation to {url}");
            }
            allowed
        })
        .on_new_window(|url, _features| {
            eprintln!("[codexr-ide] Blocked a new window for {url}");
            NewWindowResponse::Deny
        })
        // #487: camera, microphone, geolocation, XR... asked of the sidecar's session handlers (permissions.rs).
        .on_permission_request(crate::permissions::decide)
        .on_page_load(move |webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                eprintln!("[codexr-ide] Loading {} in {}", payload.url(), webview.label());
                if assets::is_app_url(payload.url()) {
                    if let Some(native) = webview.try_state::<Arc<Native>>() {
                        native.page_started(webview.label());
                    }
                    // Before anything the new page sends: what served the old one stops (a reload keeps the address).
                    loads.notify("window.event", json!({ "window": load_label, "event": "loading" }));
                }
            }
            if payload.event() == PageLoadEvent::Finished && assets::is_app_url(payload.url()) {
                if webview.label() == MAIN_WINDOW {
                    if let Some(migration) = webview.try_state::<Arc<Migration>>() {
                        migration.main_page_loaded();
                    }
                }
                loads.notify("window.event", json!({ "window": load_label, "event": "loaded", "url": payload.url().as_str() }));
                if show && !webview.is_visible().unwrap_or(true) {
                    let _ = webview.show();
                    // Shown, the window comes to the front and takes the focus. On
                    // macOS show() alone orders it in without activating the app, and WebKit then
                    // treats the page as in the background (its timers throttled).
                    let _ = webview.set_focus();
                } else if cfg!(target_os = "macos")
                    && show
                    && first_load.swap(false, std::sync::atomic::Ordering::Relaxed)
                    && !webview.is_focused().unwrap_or(true)
                {
                    // #499: on macOS the window is shown and focused when it is built (build_window),
                    // but that does not always make it key: on CI the bench pages started "visible"
                    // without the focus, and a page of an app in the background may be run and drawn
                    // at a lower priority. Asked again once the page has loaded; once, so a later
                    // reload never takes the focus from another app.
                    let _ = webview.set_focus();
                }
            }
        });
    if let Some(icon) = window_icon(shell) {
        builder = builder.icon(icon).map_err(|error| error.to_string())?;
    }
    // #488: the earlier builds' localStorage, on the main window's first page (migration.rs).
    if let Some(script) = migration_script(app, &spec.label) {
        builder = builder.initialization_script(script);
    }
    #[cfg(windows)]
    if crate::smoke::is_smoke_run() {
        builder = builder.data_directory(crate::smoke::webview_data_dir());
    }
    // #517: the main window's timers and tasks are never suspended or throttled when it is
    // hidden, occluded or behind another app (WKWebView on macOS 14+; a no-op elsewhere):
    // the editor, the terminal and the chats keep running, and the macOS start-up bench
    // measures the IDE rather than WebKit's throttling of a window that is not key.
    if spec.label == MAIN_WINDOW {
        builder = builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    crate::trace(format_args!("building window {}", spec.label));
    let window = builder.build().map_err(|error| error.to_string())?;
    crate::trace(format_args!("built window {}", spec.label));
    // #951: the microphone for dictation in the chat composer (granted per request by the sidecar).
    #[cfg(target_os = "linux")]
    crate::permissions::enable_media_stream(window.as_ref());
    #[cfg(windows)]
    crate::permissions::guard_screen_capture(window.as_ref());
    let _ = window.set_min_size(Some(LogicalSize::new(spec.min_width, spec.min_height)));
    if show && !HIDE_UNTIL_LOADED {
        let _ = window.set_focus();
    }
    if show {
        // Never left invisible: a page that has not loaded by now is shown as it is.
        std::thread::spawn(move || {
            std::thread::sleep(SHOW_ANYWAY_AFTER);
            if !window.is_visible().unwrap_or(true) {
                eprintln!("[codexr-ide] {} has not finished loading after {} s: showing it.", window.label(), SHOW_ANYWAY_AFTER.as_secs());
                let _ = window.show();
            }
        });
    }
    Ok(())
}

fn parent_dialog<R: tauri::Runtime>(app: &AppHandle<R>, params: &Value) -> Option<Window<R>> {
    str_param(params, "window").and_then(|label| app.get_window(label))
}

fn with_filters(mut dialog: tauri_plugin_dialog::FileDialogBuilder<tauri::Wry>, params: &Value) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    if let Some(filters) = params.get("filters").and_then(Value::as_array) {
        for filter in filters {
            let name = filter.get("name").and_then(Value::as_str).unwrap_or("");
            let extensions: Vec<&str> =
                filter.get("extensions").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            if !extensions.is_empty() && !extensions.contains(&"*") {
                dialog = dialog.add_filter(name, &extensions);
            }
        }
    }
    if let Some(title) = str_param(params, "title") {
        dialog = dialog.set_title(title);
    }
    dialog
}

fn path_value(path: tauri_plugin_dialog::FilePath) -> Option<Value> {
    path.into_path().ok().map(|path| Value::String(path.to_string_lossy().into_owned()))
}

pub(crate) fn open_dialog(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let mut dialog = with_filters(app.dialog().file(), params);
    if let Some(window) = parent_dialog(app, params) {
        dialog = dialog.set_parent(&window);
    }
    if let Some(default) = str_param(params, "defaultPath") {
        dialog = dialog.set_directory(default);
    }
    let directory = params.get("directory").and_then(Value::as_bool).unwrap_or(false);
    let multiple = params.get("multiple").and_then(Value::as_bool).unwrap_or(false);
    let picked: Vec<tauri_plugin_dialog::FilePath> = match (directory, multiple) {
        (true, true) => dialog.blocking_pick_folders().unwrap_or_default(),
        (true, false) => dialog.blocking_pick_folder().into_iter().collect(),
        (false, true) => dialog.blocking_pick_files().unwrap_or_default(),
        (false, false) => dialog.blocking_pick_file().into_iter().collect(),
    };
    Ok(Value::Array(picked.into_iter().filter_map(path_value).collect()))
}

fn save_dialog(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let mut dialog = with_filters(app.dialog().file(), params);
    if let Some(window) = parent_dialog(app, params) {
        dialog = dialog.set_parent(&window);
    }
    if let Some(default) = str_param(params, "defaultPath") {
        let default = PathBuf::from(default);
        if let Some(parent) = default.parent().filter(|parent| !parent.as_os_str().is_empty()) {
            dialog = dialog.set_directory(parent);
        }
        if let Some(name) = default.file_name() {
            dialog = dialog.set_file_name(name.to_string_lossy());
        }
    }
    Ok(dialog.blocking_save_file().and_then(path_value).unwrap_or(Value::Null))
}

/// The message box (#487): any number of buttons, defaultId, cancelId and the
/// checkbox, in the OS's own message box (message_box.rs). Answers `{ response, checkboxChecked }`.
pub(crate) fn message_dialog(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let spec = MessageBox::from_params(params)?;
    Ok(message_box::show(app, parent_dialog(app, params), spec)?.to_json())
}

/// The carried-over localStorage, for the main window while that move is pending.
fn migration_script(app: &AppHandle, label: &str) -> Option<String> {
    if label != MAIN_WINDOW {
        return None;
    }
    app.try_state::<Arc<Migration>>().and_then(|migration| migration.main_window_script())
}

/// The secret store's key: 32 random bytes kept in the OS keyring, created on first use.
/// Asked by the sidecar off its start-up path (#498): a keyring that does not answer holds this
/// request's thread only.
fn master_key() -> Result<Value, String> {
    crate::smoke::hold_if_keyring_hangs();
    let entry = keyring::Entry::new("Code-XR IDE", "secret-store-key").map_err(|error| error.to_string())?;
    let key = match entry.get_password() {
        Ok(key) => key,
        Err(keyring::Error::NoEntry) => {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
            let key = base64::engine::general_purpose::STANDARD.encode(bytes);
            entry.set_password(&key).map_err(|error| error.to_string())?;
            key
        }
        Err(error) => return Err(error.to_string()),
    };
    Ok(json!({ "key": key, "backend": "keyring" }))
}

/// "Open in" on a chat: the two agent-app deep links the IDE builds itself
/// (`agentSessionService.openInApp`), and nothing else of their schemes.
/// The session id part is restricted to the characters a session id may have.
fn is_agent_app_link(url: &str) -> bool {
    let id_ok = |id: &str| !id.is_empty() && id.len() <= 200 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if let Some(id) = url.strip_prefix("vscode://anthropic.claude-code/open?session=") {
        return id_ok(id);
    }
    if let Some(id) = url.strip_prefix("codex://threads/") {
        return id_ok(id);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_benchmark_run_passes_its_page_options_in_the_query_and_nothing_else_does() {
        let args: Vec<String> =
            ["--codexr-bench", "--codexr-bench-open-delay=3000", "--codexr-bench-warm-editor", "--codexr-bench-=x", "--codexr-bench-a b=1", "--folder=/x"]
                .iter()
                .map(|arg| arg.to_string())
                .collect();
        let options = bench_options(&args);
        assert_eq!(options, vec![("bench-open-delay".to_string(), "3000".to_string()), ("bench-warm-editor".to_string(), "1".to_string())]);
        let url = main_window_url("en", true, &options);
        assert_eq!(url.query(), Some("locale=en&bench=1&bench-open-delay=3000&bench-warm-editor=1"));
        assert_eq!(main_window_url("es", false, &options).query(), Some("locale=es"));
    }

    #[test]
    fn only_the_two_agent_app_links_open_besides_web_links() {
        assert!(is_agent_app_link("vscode://anthropic.claude-code/open?session=0f8b7c2e-1a2b-4c3d-9e8f-001122334455"));
        assert!(is_agent_app_link("codex://threads/019a2b3c-0000-7000-8000-000000000000"));
        assert!(!is_agent_app_link("vscode://anthropic.claude-code/open?session="));
        assert!(!is_agent_app_link("vscode://anthropic.claude-code/open?session=x&prompt=rm"));
        assert!(!is_agent_app_link("vscode://anthropic.claude-code/install-plugin?plugin=x"));
        assert!(!is_agent_app_link("vscode://other.extension/open?session=abc"));
        assert!(!is_agent_app_link("codex://settings"));
        assert!(!is_agent_app_link("codex://threads/a/b"));
        assert!(!is_agent_app_link("file:///etc/passwd"));
    }
}
