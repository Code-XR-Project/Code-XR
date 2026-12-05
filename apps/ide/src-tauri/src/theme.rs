//! The colour theme (`host.theme.set`, #171): one switch for the whole IDE, since every page
//! follows `prefers-color-scheme`. The window's theme (tao) is what WebKitGTK and WKWebView
//! report to their pages; WebView2 takes it from the webview's profile instead, so on Windows the
//! core also sets the profile's PreferredColorScheme on every webview (#489).
//!
//! Each change is recorded, with what every webview's profile reads back on Windows, so a smoke
//! run whose page did not follow can say what the core did (`host.smoke.native`'s `theme`).

use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Theme};

/// The last changes, oldest first (a smoke run makes a handful).
static APPLIED: Mutex<Vec<Value>> = Mutex::new(Vec::new());
const KEPT: usize = 16;

fn name(theme: Option<Theme>) -> &'static str {
    match theme {
        Some(Theme::Dark) => "dark",
        Some(Theme::Light) => "light",
        _ => "system",
    }
}

/// Applies `theme` (None: follow the OS) and answers whether the main window is now dark.
pub fn set(app: &AppHandle, theme: Option<Theme>) -> Value {
    app.set_theme(theme);
    #[cfg(windows)]
    let webviews = webview2::apply(app, Some(theme));
    #[cfg(not(windows))]
    let webviews = Value::Null;
    let window = app.get_window("main").and_then(|window| window.theme().ok());
    let mut applied = APPLIED.lock().unwrap();
    if applied.len() == KEPT {
        applied.remove(0);
    }
    applied.push(json!({ "set": name(theme), "window": window.map(|theme| name(Some(theme))), "webviews": webviews }));
    window.map(|theme| Value::Bool(theme == Theme::Dark)).unwrap_or(Value::Null)
}

/// What the core did and what the webviews read now: the smoke run's report.
pub fn report(app: &AppHandle) -> Value {
    #[cfg(windows)]
    let now = webview2::apply(app, None);
    #[cfg(not(windows))]
    let now = Value::Null;
    let window = app.get_window("main").and_then(|window| window.theme().ok());
    json!({ "applied": APPLIED.lock().unwrap().clone(), "window": window.map(|theme| name(Some(theme))), "webviews": now })
}

#[cfg(windows)]
mod webview2 {
    use std::sync::mpsc;
    use std::time::Duration;

    use serde_json::{json, Value};
    use tauri::{AppHandle, Manager, Theme};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
    };
    use windows_core::{Interface, BOOL};

    fn scheme_name(scheme: COREWEBVIEW2_PREFERRED_COLOR_SCHEME) -> String {
        match scheme {
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO => "auto".into(),
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT => "light".into(),
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK => "dark".into(),
            other => format!("unknown ({})", other.0),
        }
    }

    /// Sets the profile's colour scheme of every webview (`Some`), or only reads it (`None`), and
    /// reports per webview: InPrivate or not, the setter's error, and the scheme read back.
    /// Runs in call order on the main thread (`with_webview` queues there behind tao's own
    /// ThemeChanged handling of `set_theme`, which maps "system" to an explicit Light or Dark).
    pub fn apply(app: &AppHandle, theme: Option<Option<Theme>>) -> Value {
        let scheme = theme.map(|theme| match theme {
            Some(Theme::Dark) => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
            Some(Theme::Light) => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
            _ => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
        });
        let mut waiting = Vec::new();
        for webview in app.webviews().into_values() {
            let label = webview.label().to_string();
            let (sender, receiver) = mpsc::channel();
            let queued = webview.with_webview(move |platform| {
                // SAFETY: COM calls on the webview's own (main) thread, where with_webview runs them.
                let _ = sender.send(unsafe { profile_scheme(&platform.controller(), scheme) });
            });
            waiting.push((label, queued.err().map(|error| error.to_string()), receiver));
        }
        let reports: Vec<Value> = waiting
            .into_iter()
            .map(|(label, error, receiver)| {
                let mut report = match error {
                    Some(error) => json!({ "error": format!("with_webview: {error}") }),
                    None => receiver.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|_| json!({ "error": "with_webview did not run within 5 s" })),
                };
                report["webview"] = Value::String(label);
                if let Some(error) = report.get("error").and_then(Value::as_str) {
                    eprintln!("[codexr-ide] Colour scheme of the page: {error}");
                }
                report
            })
            .collect();
        Value::Array(reports)
    }

    unsafe fn profile_scheme(controller: &ICoreWebView2Controller, scheme: Option<COREWEBVIEW2_PREFERRED_COLOR_SCHEME>) -> Value {
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => return json!({ "error": format!("CoreWebView2: {error}") }),
        };
        let core = match core.cast::<ICoreWebView2_13>() {
            Ok(core) => core,
            Err(error) => return json!({ "error": format!("no ICoreWebView2_13 (runtime too old?): {error}") }),
        };
        let profile = match unsafe { core.Profile() } {
            Ok(profile) => profile,
            Err(error) => return json!({ "error": format!("Profile: {error}") }),
        };
        let mut in_private = BOOL(0);
        let in_private = unsafe { profile.IsInPrivateModeEnabled(&mut in_private) }.ok().map(|()| in_private.as_bool());
        let set = scheme.map(|scheme| match unsafe { profile.SetPreferredColorScheme(scheme) } {
            Ok(()) => Value::String(scheme_name(scheme)),
            Err(error) => Value::String(format!("failed: {error}")),
        });
        let mut now = COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO;
        let read = match unsafe { profile.PreferredColorScheme(&mut now) } {
            Ok(()) => scheme_name(now),
            Err(error) => format!("unreadable: {error}"),
        };
        json!({ "inPrivate": in_private, "set": set, "reads": read })
    }
}
