//! The smoke run on Tauri (R11 #489): `--codexr-smoke` starts the IDE on a
//! folder, the sidecar drives the real window from inside its page (the probes
//! of src/main/smoke.ts, run through `host.webview.eval`), and prints one
//! result line. What this core adds:
//!
//! - `host.webview.eval {window, script}`: runs the sidecar's wrapper script
//!   (src/shared/webviewEval.ts) in an app page; its answer comes back through
//!   the page's bridge. Only an app page, never a scene view or an extension's
//!   webview frame (frames are not reachable from here).
//! - `host.stdout.line {line}`: the result line on this process's stdout,
//!   written and flushed before the answer, so the line is out before the
//!   sidecar asks to exit (the stderr copy of `CODEXR_` lines in sidecar.rs
//!   races the exit).
//! - `host.smoke.native {messageBox}`: what only this core can see (R9, R10):
//!   the application menu's top-level items, a message box request parsed as
//!   `dialog.message` would parse it and whether the OS dialog is available
//!   (without drawing one, which would block the run), and the migration
//!   marker, which a smoke run must neither read nor write. Refused outside a
//!   smoke run.
//! - `CODEXR_SMOKE_KEYRING=hang` (#498): a smoke run whose keyring never
//!   answers, as a hung Secret Service would; the probes must pass all the same
//!   (`node scripts/smoke.mjs --hung-keyring`). Ignored outside a smoke run.

use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};

use crate::assets;
use crate::message_box::{self, MessageBox};
use crate::migration::{Migration, MARKER_FILE};

pub const SMOKE_FLAG: &str = "--codexr-smoke";

/// Whether this process is a smoke run.
pub fn is_smoke_run() -> bool {
    std::env::args().any(|arg| arg == SMOKE_FLAG)
}

/// #498: the variable that gives a smoke run a keyring that never answers.
pub const HUNG_KEYRING_ENV: &str = "CODEXR_SMOKE_KEYRING";
/// How many keyring calls the hook is holding.
static KEYRING_HELD: AtomicUsize = AtomicUsize::new(0);

fn keyring_hangs(smoke: bool, setting: Option<&str>) -> bool {
    smoke && setting == Some("hang")
}

/// Called before every keyring access: in a smoke run with `CODEXR_SMOKE_KEYRING=hang`, never
/// returns, as a Secret Service that does not answer would not (D-Bus gives up after 25 s; this
/// never does). Each host request runs on a thread of its own, so only that request waits.
pub fn hold_if_keyring_hangs() {
    if !keyring_hangs(is_smoke_run(), std::env::var(HUNG_KEYRING_ENV).ok().as_deref()) {
        return;
    }
    KEYRING_HELD.fetch_add(1, Ordering::SeqCst);
    eprintln!("[codexr-ide] Smoke run: the keyring does not answer ({HUNG_KEYRING_ENV}=hang).");
    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}

/// Where a smoke run's app pages keep their storage on Windows (#489), instead of WebView2's
/// InPrivate mode. With the InPrivate profile the page kept `prefers-color-scheme` on the OS's
/// Light although tao's ThemeChanged and the core both set the profile's PreferredColorScheme to
/// Dark without an error, so the theme picker's Dark preview never showed (Edge's InPrivate windows
/// have been reported to ignore the browser theme the same way). Inferred, not seen: theme.rs's
/// report says what the profile read back if it still fails. A folder of the run's own, new for
/// every run, gives the same empty start: inside the scratch profile the harnesses pass
/// (CODEXR_USER_DATA, which they delete), else a new folder in the temp directory.
#[cfg(windows)]
pub fn webview_data_dir() -> std::path::PathBuf {
    use std::sync::OnceLock;
    static DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let unique = format!(
            "codexr-smoke-webview-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0)
        );
        match std::env::var_os("CODEXR_USER_DATA").filter(|dir| !dir.is_empty()) {
            Some(profile) => std::path::PathBuf::from(profile).join(unique),
            None => std::env::temp_dir().join(unique),
        }
    })
    .clone()
}

/// The result lines a harness reads (`CODEXR_SMOKE_RESULT`, `CODEXR_VSIX_RESULT`, ...): one line, the prefix, bounded.
pub fn is_result_line(line: &str) -> bool {
    line.starts_with("CODEXR_") && !line.contains('\n') && !line.contains('\r') && line.len() <= 4 * 1024 * 1024
}

/// `host.stdout.line`.
pub fn write_result_line(params: &Value) -> Result<Value, String> {
    let line = params.get("line").and_then(Value::as_str).ok_or("missing line")?;
    if !is_result_line(line) {
        return Err("Not a result line.".into());
    }
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}").and_then(|()| out.flush()).map_err(|error| error.to_string())?;
    Ok(Value::Null)
}

/// Whether a script may be run in the webview `label` showing `url`: an app page, not a scene view.
pub fn may_evaluate(label: &str, url: &Url) -> bool {
    !label.starts_with("scene-") && assets::is_app_url(url)
}

/// `host.webview.eval`.
pub fn evaluate(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let label = params.get("window").and_then(Value::as_str).ok_or("missing window")?;
    let script = params.get("script").and_then(Value::as_str).ok_or("missing script")?;
    let webview = app.get_webview(label).ok_or_else(|| format!("no webview {label}"))?;
    let url = webview.url().map_err(|error| error.to_string())?;
    if !may_evaluate(label, &url) {
        return Err(format!("Refused to run a script in {label} ({url}): not an app page."));
    }
    webview.eval(script).map_err(|error| error.to_string())?;
    Ok(Value::Null)
}

/// The top-level items of the application menu, by their text (empty when none is set).
fn menu_items(app: &AppHandle) -> Vec<String> {
    let Some(menu) = app.menu() else { return Vec::new() };
    menu.items().map(|items| items.iter().filter_map(|item| item.as_submenu().and_then(|submenu| submenu.text().ok())).collect()).unwrap_or_default()
}

/// The message box part of the probe: the request as `dialog.message` parses it.
pub fn message_box_probe(request: &Value, native_ready: bool) -> Value {
    match MessageBox::from_params(request) {
        Ok(spec) => json!({
            "buttons": spec.buttons,
            "defaultId": spec.default_id,
            "cancelId": spec.cancel_id,
            "checkbox": spec.checkbox,
            "nativeReady": native_ready,
        }),
        Err(error) => json!({ "error": error, "nativeReady": native_ready }),
    }
}

/// `host.smoke.native`.
pub fn native_probe(app: &AppHandle, params: &Value) -> Result<Value, String> {
    if !is_smoke_run() {
        return Err("Only in a smoke run.".into());
    }
    let marker = app.try_state::<std::sync::Arc<Migration>>().map(|migration| migration.get()).unwrap_or(Value::Null);
    let pending_script = app.try_state::<std::sync::Arc<Migration>>().is_some_and(|migration| migration.main_window_script().is_some());
    let marker_written = crate::native::user_data_dir().join(MARKER_FILE).exists();
    Ok(json!({
        "menu": menu_items(app),
        "messageBox": message_box_probe(params.get("messageBox").unwrap_or(&Value::Null), message_box::native_ready()),
        "migration": { "marker": marker, "markerWritten": marker_written, "localStorageScript": pending_script },
        // #489: what the core did for each theme the page asked for, and what the webviews read now.
        "theme": crate::theme::report(app),
        // #498: the keyring calls held unanswered (`CODEXR_SMOKE_KEYRING=hang`).
        "keyring": { "held": KEYRING_HELD.load(Ordering::SeqCst) },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_result_lines_reach_stdout() {
        assert!(is_result_line("CODEXR_SMOKE_RESULT {\"ok\":true}"));
        assert!(is_result_line("CODEXR_VSIX_RESULT {}"));
        assert!(!is_result_line("{\"jsonrpc\":\"2.0\"}"), "the protocol never");
        assert!(!is_result_line("CODEXR_SMOKE_RESULT {}\n{\"jsonrpc\":\"2.0\"}"), "one line only");
        assert!(!is_result_line("CODEXR_X\r"));
        assert!(write_result_line(&json!({ "line": "hello" })).is_err());
        assert!(write_result_line(&json!({})).is_err());
    }

    #[test]
    fn the_hung_keyring_is_a_smoke_run_setting_only() {
        assert!(keyring_hangs(true, Some("hang")));
        assert!(!keyring_hangs(false, Some("hang")), "never outside a smoke run");
        assert!(!keyring_hangs(true, None));
        assert!(!keyring_hangs(true, Some("1")));
        // Not a smoke run (the test binary's arguments): returns at once.
        hold_if_keyring_hangs();
    }

    #[test]
    fn scripts_run_in_app_pages_only() {
        let app_page: Url = if cfg!(windows) { "http://codexr.localhost/index.html" } else { "codexr://app/index.html" }.parse().unwrap();
        assert!(may_evaluate("main", &app_page));
        assert!(may_evaluate("window-2", &app_page));
        assert!(!may_evaluate("scene-1", &app_page), "never a scene view");
        assert!(!may_evaluate("main", &"https://example.com/".parse().unwrap()), "never a page that is not the app's");
        assert!(!may_evaluate("main", &"http://127.0.0.1:3000/".parse().unwrap()));
    }

    #[test]
    fn the_message_box_probe_parses_as_the_dialog_would() {
        let probe = message_box_probe(
            &json!({ "type": "question", "message": "Pick", "buttons": ["Alpha", "Beta", "Gamma", "Cancel"], "defaultId": 0, "cancelId": 3 }),
            true,
        );
        assert_eq!(probe["buttons"], json!(["Alpha", "Beta", "Gamma", "Cancel"]));
        assert_eq!(probe["cancelId"], json!(3));
        assert_eq!(probe["defaultId"], json!(0));
        assert_eq!(probe["nativeReady"], json!(true));
        let broken = message_box_probe(&json!({ "buttons": ["A"] }), false);
        assert!(broken.get("error").is_some());
    }
}
