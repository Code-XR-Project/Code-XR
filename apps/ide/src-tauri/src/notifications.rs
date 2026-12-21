//! System notifications for the agent chats (#523): when an agent finishes, fails or asks
//! for an approval while the IDE window is in the background, the sidecar asks for a
//! notification (`host.notification.show`), shown with tauri-plugin-notification, and for
//! approvals the window also requests the person's attention (taskbar flash on Windows,
//! Dock bounce on macOS, the urgency hint on Linux).
//!
//! The page never reaches the plugin: the app capability grants none of its commands, so
//! the only way in is `window.codexr` (renderer) -> IPC -> sidecar (which checks the window
//! is not focused) -> here.
//!
//! A click on the notification (`tap`, as far as the platform reports it: Windows only
//! while the toast is on screen, not from the Action Center; Linux when the notification
//! server supports actions) focuses the window and tells the sidecar which chat to open
//! (`notification.click`).
//!
//! Platform notes: on Windows the toast carries the app's AppUserModelID (`identifier` in
//! tauri.conf.json, `org.codexr.ide`), which the installer registers with the Start menu
//! shortcut; a build run from `target\debug` or `target\release` shows its toasts as
//! PowerShell's instead (the plugin's dev fallback), and a build elsewhere that is not
//! installed may have them dropped by Windows. On macOS a dev build (`tauri dev`) shows them
//! as Terminal's.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, UserAttentionType};
use tauri_plugin_notification::NotificationExt;

use crate::sidecar::Sidecar;

/// The longest title and body shown; the sidecar already bounds them, this is the core's own guard.
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 1000;
const MAX_CHAT_ID: usize = 200;

static NEXT_ID: AtomicI32 = AtomicI32::new(1);

/// `text` cut to `max` characters (never inside a character), with an ellipsis when cut.
pub fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut clipped: String = text.chars().take(max.saturating_sub(1)).collect();
    clipped.push('\u{2026}');
    clipped
}

/// The window and chat a click on one of our notifications leads to, from its `extra`
/// fields; None for any other action or a notification that is not ours.
pub fn click_target(action_id: &str, extra: &HashMap<String, Value>) -> Option<(String, Option<String>)> {
    if action_id != "tap" {
        return None;
    }
    let window = extra.get("window").and_then(Value::as_str)?.to_string();
    let chat = extra.get("chat").and_then(Value::as_str).map(str::to_string);
    Some((window, chat))
}

/// `host.notification.show { window, title, body, chat?, attention? }`.
pub fn show(app: &AppHandle, params: &Value) -> Result<Value, String> {
    let label = params.get("window").and_then(Value::as_str).ok_or("missing window")?;
    let window = app.get_window(label).ok_or_else(|| format!("no window {label}"))?;
    let title = params.get("title").and_then(Value::as_str).ok_or("missing title")?;
    let body = params.get("body").and_then(Value::as_str).unwrap_or("");
    let chat = params.get("chat").and_then(Value::as_str).filter(|chat| chat.chars().count() <= MAX_CHAT_ID);
    let attention = params.get("attention").and_then(Value::as_bool).unwrap_or(false);

    let mut builder = app
        .notification()
        .builder()
        .id(NEXT_ID.fetch_add(1, Ordering::Relaxed))
        .title(clip(title, MAX_TITLE))
        .body(clip(body, MAX_BODY))
        .extra("window", label);
    if let Some(chat) = chat {
        builder = builder.extra("chat", chat);
    }
    builder.show().map_err(|error| error.to_string())?;
    if attention {
        // Best effort: not every window manager honours it.
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    }
    Ok(Value::Null)
}

/// Registers, once at start-up, what a click on a notification does (notifications shown
/// before a handler exists report no clicks).
pub fn init(app: &AppHandle, sidecar: Arc<Sidecar>) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |performed| {
        let Some(notification) = performed.notification() else {
            return;
        };
        let Some((label, chat)) = click_target(performed.action_id(), notification.extra()) else {
            return;
        };
        if let Some(window) = handle.get_window(&label) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        sidecar.notify("notification.click", json!({ "window": label, "chat": chat }));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_keeps_short_text_and_cuts_on_characters() {
        assert_eq!(clip("Agent finished", 20), "Agent finished");
        assert_eq!(clip("abcdef", 4), "abc\u{2026}");
        // Never inside a multi-byte character.
        assert_eq!(clip("ñññññ", 3), "ññ\u{2026}");
    }

    #[test]
    fn only_a_tap_on_our_notification_leads_somewhere() {
        let mut extra = HashMap::new();
        extra.insert("window".to_string(), json!("main"));
        extra.insert("chat".to_string(), json!("chat-1"));
        assert_eq!(click_target("tap", &extra), Some(("main".to_string(), Some("chat-1".to_string()))));
        assert_eq!(click_target("dismiss", &extra), None);
        extra.remove("chat");
        assert_eq!(click_target("tap", &extra), Some(("main".to_string(), None)));
        assert_eq!(click_target("tap", &HashMap::new()), None);
    }
}

/// tauri-plugin-notification without its page script (#935).
///
/// The plugin injects a script into every page that replaces `window.Notification` and, on
/// load, calls `plugin:notification|is_permission_granted` with no `catch`. No capability
/// grants that command (the page never reaches the plugin, see the top of this file), so
/// every page load logged an unhandled rejection "not allowed by ACL". The core shows the
/// notifications from Rust and needs none of that script: this wrapper keeps the plugin's
/// state, commands and hooks and only drops the script.
pub struct WithoutPageScript<R: tauri::Runtime>(pub tauri::plugin::TauriPlugin<R>);

impl<R: tauri::Runtime> tauri::plugin::Plugin<R> for WithoutPageScript<R> {
    fn name(&self) -> &'static str {
        self.0.name()
    }
    fn initialize(&mut self, app: &AppHandle<R>, config: Value) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }
    // The default `initialization_script_2` wraps this one, so it is None too.
    fn initialization_script(&self) -> Option<String> {
        None
    }
    fn window_created(&mut self, window: tauri::Window<R>) {
        self.0.window_created(window)
    }
    fn webview_created(&mut self, webview: tauri::Webview<R>) {
        self.0.webview_created(webview)
    }
    fn on_navigation(&mut self, webview: &tauri::Webview<R>, url: &tauri::Url) -> bool {
        self.0.on_navigation(webview, url)
    }
    fn on_page_load(&mut self, webview: &tauri::Webview<R>, payload: &tauri::webview::PageLoadPayload<'_>) {
        self.0.on_page_load(webview, payload)
    }
    fn on_event(&mut self, app: &AppHandle<R>, event: &tauri::RunEvent) {
        self.0.on_event(app, event)
    }
    fn extend_api(&mut self, invoke: tauri::ipc::Invoke<R>) -> bool {
        self.0.extend_api(invoke)
    }
}

#[cfg(test)]
mod page_script_tests {
    use super::WithoutPageScript;
    use tauri::plugin::Plugin;

    #[test]
    fn the_notification_plugin_injects_no_page_script() {
        let plugin = WithoutPageScript::<tauri::Wry>(tauri_plugin_notification::init());
        assert_eq!(plugin.name(), "notification");
        assert!(plugin.initialization_script().is_none());
        assert!(plugin.initialization_script_2().is_none());
        // The plugin itself does carry one: the wrapper is what removes it.
        assert!(tauri_plugin_notification::init::<tauri::Wry>().initialization_script().is_some());
    }
}
