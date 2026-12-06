//! The application menu (#487): `host.menu.set {items, about}`
//! from the sidecar (src/sidecar/menuModel.ts) is drawn with `tauri::menu`
//! (muda): a menu bar on every window on Linux and Windows, and the
//! application menu on macOS.
//!
//! Items with a click run it in the sidecar: their id (`js:<n>`) goes back as
//! `menu.click {id, window}`. Roles are acted on here, on the focused window:
//!
//! - the clipboard roles are the OS's own items (muda's predefined ones: GTK
//!   edit commands on the focused WebKitGTK view, the keys on Windows,
//!   NSResponder actions on macOS);
//! - Undo and Redo too, except on Linux, where muda's predefined items listen
//!   for Ctrl+Z / Ctrl+Shift+Z before the page does (GTK runs menu keys
//!   first), which would take the keys from the editor's and the terminal's
//!   own handlers. There they are plain items running the editing command;
//! - zoom, full screen, reload, developer tools and minimize act on the
//!   window or webview here (zoom in steps of half a
//!   level, a level being a factor of 1.2);
//! - Close and Quit go back to the sidecar (`role:close`, `role:quit`), where
//!   the windows' close handlers ask about unsaved editors.
//!
//! The role accelerators are the usual desktop defaults, except that keys a page uses
//! are not listened for on Linux and Windows (Minimize's Ctrl+M is Monaco's
//! "Tab moves focus"), for the reason above.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tauri::menu::{AboutMetadata, CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Wry};

use crate::sidecar::Sidecar;

/// Each webview's zoom level (the factor is 1.2^level).
#[derive(Default)]
pub struct MenuState {
    zoom: Mutex<HashMap<String, f64>>,
}

/// The zoom level range of the roles (a factor of about 0.23 to 5.16).
const ZOOM_MIN: f64 = -8.0;
const ZOOM_MAX: f64 = 9.0;

pub fn zoom_factor(level: f64) -> f64 {
    1.2_f64.powf(level)
}

pub fn next_zoom(level: f64, role: &str) -> f64 {
    match role {
        "zoomIn" => (level + 0.5).min(ZOOM_MAX),
        "zoomOut" => (level - 0.5).max(ZOOM_MIN),
        _ => 0.0,
    }
}

/// An accelerator of the IDE's keybindings (`CmdOrCtrl+Shift+P`) as muda reads it: `Plus` is the `=` key (muda has no `Plus`),
/// `Return` is `Enter`. None when muda would refuse it (the item then shows no key).
pub fn accelerator(key: &str) -> Option<String> {
    if key.trim().is_empty() {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    // A trailing `+` key reads as an empty last part: "Ctrl++".
    let (body, plus_key) = match key.strip_suffix("++") {
        Some(body) => (body, true),
        None => (key, false),
    };
    for part in body.split('+') {
        parts.push(match part {
            "Plus" => "Equal".to_string(),
            "Return" => "Enter".to_string(),
            other => other.to_string(),
        });
    }
    if plus_key {
        parts.push("Equal".into());
    }
    let text = parts.join("+");
    text.parse::<muda::accelerator::Accelerator>().ok().map(|_| text)
}

/// The default accelerator for a role on this OS, minus the keys a page uses (see above).
pub fn role_accelerator(role: &str, os: &str) -> Option<&'static str> {
    let mac = os == "macos";
    match role {
        "minimize" if mac => Some("CmdOrCtrl+M"),
        "close" => Some("CmdOrCtrl+W"),
        "quit" if os != "windows" => Some("CmdOrCtrl+Q"),
        "reload" => Some("CmdOrCtrl+R"),
        "toggleDevTools" => Some(if mac { "Alt+Cmd+I" } else { "Ctrl+Shift+I" }),
        "resetZoom" => Some("CmdOrCtrl+0"),
        "zoomIn" => Some("CmdOrCtrl+Plus"),
        "zoomOut" => Some("CmdOrCtrl+-"),
        "togglefullscreen" => Some(if mac { "Ctrl+Cmd+F" } else { "F11" }),
        _ => None,
    }
}

/// The English label for a role, when the template gives none.
pub fn role_label(role: &str) -> &'static str {
    match role {
        "undo" => "Undo",
        "redo" => "Redo",
        "cut" => "Cut",
        "copy" => "Copy",
        "paste" => "Paste",
        "pasteAndMatchStyle" => "Paste and Match Style",
        "delete" => "Delete",
        "selectAll" => "Select All",
        "minimize" => "Minimize",
        "close" => "Close Window",
        "quit" => "Quit",
        "reload" => "Reload",
        "toggleDevTools" => "Toggle Developer Tools",
        "resetZoom" => "Actual Size",
        "zoomIn" => "Zoom In",
        "zoomOut" => "Zoom Out",
        "togglefullscreen" => "Toggle Full Screen",
        "startSpeaking" => "Start Speaking",
        "stopSpeaking" => "Stop Speaking",
        "windowMenu" => "Window",
        "help" => "Help",
        _ => "",
    }
}

const OS: &str = std::env::consts::OS;

fn text<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node.get(key).and_then(Value::as_str)
}

fn flag(node: &Value, key: &str, fallback: bool) -> bool {
    node.get(key).and_then(Value::as_bool).unwrap_or(fallback)
}

/// One built item, kept alive until the menu holds it.
enum Built {
    Item(MenuItem<Wry>),
    Check(CheckMenuItem<Wry>),
    Predefined(PredefinedMenuItem<Wry>),
    Sub(Submenu<Wry>),
}

impl Built {
    fn as_item(&self) -> &dyn IsMenuItem<Wry> {
        match self {
            Built::Item(item) => item,
            Built::Check(item) => item,
            Built::Predefined(item) => item,
            Built::Sub(item) => item,
        }
    }
}

fn err(error: tauri::Error) -> String {
    error.to_string()
}

fn plain(app: &AppHandle, id: &str, label: &str, enabled: bool, accel: Option<&str>) -> Result<Built, String> {
    let accel = accel.and_then(accelerator);
    MenuItem::with_id(app, id, label, enabled, accel.as_deref()).map(Built::Item).map_err(err)
}

/// A role item, or None for a role this OS has no item for (Speech outside macOS).
fn role_item(app: &AppHandle, role: &str, label: Option<&str>, accel: Option<&str>, enabled: bool) -> Result<Option<Built>, String> {
    let label_text = label.unwrap_or_else(|| role_label(role));
    let shown = Some(label_text);
    let pre = |item: tauri::Result<PredefinedMenuItem<Wry>>| item.map(|item| Some(Built::Predefined(item))).map_err(err);
    let id = format!("role:{role}");
    let accel = accel.or_else(|| role_accelerator(role, OS));
    match role {
        "copy" => pre(PredefinedMenuItem::copy(app, shown)),
        "cut" => pre(PredefinedMenuItem::cut(app, shown)),
        "paste" => pre(PredefinedMenuItem::paste(app, shown)),
        "selectAll" => pre(PredefinedMenuItem::select_all(app, shown)),
        "undo" if OS != "linux" => pre(PredefinedMenuItem::undo(app, shown)),
        "redo" if OS != "linux" => pre(PredefinedMenuItem::redo(app, shown)),
        "pasteAndMatchStyle" if OS == "macos" => pre(PredefinedMenuItem::paste_and_match_style(app, shown)),
        "delete" if OS == "macos" => pre(PredefinedMenuItem::delete(app, shown)),
        "startSpeaking" if OS == "macos" => pre(PredefinedMenuItem::start_speaking(app, shown)),
        "stopSpeaking" if OS == "macos" => pre(PredefinedMenuItem::stop_speaking(app, shown)),
        "togglefullscreen" if OS == "macos" => pre(PredefinedMenuItem::fullscreen(app, shown)),
        "startSpeaking" | "stopSpeaking" => Ok(None),
        // Undo, Redo (Linux), Delete, Paste and Match Style (not macOS) and the window and webview roles.
        _ => plain(app, &id, label_text, enabled, accel).map(Some),
    }
}

fn about_metadata(about: &Value) -> AboutMetadata<'static> {
    let owned = |key: &str| text(about, key).map(str::to_string);
    let authors: Vec<String> =
        about.get("authors").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
    AboutMetadata {
        name: owned("name"),
        version: owned("version"),
        copyright: owned("copyright"),
        credits: owned("credits"),
        comments: owned("credits"),
        website: owned("website"),
        authors: (!authors.is_empty()).then_some(authors),
        ..Default::default()
    }
}

fn build_items(app: &AppHandle, nodes: &[Value], about: &Value) -> Result<Vec<Built>, String> {
    let mut built = Vec::new();
    for node in nodes {
        let enabled = flag(node, "enabled", true);
        match text(node, "type") {
            Some("separator") => built.push(Built::Predefined(PredefinedMenuItem::separator(app).map_err(err)?)),
            Some("normal") => {
                built.push(plain(app, text(node, "id").ok_or("menu item without id")?, text(node, "label").unwrap_or(""), enabled, text(node, "accelerator"))?)
            }
            Some("checkbox") => {
                let accel = text(node, "accelerator").and_then(accelerator);
                let item = CheckMenuItem::with_id(
                    app,
                    text(node, "id").ok_or("menu item without id")?,
                    text(node, "label").unwrap_or(""),
                    enabled,
                    flag(node, "checked", false),
                    accel.as_deref(),
                )
                .map_err(err)?;
                built.push(Built::Check(item));
            }
            Some("role") => {
                if let Some(item) = role_item(app, text(node, "role").unwrap_or(""), text(node, "label"), text(node, "accelerator"), enabled)? {
                    built.push(item);
                }
            }
            Some("submenu") => built.push(Built::Sub(build_submenu(app, node, about)?)),
            other => return Err(format!("unknown menu item type {other:?}")),
        }
    }
    Ok(built)
}

fn build_submenu(app: &AppHandle, node: &Value, about: &Value) -> Result<Submenu<Wry>, String> {
    let role = text(node, "role");
    let label = text(node, "label").filter(|label| !label.is_empty());
    let enabled = flag(node, "enabled", true);
    let children: Vec<Value> = node.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut built = build_items(app, &children, about)?;
    let mut name = label.unwrap_or_else(|| role.map(role_label).unwrap_or("")).to_string();
    match role {
        // The macOS application menu: About, Services, Hide..., Quit (through the sidecar).
        Some("appMenu") => {
            name = text(about, "name").unwrap_or("Code-XR").to_string();
            let sep = || PredefinedMenuItem::separator(app).map(Built::Predefined).map_err(err);
            built = vec![
                Built::Predefined(PredefinedMenuItem::about(app, None, Some(about_metadata(about))).map_err(err)?),
                sep()?,
                Built::Predefined(PredefinedMenuItem::services(app, None).map_err(err)?),
                sep()?,
                Built::Predefined(PredefinedMenuItem::hide(app, None).map_err(err)?),
                Built::Predefined(PredefinedMenuItem::hide_others(app, None).map_err(err)?),
                Built::Predefined(PredefinedMenuItem::show_all(app, None).map_err(err)?),
                sep()?,
                plain(app, "role:quit", &format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?,
            ];
        }
        // The macOS Window menu: Minimize, Zoom, Bring All to Front.
        Some("windowMenu") if children.is_empty() => {
            built = vec![
                Built::Predefined(PredefinedMenuItem::minimize(app, None).map_err(err)?),
                Built::Predefined(PredefinedMenuItem::maximize(app, Some("Zoom")).map_err(err)?),
                Built::Predefined(PredefinedMenuItem::separator(app).map_err(err)?),
                Built::Predefined(PredefinedMenuItem::bring_all_to_front(app, None).map_err(err)?),
            ];
        }
        _ => {}
    }
    let refs: Vec<&dyn IsMenuItem<Wry>> = built.iter().map(Built::as_item).collect();
    let submenu = Submenu::with_items(app, name, enabled, &refs).map_err(err)?;
    #[cfg(target_os = "macos")]
    match role {
        Some("windowMenu") => submenu.set_as_windows_menu_for_nsapp().map_err(err)?,
        Some("help") => submenu.set_as_help_menu_for_nsapp().map_err(err)?,
        _ => {}
    }
    Ok(submenu)
}

/// `host.menu.set`: replaces the application menu (an empty list removes it).
pub fn set(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let nodes: Vec<Value> = params.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    if nodes.is_empty() {
        app.remove_menu().map_err(err)?;
        return Ok(Value::Null);
    }
    let about = params.get("about").cloned().unwrap_or(Value::Null);
    let built = build_items(app, &nodes, &about)?;
    let refs: Vec<&dyn IsMenuItem<Wry>> = built.iter().map(Built::as_item).collect();
    let menu = Menu::with_items(app, &refs).map_err(err)?;
    app.set_menu(menu).map_err(err)?;
    Ok(Value::Null)
}

/// The window the menu acts on: the focused one, else the main window.
fn focused_window(app: &AppHandle) -> Option<tauri::Window> {
    app.windows().into_values().find(|window| window.is_focused().unwrap_or(false)).or_else(|| app.get_window(crate::host::MAIN_WINDOW))
}

/// A click in the menu (Builder::on_menu_event).
pub fn on_event(app: &AppHandle, event: &MenuEvent) {
    let id = event.id().as_ref();
    let Some(window) = focused_window(app) else {
        return;
    };
    let label = window.label().to_string();
    if id.starts_with("js:") || id == "role:close" || id == "role:quit" {
        if let Some(sidecar) = app.try_state::<Arc<Sidecar>>() {
            sidecar.notify("menu.click", serde_json::json!({ "id": id, "window": label }));
        }
        return;
    }
    let Some(role) = id.strip_prefix("role:") else {
        return;
    };
    // The app's page is the webview labelled as its window (the scene view beside it is not).
    let webview = app.get_webview(&label);
    match role {
        "minimize" => {
            let _ = window.minimize();
        }
        "togglefullscreen" => {
            let full = window.is_fullscreen().unwrap_or(false);
            let _ = window.set_fullscreen(!full);
        }
        "reload" => {
            if let Some(webview) = webview {
                let _ = webview.reload();
            }
        }
        "toggleDevTools" => {
            #[cfg(debug_assertions)]
            if let Some(webview) = webview {
                if webview.is_devtools_open() {
                    webview.close_devtools();
                } else {
                    webview.open_devtools();
                }
            }
            #[cfg(not(debug_assertions))]
            eprintln!("[codexr-ide] Developer tools are not in this build.");
        }
        "resetZoom" | "zoomIn" | "zoomOut" => {
            let Some(webview) = webview else { return };
            let state = app.state::<MenuState>();
            let mut zoom = state.zoom.lock().unwrap();
            let level = next_zoom(zoom.get(&label).copied().unwrap_or(0.0), role);
            zoom.insert(label, level);
            let _ = webview.set_zoom(zoom_factor(level));
        }
        // Linux's Undo and Redo, and Delete / Paste and Match Style off macOS: the editing command in the page.
        "undo" | "redo" | "delete" | "pasteAndMatchStyle" => {
            let command = match role {
                "pasteAndMatchStyle" => "paste",
                other => other,
            };
            if let Some(webview) = webview {
                let _ = webview.eval(format!("document.execCommand({command:?})"));
            }
        }
        _ => {}
    }
}

/// The zoom factor of a window's page (1 unless View > Zoom changed it).
pub fn zoom_factor_of(app: &AppHandle, label: &str) -> f64 {
    let level = app.try_state::<MenuState>().and_then(|state| state.zoom.lock().unwrap().get(label).copied()).unwrap_or(0.0);
    zoom_factor(level)
}

/// A window's zoom is forgotten with its page.
pub fn forget(app: &AppHandle, label: &str) {
    if let Some(state) = app.try_state::<MenuState>() {
        state.zoom.lock().unwrap().remove(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keybinding_accelerators_read_as_muda_accelerators() {
        assert_eq!(accelerator("CmdOrCtrl+Shift+P").as_deref(), Some("CmdOrCtrl+Shift+P"));
        assert_eq!(accelerator("CmdOrCtrl+Plus").as_deref(), Some("CmdOrCtrl+Equal"));
        assert_eq!(accelerator("Ctrl++").as_deref(), Some("Ctrl+Equal"));
        assert_eq!(accelerator("Ctrl+`").as_deref(), Some("Ctrl+`"));
        assert_eq!(accelerator("Ctrl+Shift+`").as_deref(), Some("Ctrl+Shift+`"));
        assert_eq!(accelerator("CmdOrCtrl+,").as_deref(), Some("CmdOrCtrl+,"));
        assert_eq!(accelerator("CmdOrCtrl+/").as_deref(), Some("CmdOrCtrl+/"));
        assert_eq!(accelerator("Super+K").as_deref(), Some("Super+K"));
        assert_eq!(accelerator("Alt+Z").as_deref(), Some("Alt+Z"));
        assert_eq!(accelerator("F1").as_deref(), Some("F1"));
        assert_eq!(accelerator("Ctrl+F4").as_deref(), Some("Ctrl+F4"));
        assert_eq!(accelerator(""), None);
        assert_eq!(accelerator("Ctrl+NoSuchKey"), None);
    }

    #[test]
    fn every_default_role_accelerator_parses() {
        for os in ["linux", "windows", "macos"] {
            for role in ["minimize", "close", "quit", "reload", "toggleDevTools", "resetZoom", "zoomIn", "zoomOut", "togglefullscreen"] {
                if let Some(key) = role_accelerator(role, os) {
                    assert!(accelerator(key).is_some(), "{role} on {os}: {key}");
                }
            }
        }
        // Keys a page uses are left to it off macOS; Windows has no Quit key (Alt+F4 closes).
        assert_eq!(role_accelerator("minimize", "linux"), None);
        assert_eq!(role_accelerator("quit", "windows"), None);
        assert_eq!(role_accelerator("togglefullscreen", "linux"), Some("F11"));
    }

    #[test]
    fn zoom_moves_in_half_levels_within_its_range() {
        assert_eq!(next_zoom(0.0, "zoomIn"), 0.5);
        assert_eq!(next_zoom(0.5, "zoomOut"), 0.0);
        assert_eq!(next_zoom(3.0, "resetZoom"), 0.0);
        assert_eq!(next_zoom(9.0, "zoomIn"), 9.0);
        assert_eq!(next_zoom(-8.0, "zoomOut"), -8.0);
        assert!((zoom_factor(1.0) - 1.2).abs() < 1e-9);
        assert_eq!(zoom_factor(0.0), 1.0);
    }

    #[test]
    fn every_role_of_the_template_has_a_label() {
        for role in [
            "undo",
            "redo",
            "cut",
            "copy",
            "paste",
            "pasteAndMatchStyle",
            "delete",
            "selectAll",
            "minimize",
            "close",
            "quit",
            "reload",
            "toggleDevTools",
            "resetZoom",
            "zoomIn",
            "zoomOut",
            "togglefullscreen",
            "startSpeaking",
            "stopSpeaking",
            "windowMenu",
            "help",
        ] {
            assert!(!role_label(role).is_empty(), "{role}");
        }
    }
}
