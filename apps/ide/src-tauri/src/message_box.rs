//! Electron's `dialog.showMessageBox` on Tauri (#487): any number of buttons,
//! the default and cancel buttons, and the checkbox, drawn by the same native
//! dialog Electron uses on each OS.
//!
//! plugin-dialog (rfd) stops at three buttons with fixed roles (Ok / Ok-Cancel
//! / Yes-No-Cancel), reorders them by platform convention and has no checkbox,
//! so the index it answers is not always the button's place in the list. The
//! IDE asks for more than three (an extension's `showInformationMessage` with
//! items, the screen picker, the extension host's crash dialog), so this is a
//! port of Electron's own message boxes instead:
//!
//! - Linux: a `GtkMessageDialog` (Electron's message_box_gtk.cc), one button
//!   per label in order, response id = index.
//! - Windows: `TaskDialogIndirect` (Electron's message_box_win.cc with `noLink`),
//!   push buttons in order, the checkbox as the verification text.
//! - macOS: an `NSAlert` (Electron's message_box_mac.mm), buttons in order,
//!   Return on the default button and Escape on the cancel button, the checkbox
//!   as the suppression button.
//!
//! Every path answers `{ response, checkboxChecked }` with `response` the
//! index in `buttons`: closing the dialog (Escape, the window's close button)
//! answers `cancelId`, as Electron does.

use serde_json::{json, Value};
use tauri::{AppHandle, Window};

/// The icon of the dialog, Electron's `type`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    None,
    Info,
    Warning,
    Error,
    Question,
}

/// What the sidecar asked for (src/sidecar/tauriHost.ts `dialog.showMessageBox`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageBox {
    pub kind: Kind,
    pub title: String,
    pub message: String,
    pub detail: Option<String>,
    /// Never empty: an empty list is Electron's single "OK".
    pub buttons: Vec<String>,
    /// The button Return presses, if any.
    pub default_id: Option<usize>,
    /// What closing the dialog answers (always a valid index).
    pub cancel_id: usize,
    pub checkbox: Option<String>,
    pub checked: bool,
}

/// What the person did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Answer {
    pub response: usize,
    pub checked: bool,
}

impl Answer {
    pub fn to_json(self) -> Value {
        json!({ "response": self.response, "checkboxChecked": self.checked })
    }
}

fn index(params: &Value, key: &str) -> Option<usize> {
    params.get(key).and_then(Value::as_i64).and_then(|value| usize::try_from(value).ok())
}

impl MessageBox {
    /// Reads the request; `cancelId` and `defaultId` outside the buttons fall back as Electron's do.
    pub fn from_params(params: &Value) -> Result<Self, String> {
        let message = params.get("message").and_then(Value::as_str).ok_or("missing message")?.to_string();
        let mut buttons: Vec<String> = params.get("buttons").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
        if buttons.is_empty() {
            buttons.push("OK".into());
        }
        let in_range = |value: Option<usize>| value.filter(|value| *value < buttons.len());
        let kind = match params.get("kind").and_then(Value::as_str) {
            Some("info") => Kind::Info,
            Some("warning") => Kind::Warning,
            Some("error") => Kind::Error,
            Some("question") => Kind::Question,
            _ => Kind::None,
        };
        Ok(Self {
            kind,
            title: params.get("title").and_then(Value::as_str).unwrap_or("Code-XR").to_string(),
            message,
            detail: params.get("detail").and_then(Value::as_str).filter(|detail| !detail.is_empty()).map(str::to_string),
            default_id: in_range(index(params, "defaultId")),
            cancel_id: in_range(index(params, "cancelId")).unwrap_or(0),
            checkbox: params.get("checkboxLabel").and_then(Value::as_str).filter(|label| !label.is_empty()).map(str::to_string),
            checked: params.get("checkboxChecked").and_then(Value::as_bool).unwrap_or(false),
            buttons,
        })
    }

    /// The index a native result maps to: a button's own, or `cancelId` when the dialog was closed.
    pub fn response_of(&self, pressed: Option<usize>) -> usize {
        pressed.filter(|index| *index < self.buttons.len()).unwrap_or(self.cancel_id)
    }
}

/// Whether this OS's dialog can be drawn here, without drawing one (the smoke run, #489):
/// GTK is initialized (Linux), comctl32 v6 gives `TaskDialogIndirect` (Windows), AppKit is
/// linked (macOS).
pub fn native_ready() -> bool {
    platform::ready()
}

/// Shows the message box over `parent` (or on its own) and waits for the answer.
/// Called off the main thread (the sidecar's request threads); the dialog runs on it.
pub fn show(app: &AppHandle, parent: Option<Window>, spec: MessageBox) -> Result<Answer, String> {
    let (send, receive) = std::sync::mpsc::channel::<Answer>();
    let fallback = Answer { response: spec.cancel_id, checked: spec.checked };
    app.run_on_main_thread(move || platform::show(parent, spec, send)).map_err(|error| error.to_string())?;
    // The dialog is modal and may stay open for as long as the person likes.
    Ok(receive.recv().unwrap_or(fallback))
}

#[cfg(target_os = "linux")]
mod platform {
    use std::sync::mpsc::Sender;

    use gtk::prelude::*;
    use tauri::Window;

    use super::{Answer, Kind, MessageBox};

    /// GTK reads `_` as a mnemonic marker in button labels: a literal one is doubled.
    fn button_label(label: &str) -> String {
        label.replace('_', "__")
    }

    pub fn ready() -> bool {
        gtk::is_initialized()
    }

    pub fn show(parent: Option<Window>, spec: MessageBox, answer: Sender<Answer>) {
        let kind = match spec.kind {
            Kind::None => gtk::MessageType::Other,
            Kind::Info => gtk::MessageType::Info,
            Kind::Warning => gtk::MessageType::Warning,
            Kind::Error => gtk::MessageType::Error,
            Kind::Question => gtk::MessageType::Question,
        };
        let parent = parent.and_then(|window| window.gtk_window().ok());
        let dialog = gtk::MessageDialog::new(parent.as_ref(), gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT, kind, gtk::ButtonsType::None, &spec.message);
        dialog.set_title(&spec.title);
        if let Some(detail) = &spec.detail {
            dialog.set_secondary_text(Some(detail));
        }
        for (index, label) in spec.buttons.iter().enumerate() {
            dialog.add_button(&button_label(label), gtk::ResponseType::Other(index as u16));
        }
        if let Some(default) = spec.default_id {
            dialog.set_default_response(gtk::ResponseType::Other(default as u16));
        }
        let checkbox = spec.checkbox.as_ref().map(|label| {
            let check = gtk::CheckButton::with_label(label);
            check.set_active(spec.checked);
            if let Ok(area) = dialog.message_area().downcast::<gtk::Box>() {
                area.pack_start(&check, false, false, 0);
            }
            check.show();
            check
        });
        let spec_for_answer = spec.clone();
        dialog.connect_response(move |dialog, response| {
            let pressed = match response {
                gtk::ResponseType::Other(index) => Some(index as usize),
                _ => None,
            };
            let checked = checkbox.as_ref().map(|check| check.is_active()).unwrap_or(spec_for_answer.checked);
            let _ = answer.send(Answer { response: spec_for_answer.response_of(pressed), checked });
            dialog.close();
        });
        dialog.show();
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn underscores_stay_literal() {
            assert_eq!(super::button_label("my_file.py"), "my__file.py");
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::sync::mpsc::Sender;

    use tauri::Window;
    use windows_sys::core::{BOOL, HRESULT, PCWSTR};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows_sys::Win32::UI::Controls::{
        TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION, TDF_SIZE_TO_CONTENT, TDF_VERIFICATION_FLAG_CHECKED, TD_ERROR_ICON, TD_INFORMATION_ICON, TD_WARNING_ICON,
    };

    use super::{Answer, Kind, MessageBox};

    /// Button ids start here, as in Electron (IDCANCEL is 2, so no button can be read as Cancel).
    const ID_START: i32 = 100;

    type TaskDialogIndirectFn = unsafe extern "system" fn(*const TASKDIALOGCONFIG, *mut i32, *mut i32, *mut BOOL) -> HRESULT;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// TaskDialogIndirect, looked up at run time: it is in comctl32 version 6 only, which the
    /// app's manifest (tauri-build) selects; a static import would stop a binary without that
    /// manifest (the test harness) from loading at all.
    fn task_dialog_indirect() -> Option<TaskDialogIndirectFn> {
        let library = wide("comctl32.dll");
        // SAFETY: plain Win32 calls with NUL-terminated strings; the symbol has this signature.
        unsafe {
            let module = LoadLibraryW(library.as_ptr());
            if module.is_null() {
                return None;
            }
            GetProcAddress(module, c"TaskDialogIndirect".as_ptr().cast()).map(|symbol| std::mem::transmute::<_, TaskDialogIndirectFn>(symbol))
        }
    }

    pub fn ready() -> bool {
        task_dialog_indirect().is_some()
    }

    pub fn show(parent: Option<Window>, spec: MessageBox, answer: Sender<Answer>) {
        let fallback = Answer { response: spec.cancel_id, checked: spec.checked };
        let Some(task_dialog) = task_dialog_indirect() else {
            eprintln!("[codexr-ide] TaskDialogIndirect is not available: the message box answered its cancel button.");
            let _ = answer.send(fallback);
            return;
        };
        let owner: HWND = parent.and_then(|window| window.hwnd().ok()).map(|hwnd| hwnd.0 as HWND).unwrap_or(std::ptr::null_mut());
        let title = wide(&spec.title);
        let message = wide(&spec.message);
        let detail = spec.detail.as_deref().map(wide);
        let labels: Vec<Vec<u16>> = spec.buttons.iter().map(|label| wide(label)).collect();
        let buttons: Vec<TASKDIALOG_BUTTON> = labels.iter().enumerate().map(|(index, label)| TASKDIALOG_BUTTON { nButtonID: ID_START + index as i32, pszButtonText: label.as_ptr() }).collect();
        let checkbox = spec.checkbox.as_deref().map(wide);
        let mut config = TASKDIALOGCONFIG { cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32, hwndParent: owner, ..Default::default() };
        // Electron allows Escape and the close button whenever there is a cancel button, which there always is here.
        config.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT;
        if spec.checked {
            config.dwFlags |= TDF_VERIFICATION_FLAG_CHECKED;
        }
        config.pszWindowTitle = title.as_ptr();
        config.pszMainInstruction = message.as_ptr();
        config.pszContent = detail.as_ref().map(|detail| detail.as_ptr()).unwrap_or(std::ptr::null());
        config.cButtons = buttons.len() as u32;
        config.pButtons = buttons.as_ptr();
        config.nDefaultButton = spec.default_id.map(|index| ID_START + index as i32).unwrap_or(0);
        config.pszVerificationText = checkbox.as_ref().map(|label| label.as_ptr()).unwrap_or(std::ptr::null());
        let icon: PCWSTR = match spec.kind {
            Kind::Info | Kind::Question => TD_INFORMATION_ICON,
            Kind::Warning => TD_WARNING_ICON,
            Kind::Error => TD_ERROR_ICON,
            Kind::None => std::ptr::null(),
        };
        config.Anonymous1.pszMainIcon = icon;
        let mut pressed: i32 = 0;
        let mut checked: BOOL = 0;
        // SAFETY: every pointer in `config` points into a buffer that outlives the call.
        let result = unsafe { task_dialog(&config, &mut pressed, std::ptr::null_mut(), &mut checked) };
        if result < 0 {
            eprintln!("[codexr-ide] TaskDialogIndirect failed ({result:#x}): the message box answered its cancel button.");
            let _ = answer.send(fallback);
            return;
        }
        let index = usize::try_from(pressed - ID_START).ok();
        let _ = answer.send(Answer { response: spec.response_of(index), checked: checked != 0 });
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::sync::mpsc::Sender;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSAlertStyle, NSControlStateValueOff, NSControlStateValueOn};
    use objc2_foundation::NSString;
    use tauri::Window;

    use super::{Answer, Kind, MessageBox};

    /// NSAlert is AppKit's, which the app links: nothing to look up.
    pub fn ready() -> bool {
        true
    }

    pub fn show(_parent: Option<Window>, spec: MessageBox, answer: Sender<Answer>) {
        let fallback = Answer { response: spec.cancel_id, checked: spec.checked };
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = answer.send(fallback);
            return;
        };
        let alert = NSAlert::new(mtm);
        alert.setMessageText(&NSString::from_str(&spec.message));
        if let Some(detail) = &spec.detail {
            alert.setInformativeText(&NSString::from_str(detail));
        }
        alert.setAlertStyle(match spec.kind {
            Kind::Warning => NSAlertStyle::Warning,
            Kind::Error => NSAlertStyle::Critical,
            _ => NSAlertStyle::Informational,
        });
        for (index, label) in spec.buttons.iter().enumerate() {
            let button = alert.addButtonWithTitle(&NSString::from_str(label));
            // As Electron: Return presses the default button, Escape the cancel one, and no other
            // (NSAlert gives the first button Return and a "Cancel" button Escape on its own).
            let key = if Some(index) == spec.default_id {
                "\r"
            } else if index == spec.cancel_id {
                "\u{1b}"
            } else {
                ""
            };
            button.setKeyEquivalent(&NSString::from_str(key));
        }
        if let Some(label) = &spec.checkbox {
            alert.setShowsSuppressionButton(true);
            if let Some(check) = alert.suppressionButton() {
                check.setTitle(&NSString::from_str(label));
                check.setState(if spec.checked { NSControlStateValueOn } else { NSControlStateValueOff });
            }
        }
        // App-modal (Electron uses a sheet when given a parent window; a sheet would need the
        // answer through a completion block, while the sidecar waits on this request anyway).
        let pressed = alert.runModal() - NSAlertFirstButtonReturn;
        let checked = alert.suppressionButton().map(|check| check.state() == NSControlStateValueOn).unwrap_or(spec.checked);
        let _ = answer.send(Answer { response: spec.response_of(usize::try_from(pressed).ok()), checked });
    }
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
mod platform {
    use std::sync::mpsc::Sender;

    use tauri::Window;

    use super::{Answer, MessageBox};

    pub fn ready() -> bool {
        false
    }

    pub fn show(_parent: Option<Window>, spec: MessageBox, answer: Sender<Answer>) {
        let _ = answer.send(Answer { response: spec.cancel_id, checked: spec.checked });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_option() {
        let spec = MessageBox::from_params(&json!({
            "kind": "question", "title": "T", "message": "M", "detail": "D",
            "buttons": ["a", "b", "c", "d", "e"], "defaultId": 3, "cancelId": 4,
            "checkboxLabel": "Remember", "checkboxChecked": true,
        }))
        .unwrap();
        assert_eq!(spec.kind, Kind::Question);
        assert_eq!(spec.buttons.len(), 5);
        assert_eq!(spec.default_id, Some(3));
        assert_eq!(spec.cancel_id, 4);
        assert_eq!(spec.checkbox.as_deref(), Some("Remember"));
        assert!(spec.checked);
    }

    #[test]
    fn no_buttons_is_one_ok_and_bad_ids_fall_back() {
        let spec = MessageBox::from_params(&json!({ "message": "M", "buttons": [], "defaultId": 7, "cancelId": -1, "detail": "" })).unwrap();
        assert_eq!(spec.buttons, vec!["OK".to_string()]);
        assert_eq!(spec.default_id, None);
        assert_eq!(spec.cancel_id, 0);
        assert_eq!(spec.detail, None);
        assert_eq!(spec.kind, Kind::None);
        assert!(MessageBox::from_params(&json!({ "buttons": ["a"] })).is_err());
    }

    #[test]
    fn a_closed_dialog_answers_cancel_id() {
        let spec = MessageBox::from_params(&json!({ "message": "M", "buttons": ["a", "b", "c", "d"], "cancelId": 2 })).unwrap();
        assert_eq!(spec.response_of(Some(3)), 3);
        assert_eq!(spec.response_of(None), 2);
        assert_eq!(spec.response_of(Some(9)), 2);
        assert_eq!(Answer { response: 1, checked: true }.to_json(), json!({ "response": 1, "checkboxChecked": true }));
    }
}
