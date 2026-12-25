//! Code-XR IDE: the Tauri 2 desktop shell (stories R2 #480, R3 #481, R4 #482
//! of epic #477; plan in docs/ide/tauri-migration.md).
//!
//! The walking skeleton: this Rust core owns the window, serves the built
//! renderer at `codexr://app/` (`http://codexr.localhost/` on Windows) with
//! the IDE's Content-Security-Policy, blocks navigation off the app and new
//! windows, keeps one instance, and starts the Node sidecar
//! (`out/sidecar/index.cjs`), which runs the main-process services. Every
//! `window.codexr` call is the one command `codexr_ipc`, forwarded to the
//! sidecar; events come back on a Tauri channel per webview
//! (`codexr_events`). The sidecar asks this core for the desktop: windows,
//! dialogs, clipboard, opener, trash, theme and the keyring (host.rs).
//! Extensions' webviews (#484) are served on the `codexr-webview` scheme
//! (webviews.rs) on Linux and macOS, by the sidecar on loopback on Windows.

// R12 (#490): a release build is a GUI program on Windows: started from the
// Start menu it opens no console window. Its standard handles still reach a parent that passes
// pipes (the smoke run and the benchmark read the result lines from stdout).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_processes;
mod assets;
mod atomic_file;
mod call_order;
mod child_exit;
mod close_guard;
mod collation;
mod host;
mod ignore_rules;
mod install;
mod jsregex;
mod locale;
mod menu;
mod message_box;
mod migration;
mod native;
mod notifications;
#[cfg(test)]
mod parity;
mod permissions;
mod preview;
mod profiles;
mod recent;
mod scene;
mod search;
mod sidecar;
mod smoke;
mod terminal;
mod text_encoding;
mod theme;
mod watcher;
mod webviews;
mod workspace;

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State, WindowEvent};

use crate::call_order::CallOrder;
use crate::close_guard::{CloseDecision, CloseGuard};
use crate::native::Native;
use crate::sidecar::Sidecar;

/// When the process started, for `trace`.
static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// A start-up timing line on stderr, only with `CODEXR_IPC_TRACE` (CI diagnostics).
pub fn trace(message: impl std::fmt::Display) {
    if std::env::var_os("CODEXR_IPC_TRACE").is_some() {
        let elapsed = STARTED.get().map(|started| started.elapsed().as_millis()).unwrap_or(0);
        eprintln!("[codexr-ide] +{elapsed} ms {message}");
    }
}

/// A `window.codexr` call: forwarded to the sidecar, which checks the channel
/// against its allow-list and the page URL against the trusted origins
/// (`isTrustedIpcCall`, src/main/security.ts). `page` and `seq` are the bridge's
/// stamp (src/bridge/ipcCalls.ts): a page's calls are handed on in the order it
/// made them, and answered as each finishes (#497, call_order.rs).
#[tauri::command]
async fn codexr_ipc(
    webview: tauri::Webview,
    sidecar: State<'_, Arc<Sidecar>>,
    order: State<'_, Arc<CallOrder>>,
    channel: String,
    args: Vec<Value>,
    page: Option<String>,
    seq: Option<u64>,
) -> Result<Value, String> {
    let turn = order.turn(webview.label(), page.as_deref(), seq).await;
    let url = webview.url().map_err(|error| error.to_string())?;
    if !assets::is_app_url(&url) {
        eprintln!("[codexr-ide] Refused IPC {channel} from {url}");
        return Err("Refused.".into());
    }
    trace(format_args!("ipc {channel}"));
    // #485: the workspace and terminal channels are answered here, off the async runtime's threads (file I/O).
    if native::is_native(&channel) {
        let Some(native) = webview.try_state::<Arc<Native>>().map(|state| state.inner().clone()) else {
            return Err("The IDE is still starting.".into());
        };
        let app = webview.app_handle().clone();
        let label = webview.label().to_string();
        let traced = channel.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            // #499: not before the sidecar's services are up (the folder the window opens with is set then).
            native.wait_for_ipc();
            // Handed on once its handler runs: the next call of the page goes then, not when this one is answered.
            drop(turn);
            native.handle(&app, &label, &channel, &args)
        })
        .await
        .map_err(|error| error.to_string())?;
        match &result {
            Ok(_) => trace(format_args!("ipc {traced} answered in Rust")),
            Err(error) => trace(format_args!("ipc {traced} failed in Rust: {error}")),
        }
        return result;
    }
    let answer = sidecar.send_request("ipc.invoke", json!({ "window": webview.label(), "url": url.as_str(), "channel": channel, "args": args }));
    // Queued for the sidecar's stdin, in order (O31, #534): the page's next call may go.
    drop(turn);
    let result = match answer {
        Ok(answer) => answer.await,
        Err(error) => Err(error),
    };
    match &result {
        Ok(value) => trace(format_args!("ipc {channel} answered ({} bytes)", value.to_string().len())),
        Err(error) => trace(format_args!("ipc {channel} failed: {error}")),
    }
    result
}

/// The page's uncaught errors and console errors (forwarded by the bridge), on the
/// core's stderr: without them a renderer failure on a CI runner leaves no trace. Only from the app.
#[tauri::command]
fn codexr_log(webview: tauri::Webview, level: String, message: String) -> Result<(), String> {
    let url = webview.url().map_err(|error| error.to_string())?;
    if !assets::is_app_url(&url) {
        return Err("Refused.".into());
    }
    let level = if level == "warn" { "warn" } else { "error" };
    let message: String = message.chars().take(4000).collect();
    eprintln!("[codexr-ide] page {level}: {message}");
    Ok(())
}

/// The bridge registers its event channel once per page load.
#[tauri::command]
fn codexr_events(webview: tauri::Webview, sidecar: State<'_, Arc<Sidecar>>, channel: Channel<Value>) -> Result<(), String> {
    let url = webview.url().map_err(|error| error.to_string())?;
    if !assets::is_app_url(&url) {
        return Err("Refused.".into());
    }
    sidecar.events.register(webview.label(), channel);
    Ok(())
}

/// The scene view's one message to the IDE (src/sceneBridge): only from a scene
/// view (`scene-*`, capabilities/scene.json) showing its own local server's page.
/// The sidecar checks what it asks for (ipc.ts: a path inside the open folder).
#[tauri::command]
fn codexr_scene(webview: tauri::Webview, shell: State<'_, Arc<host::Shell>>, sidecar: State<'_, Arc<Sidecar>>, message: Value) -> Result<(), String> {
    let url = webview.url().map_err(|error| error.to_string())?;
    let allowed = shell.scenes.origin_of(webview.label()).is_some_and(|origin| scene::is_scene_page(&url, &origin));
    if !allowed {
        eprintln!("[codexr-ide] Refused a scene message from {} ({url})", webview.label());
        return Err("Refused.".into());
    }
    sidecar.notify("scene.message", json!({ "webview": webview.label(), "url": url.as_str(), "message": message }));
    Ok(())
}

/// #949: the local preview's element picker (src/previewPicker) reports a pick or a cancel: only from a
/// preview (`preview-*`, capabilities/preview.json) showing a page on this computer. The sidecar takes a
/// pick only while the person armed the picker for that preview.
#[tauri::command]
fn codexr_preview(webview: tauri::Webview, shell: State<'_, Arc<host::Shell>>, sidecar: State<'_, Arc<Sidecar>>, message: Value) -> Result<(), String> {
    let url = webview.url().map_err(|error| error.to_string())?;
    if !shell.previews.contains(webview.label()) || !preview::is_local_page(&url) {
        eprintln!("[codexr-ide] Refused a preview message from {} ({url})", webview.label());
        return Err("Refused.".into());
    }
    sidecar.notify("preview.message", json!({ "webview": webview.label(), "url": url.as_str(), "message": message }));
    Ok(())
}

/// Set by `software_rendering_defaults` (and so taken out of the sidecar's environment).
const DMABUF_SWITCH: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// Whether this machine has a DRM render node WebKitGTK could share buffers through.
#[cfg(any(target_os = "linux", test))]
fn has_render_node(dri: &std::path::Path) -> bool {
    std::fs::read_dir(dri)
        .map(|entries| entries.flatten().any(|entry| entry.file_name().to_string_lossy().starts_with("renderD") && std::fs::File::open(entry.path()).is_ok()))
        .unwrap_or(false)
}

/// WebKitGTK's DMA-BUF renderer with no render node to share buffers through
/// (a VM, a container, software GL) falls back to copying every frame through
/// shared memory: there, each paint of the idle IDE cost about 25 ms of CPU and
/// the web process 200 MB more. Measured in the container (Xvfb, llvmpipe, no
/// /dev/dri), median of 4: idle CPU 11.0 % -> 1.6 %, PSS 683 -> 470 MB, WebGL
/// scenes unchanged (the R1 spike's A-Frame scene: 25-29 -> 32-33 FPS). With a
/// render node (a real GPU) nothing changes; an explicit setting always wins.
/// Returns whether it set the switch.
#[cfg(target_os = "linux")]
fn software_rendering_defaults() -> bool {
    if std::env::var_os(DMABUF_SWITCH).is_some() || has_render_node(std::path::Path::new("/dev/dri")) {
        return false;
    }
    // Before any thread starts: nothing else reads the environment yet.
    std::env::set_var(DMABUF_SWITCH, "1");
    eprintln!("[codexr-ide] No GPU render node: WebKitGTK's DMA-BUF renderer is off ({DMABUF_SWITCH}=1).");
    true
}

#[cfg(not(target_os = "linux"))]
fn software_rendering_defaults() -> bool {
    false
}

fn main() {
    let _ = STARTED.set(std::time::Instant::now());
    let set_dmabuf_switch = software_rendering_defaults();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let context = tauri::generate_context!();
    // R12 (#490): the source tree, or the resource folder of an installed IDE (install.rs).
    let layout = install::resolve(context.package_info());
    let out = layout.out.clone();
    let bridge = match std::fs::read_to_string(out.join("bridge").join("index.js")) {
        Ok(script) => script,
        Err(error) => {
            eprintln!("[codexr-ide] The bridge is missing ({}): run `npm run build` first. {error}", out.join("bridge").display());
            std::process::exit(1);
        }
    };
    // The scene view's bridge (#483); without it the scene still opens, it only cannot open files in the editor.
    let scene_bridge = std::fs::read_to_string(out.join("sceneBridge").join("index.js")).unwrap_or_else(|error| {
        eprintln!("[codexr-ide] The scene bridge is missing ({}): {error}", out.join("sceneBridge").display());
        String::new()
    });
    // A benchmark or smoke run may start while an IDE is open.
    let bench = args.iter().any(|arg| arg == "--codexr-bench");
    let smoke = args.iter().any(|arg| arg == smoke::SMOKE_FLAG);
    let single_instance = !bench && !smoke;
    let sidecar = Arc::new(Sidecar::new());
    let call_order = Arc::new(CallOrder::new());
    let shell = Arc::new(host::Shell::new(out.clone(), layout.install_root.clone(), bridge, scene_bridge));

    trace("main");
    let mut builder = tauri::Builder::default();
    if single_instance {
        let sidecar = sidecar.clone();
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, argv, _cwd| {
            // A window, not a webview window: with the scene view it holds two webviews (#483).
            if let Some(window) = app.get_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            sidecar.notify("app.secondInstance", json!({ "argv": argv }));
        }));
    }
    // Extensions' webviews (#484): their scheme on Linux and macOS; Windows serves them on loopback (webviews.rs).
    #[cfg(not(windows))]
    {
        let sidecar = sidecar.clone();
        builder = builder.register_asynchronous_uri_scheme_protocol(webviews::WEBVIEW_SCHEME, move |ctx, request, responder| {
            let sidecar = sidecar.clone();
            let label = ctx.webview_label().to_string();
            tauri::async_runtime::spawn(async move { responder.respond(webviews::serve(sidecar, label, request).await) });
        });
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        // #523: agent notifications while the window is in the background (notifications.rs).
        // #935: without the plugin's page script, which called a command no capability grants.
        .plugin(notifications::WithoutPageScript(tauri_plugin_notification::init()))
        .manage(sidecar.clone())
        .manage(call_order.clone())
        .manage(shell.clone())
        // #487: the application menu (menu.rs); clicks run in the sidecar or act on the focused window.
        .manage(menu::MenuState::default())
        .on_menu_event(|app, event| menu::on_event(app, &event))
        .register_asynchronous_uri_scheme_protocol(assets::APP_SCHEME, {
            let shell = shell.clone();
            move |_ctx, request, responder| {
                let shell = shell.clone();
                // Off the webview's thread: file reads.
                std::thread::spawn(move || responder.respond(assets::serve(&shell, &request)));
            }
        })
        .invoke_handler(tauri::generate_handler![codexr_ipc, codexr_events, codexr_log, codexr_scene, codexr_preview])
        .on_window_event({
            let sidecar = sidecar.clone();
            let shell = shell.clone();
            let call_order = call_order.clone();
            let close_guard = CloseGuard::default();
            move |window, event| {
                let label = window.label();
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        // The sidecar decides (unsaved editors, #14), unless it is gone.
                        // O31 (#534): a second click while a hung sidecar leaves the first unanswered closes anyway.
                        if sidecar.is_alive() && !shell.close_allowed(label) {
                            match close_guard.request(label, std::time::Instant::now(), sidecar.heard()) {
                                CloseDecision::Ask => {
                                    api.prevent_close();
                                    sidecar.notify("window.event", json!({ "window": label, "event": "close-requested" }));
                                }
                                CloseDecision::Wait => api.prevent_close(),
                                CloseDecision::Force => eprintln!("[codexr-ide] The sidecar did not answer the close request of {label}: closing it anyway."),
                            }
                        }
                    }
                    WindowEvent::Destroyed => {
                        sidecar.events.forget(label);
                        call_order.forget(label);
                        close_guard.forget(label);
                        menu::forget(window.app_handle(), label);
                        if let Some(native) = window.try_state::<Arc<Native>>() {
                            native.window_destroyed(label);
                        }
                        sidecar.notify("window.event", json!({ "window": label, "event": "destroyed" }));
                    }
                    WindowEvent::Focused(focused) => {
                        sidecar.notify("window.event", json!({ "window": label, "event": if *focused { "focus" } else { "blur" } }));
                    }
                    _ => {}
                }
            }
        })
        .setup({
            let sidecar = sidecar.clone();
            let shell = shell.clone();
            let layout = layout.clone();
            move |app| {
                trace("setup");
                // #523: a click on an agent notification focuses its window and opens the chat.
                notifications::init(app.handle(), sidecar.clone());
                // #485: the workspace and terminal channels, answered by the core (native.rs).
                let webview_only = if set_dmabuf_switch { vec![DMABUF_SWITCH] } else { Vec::new() };
                app.manage(Arc::new(Native::new(app.handle().clone(), webview_only, bench, smoke)));
                // #488: what the earlier builds left in the profile, moved once (before the sidecar
                // can ask about it); never in a benchmark or smoke run (the smoke
                // run checks it, #489).
                let migrate = !bench && !smoke;
                app.manage(Arc::new(migration::Migration::start(&native::user_data_dir(), migrate)));
                // The sidecar boots while the window's web processes start and the page
                // loads: its policy and its IPC answers are awaited, never failed (host.rs,
                // src/sidecar/index.ts).
                let cache_dir = app.path().app_cache_dir().ok();
                // The switch is the webview's alone: the sidecar's children (terminals) do not inherit it.
                let unset = if set_dmabuf_switch { vec![DMABUF_SWITCH] } else { Vec::new() };
                // #506: the sidecar's rotating log file lives in the platform's log folder.
                let log_dir = app.path().app_log_dir().ok();
                if let Err(error) = sidecar.start(app.handle().clone(), &layout, &args, cache_dir.as_deref(), log_dir.as_deref(), &unset) {
                    if bench || smoke {
                        return Err(error.into());
                    }
                    // An installed IDE has no terminal: the reason is shown, then the app ends (once its loop runs).
                    eprintln!("[codexr-ide] {error}");
                    let app = app.handle().clone();
                    std::thread::spawn(move || {
                        host::show_fatal(&app, &format!("The Code-XR IDE could not start.\n\n{error}"));
                        app.exit(1);
                    });
                    return Ok(());
                }
                let url = host::main_window_url(&locale::initial_locale(cache_dir.as_deref(), bench), bench, &host::bench_options(&args));
                eprintln!("[codexr-ide] Opening the main window on {url}");
                host::open_main_window(app.handle(), &shell, &sidecar, url)?;
                Ok(())
            }
        })
        .build(context)
        .expect("error while building the Code-XR IDE");
    trace("built");

    app.run(move |app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            // The last window closed: the sidecar runs its will-quit work
            // (terminals, agents, language servers) and asks to exit; it gets
            // three seconds.
            if code.is_none() && sidecar.is_alive() && !sidecar.is_exiting() {
                api.prevent_exit();
                sidecar.begin_exit();
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    app.exit(0);
                });
            }
        }
        RunEvent::Exit => {
            // #137: every pty dies with the app (on Windows ConPTY gets a moment to tear the shells down).
            if let Some(native) = app.try_state::<Arc<Native>>() {
                native.terminals.kill_all(std::time::Duration::from_secs(3));
            }
            sidecar.kill();
            // O22 (#524): and so does every command an agent ran that the sidecar did not stop.
            sidecar.kill_agent_processes();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_without_render_nodes_has_none() {
        let dir = std::env::temp_dir().join(format!("codexr-dri-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!has_render_node(&dir.join("missing")));
        std::fs::write(dir.join("card0"), "").unwrap();
        assert!(!has_render_node(&dir));
        std::fs::write(dir.join("renderD128"), "").unwrap();
        assert!(has_render_node(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
