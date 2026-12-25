//! The `window.codexr` channels the Rust core answers itself (#485): the
//! workspace's file operations, its watcher, search and the terminal. Every other
//! channel is still forwarded to the Node sidecar (main.rs `codexr_ipc`).
//! src/shared/nativeChannels.ts lists the same channels for the sidecar,
//! which then does not register them; a unit test there checks both lists
//! match.
//!
//! Shared state. The sidecar owns which folder each window has open (the
//! folder picker, the recent list, `--folder=`, Close Folder, and the
//! services that follow the folder: analyses, language servers, Git, the
//! extension host). It tells the core with `host.workspace.set { window,
//! root }`, a host request answered in order on the reader thread, so the
//! core's copy is set before the sidecar's answer that tells the renderer a
//! folder opened. The core opens its own `Workspace` from that root. The
//! other way, the core tells the sidecar what its services need to hear:
//! `workspace.fileSaved { window, path }` after a save and
//! `workspace.filesChanged { window, paths }` when the watcher reports (the
//! metrics of a measured file are taken again, #173/#178), and
//! `terminal.output` / `terminal.exit` for the terminals the sidecar started
//! (tasks, programs, agents' commands) through `host.terminal.spawn`.
//! The recent folders are the core's (recent.rs): the renderer reads them
//! here, the sidecar changes them with `host.recent.*` when it opens a folder.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

use crate::profiles::{split_args, Profile, ProfileRegistry, SettingsFile};
use crate::recent::RecentFolders;
use crate::search::Searches;
use crate::sidecar::Sidecar;
use crate::terminal::{dimension, terminal_environment, Event, Spawn, Terminals};
use crate::watcher::{folders_to_watch, WorkspaceWatcher};
use crate::workspace::{Workspace, COPY_LIMITS};

/// The channels of src/shared/api.ts `IPC_CHANNELS` the core answers.
pub const NATIVE_CHANNELS: &[&str] = &[
    "codexr:workspace:list-directory",
    "codexr:workspace:list-files",
    "codexr:workspace:read-file",
    "codexr:workspace:write-file",
    "codexr:workspace:set-watched",
    "codexr:workspace:create-entry",
    "codexr:workspace:rename",
    "codexr:workspace:copy-path",
    "codexr:workspace:read-image",
    "codexr:workspace:read-document",
    "codexr:workspace:trash",
    "codexr:workspace:copy-entry",
    "codexr:workspace:move-entry",
    "codexr:workspace:reveal-in-os",
    "codexr:workspace:search",
    "codexr:workspace:cancel-search",
    "codexr:workspace:replace-in-files",
    "codexr:workspace:recent-folders",
    "codexr:terminal:profiles",
    "codexr:terminal:set-default-profile",
    "codexr:terminal:add-custom-profile",
    "codexr:terminal:remove-custom-profile",
    "codexr:terminal:create",
    "codexr:terminal:input",
    "codexr:terminal:resize",
    "codexr:terminal:kill",
    "codexr:terminal:drawn",
];

const FILES_CHANGED_EVENT: &str = "codexr:workspace:files-changed";
const TERMINAL_DATA_EVENT: &str = "codexr:terminal:data";
const TERMINAL_EXIT_EVENT: &str = "codexr:terminal:exit";

pub fn is_native(channel: &str) -> bool {
    NATIVE_CHANNELS.contains(&channel)
}

struct Open {
    workspace: Arc<Workspace>,
    watcher: Option<Arc<WorkspaceWatcher>>,
}

pub struct Native {
    folders: Mutex<HashMap<String, Open>>,
    pub terminals: Arc<Terminals>,
    profiles: ProfileRegistry,
    searches: Arc<Searches>,
    pub recent: RecentFolders,
    /// Variables the core set for its webview only, kept out of terminals.
    unset: Vec<&'static str>,
    /// #499: the sidecar opened IPC (`host.ipc.open`): its services are up and the windows' folders set here.
    ipc: IpcGate,
}

/// #499: shut until the sidecar opens IPC; then open for good.
#[derive(Default)]
pub struct IpcGate {
    open: Mutex<bool>,
    opened: Condvar,
}

impl IpcGate {
    pub fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.opened.notify_all();
    }

    pub fn is_open(&self) -> bool {
        *self.open.lock().unwrap()
    }

    /// Returns once the gate is open, or after `timeout`; whether it is open.
    pub fn wait(&self, timeout: Duration) -> bool {
        let open = self.open.lock().unwrap();
        let (open, _) = self.opened.wait_timeout_while(open, timeout, |open| !*open).unwrap();
        *open
    }
}

/// How long a page's call to a native channel waits for the sidecar to open IPC (as its calls to the sidecar do).
const IPC_WAIT: Duration = Duration::from_secs(60);

/// The IDE's profile folder, as the sidecar computes it (tauriHost.ts `getPath('userData')`):
/// `CODEXR_USER_DATA`, else `<config dir>/code-xr-ide`.
pub fn user_data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("CODEXR_USER_DATA").filter(|dir| !dir.is_empty()) {
        return PathBuf::from(dir);
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default();
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Roaming"))
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").filter(|dir| !dir.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".config"))
    };
    base.join("code-xr-ide")
}

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

/// #507: the folder `label` has open becomes `root` (none: no folder). The new folder is opened
/// before the old one is let go, so one that cannot be opened keeps the window on the folder
/// (and watcher) it had; once it changes, the window's running search, over the old folder, stops.
fn switch_folder(folders: &Mutex<HashMap<String, Open>>, searches: &Searches, label: &str, root: Option<&str>) -> Result<(), String> {
    let opened = root.map(|root| Workspace::open(&PathBuf::from(root))).transpose()?;
    let _ = searches.cancel(label, &Value::Null);
    let mut folders = folders.lock().unwrap();
    match opened {
        Some(workspace) => folders.insert(label.to_string(), Open { workspace: Arc::new(workspace), watcher: None }),
        None => folders.remove(label),
    };
    Ok(())
}

/// Argument `index` of a call; a missing or `{"$undefined": true}` one is null (src/shared/jsonCodec.ts).
fn arg(args: &[Value], index: usize) -> &Value {
    static NULL: Value = Value::Null;
    match args.get(index) {
        Some(value) if value.get("$undefined").is_some() => &NULL,
        Some(value) => value,
        None => &NULL,
    }
}

impl Native {
    /// `bench`: a benchmark run records no recent folder. `smoke`: nor does a smoke run,
    /// whose terminal profiles are in memory too (#489).
    pub fn new(app: AppHandle, unset: Vec<&'static str>, bench: bool, smoke: bool) -> Self {
        let events = app.clone();
        let sink = Arc::new(move |owner: Option<&str>, notify: bool, event: Event| {
            let sidecar = events.state::<Arc<Sidecar>>();
            let (channel, payload, method) = match event {
                Event::Data { id, data } => (TERMINAL_DATA_EVENT, json!({ "id": id, "data": data }), "terminal.output"),
                Event::Exit { id, exit_code } => (TERMINAL_EXIT_EVENT, json!({ "id": id, "exitCode": exit_code }), "terminal.exit"),
            };
            // A closed window hears nothing (and nothing is queued for it).
            if let Some(owner) = owner.filter(|owner| events.get_webview(owner).is_some()) {
                sidecar.events.deliver(owner, json!({ "channel": channel, "payload": payload }));
            }
            if notify {
                sidecar.notify(method, payload);
            }
        });
        Self {
            folders: Mutex::new(HashMap::new()),
            terminals: Arc::new(Terminals::new(sink)),
            profiles: ProfileRegistry::new(SettingsFile::open((!smoke).then(|| user_data_dir().join("terminal-settings.json")))),
            searches: Arc::new(Searches::default()),
            recent: RecentFolders::open((!bench && !smoke).then(|| user_data_dir().join("recent-folders.json"))),
            unset,
            ipc: IpcGate::default(),
        }
    }

    /// #499: the sidecar's services are up (or the sidecar is gone): the native channels answer from now on.
    /// It comes after the `host.workspace.set` of the folder the window opened with (both run in order on the reader).
    pub fn open_ipc(&self) {
        self.ipc.open();
    }

    /// #506: whether the sidecar got as far as opening IPC (its start-up is over).
    pub fn ipc_is_open(&self) -> bool {
        self.ipc.is_open()
    }

    /// #499: waits (on a blocking thread) until the sidecar opened IPC. The page loads while the sidecar boots
    /// and can call before it is ready: a folder channel answered then said "No folder is open in this window"
    /// for the folder the window was opening. The sidecar's own channels wait for it the same way (tauriHost.ts).
    pub fn wait_for_ipc(&self) {
        if !self.ipc.wait(IPC_WAIT) {
            eprintln!("[codexr-ide] The sidecar has not opened IPC after {} s: answering the page anyway.", IPC_WAIT.as_secs());
        }
    }

    /// `host.workspace.set` from the sidecar: the folder a window has open now, or none.
    pub fn set_workspace(&self, label: &str, root: Option<&str>) -> Result<Value, String> {
        switch_folder(&self.folders, &self.searches, label, root)?;
        Ok(Value::Null)
    }

    /// A window is gone: its folder, its search and its terminals with it.
    pub fn window_destroyed(&self, label: &str) {
        let _ = self.searches.cancel(label, &Value::Null);
        self.folders.lock().unwrap().remove(label);
        self.terminals.kill_owned_by(label);
    }

    /// A page started loading in a window: a reloaded page has lost its terminals' views, so their shells would be orphans.
    pub fn page_started(&self, label: &str) {
        self.terminals.kill_owned_by(label);
    }

    fn workspace(&self, label: &str) -> Result<Arc<Workspace>, String> {
        self.folders.lock().unwrap().get(label).map(|open| open.workspace.clone()).ok_or_else(|| "No folder is open in this window.".to_string())
    }

    /// A native channel's call from the window `label`.
    pub fn handle(&self, app: &AppHandle, label: &str, channel: &str, args: &[Value]) -> Result<Value, String> {
        let a = |index: usize| arg(args, index);
        match channel {
            "codexr:workspace:list-directory" => self.workspace(label)?.list_directory(a(0)),
            "codexr:workspace:list-files" => {
                let (files, truncated) = self.workspace(label)?.list_files(crate::workspace::QUICK_OPEN_FILE_LIMIT);
                Ok(json!({ "files": files, "truncated": truncated }))
            }
            "codexr:workspace:read-file" => self.workspace(label)?.read_file(a(0)),
            "codexr:workspace:write-file" => {
                let result = self.workspace(label)?.write_file(a(0), a(1), a(2))?;
                // #173: a saved file is measured again for the Problems panel (the sidecar's metrics).
                app.state::<Arc<Sidecar>>().notify("workspace.fileSaved", json!({ "window": label, "path": a(0) }));
                Ok(result)
            }
            "codexr:workspace:set-watched" => self.set_watched(app, label, a(0)),
            "codexr:workspace:create-entry" => self.workspace(label)?.create_entry(a(0), a(1), a(2)),
            "codexr:workspace:rename" => self.workspace(label)?.rename(a(0), a(1)),
            "codexr:workspace:copy-path" => {
                let text = self.workspace(label)?.display_path(a(0), a(1).as_str().unwrap_or(""))?;
                app.clipboard().write_text(text).map_err(|error| error.to_string())?;
                Ok(Value::Null)
            }
            "codexr:workspace:read-image" => self.workspace(label)?.read_image(a(0)),
            "codexr:workspace:read-document" => self.workspace(label)?.read_document(a(0)),
            "codexr:workspace:trash" => {
                let path = self.workspace(label)?.trashable_path(a(0))?;
                trash::delete(&path).map_err(|error| error.to_string())?;
                Ok(Value::Null)
            }
            "codexr:workspace:copy-entry" => self.workspace(label)?.copy_entry(a(0), a(1), COPY_LIMITS),
            "codexr:workspace:move-entry" => self.workspace(label)?.move_entry(a(0), a(1), COPY_LIMITS),
            "codexr:workspace:reveal-in-os" => {
                let path = self.workspace(label)?.revealable_path(a(0))?;
                if let Err(error) = app.opener().reveal_item_in_dir(&path) {
                    eprintln!("[codexr-ide] Reveal failed: {error}");
                }
                Ok(Value::Null)
            }
            // #165: search runs in the background; its results arrive as events.
            "codexr:workspace:search" => {
                let workspace = self.workspace(label)?;
                let events = app.clone();
                let window = label.to_string();
                self.searches.start(label, workspace, a(0), a(1), move |channel, payload| {
                    if events.get_webview(&window).is_some() {
                        events.state::<Arc<Sidecar>>().events.deliver(&window, json!({ "channel": channel, "payload": payload }));
                    }
                });
                Ok(Value::Null)
            }
            "codexr:workspace:cancel-search" => self.searches.cancel(label, a(0)).map(|_| Value::Null),
            "codexr:workspace:replace-in-files" => crate::search::replace_in_files(&*self.workspace(label)?, a(0), a(1), a(2)),
            "codexr:workspace:recent-folders" => Ok(json!(self.recent.folders())),
            "codexr:terminal:profiles" => Ok(self.profiles.list()),
            "codexr:terminal:set-default-profile" => self.profiles.set_default(a(0)),
            "codexr:terminal:add-custom-profile" => self.add_custom_profile(app, label, a(0)),
            "codexr:terminal:remove-custom-profile" => self.profiles.remove_custom(a(0)),
            "codexr:terminal:create" => self.create_terminal(label, a(0), a(1), a(2), a(3)),
            "codexr:terminal:input" => self.terminals.input(Some(label), a(0), a(1)).map(|_| Value::Null),
            "codexr:terminal:drawn" => self.terminals.drawn(Some(label), a(0), a(1)).map(|_| Value::Null),
            "codexr:terminal:resize" => self.terminals.resize(Some(label), a(0), a(1), a(2)).map(|_| Value::Null),
            "codexr:terminal:kill" => {
                self.terminals.kill(Some(label), a(0));
                Ok(Value::Null)
            }
            _ => Err(format!("No handler registered for '{channel}'")),
        }
    }

    fn set_watched(&self, app: &AppHandle, label: &str, entries: &Value) -> Result<Value, String> {
        let folders = folders_to_watch(entries)?;
        let watcher = {
            let mut open = self.folders.lock().unwrap();
            let open = open.get_mut(label).ok_or("No folder is open in this window.")?;
            match &open.watcher {
                Some(watcher) => watcher.clone(),
                None => {
                    let app = app.clone();
                    let window = label.to_string();
                    let watcher = Arc::new(WorkspaceWatcher::new(open.workspace.root.clone(), open.workspace.real_root.clone(), move |paths: Vec<String>| {
                        let sidecar = app.state::<Arc<Sidecar>>();
                        if app.get_webview(&window).is_some() {
                            sidecar.events.deliver(&window, json!({ "channel": FILES_CHANGED_EVENT, "payload": paths }));
                        }
                        // #178: a measured file changed on disk (another program, a git checkout): its lenses are measured again.
                        sidecar.notify("workspace.filesChanged", json!({ "window": window, "paths": paths }));
                    }));
                    open.watcher = Some(watcher.clone());
                    watcher
                }
            }
        };
        watcher.set_folders(&folders);
        Ok(Value::Null)
    }

    fn create_terminal(&self, label: &str, profile_id: &Value, cols: &Value, rows: &Value, folder: &Value) -> Result<Value, String> {
        // #285: "Open in Integrated Terminal" names a workspace path; the cwd is its real path, checked inside the folder.
        let cwd = if folder.is_null() {
            self.folders.lock().unwrap().get(label).map(|open| open.workspace.root.clone()).unwrap_or_else(home_dir)
        } else {
            self.workspace(label)?.terminal_folder(folder)?
        };
        let (Some(cols), Some(rows)) = (dimension(cols), dimension(rows)) else {
            return Err("Invalid terminal size.".into());
        };
        // The per-window limit is checked and the place taken in one step by `Terminals::start` (#507).
        let profile = self.profiles.resolve(profile_id)?;
        self.start(Some(label), &profile, profile.args.clone(), None, cwd, cols, rows, false)
    }

    #[allow(clippy::too_many_arguments)]
    fn start(
        &self,
        owner: Option<&str>,
        profile: &Profile,
        args: Vec<String>,
        env: Option<Vec<(String, String)>>,
        cwd: PathBuf,
        cols: u16,
        rows: u16,
        notify: bool,
    ) -> Result<Value, String> {
        let env = env.unwrap_or_else(|| {
            terminal_environment(std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())), &self.unset)
        });
        let (id, pid) =
            self.terminals.start(Spawn { file: profile.path.clone(), args, cwd: cwd.clone(), env, cols, rows, owner: owner.map(str::to_string), notify })?;
        eprintln!("[codexr-ide] Terminal {id}: {} in {}", profile.name, cwd.display());
        Ok(json!({ "id": id, "pid": pid, "profile": profile.to_json(), "cwd": cwd.to_string_lossy() }))
    }

    /// The page's arguments are confirmed by the person in a dialog the page cannot answer.
    fn add_custom_profile(&self, app: &AppHandle, label: &str, args_text: &Value) -> Result<Value, String> {
        let text = args_text.as_str().filter(|text| text.encode_utf16().count() <= 8192).ok_or("Invalid arguments.")?;
        let args = split_args(text)?;
        let parent = app.get_webview(label).map(|webview| webview.window().label().to_string());
        let picked = crate::host::open_dialog(app, &json!({ "window": parent, "title": "Choose a shell executable" }))?;
        let Some(file) = picked.as_array().and_then(|list| list.first()).and_then(Value::as_str).map(str::to_string) else {
            return Ok(self.profiles.list());
        };
        let command_line = std::iter::once(file.as_str())
            .chain(args.iter().map(String::as_str))
            .map(|part| if part.is_empty() || part.chars().any(char::is_whitespace) { format!("\"{part}\"") } else { part.to_string() })
            .collect::<Vec<_>>()
            .join(" ");
        let answer = crate::host::message_dialog(
            app,
            &json!({ "window": parent, "kind": "question", "title": "Add terminal profile", "message": "Save this terminal profile?", "detail": format!("New terminals started from it will run:\n\n{command_line}"), "buttons": ["Save Profile", "Cancel"], "defaultId": 0, "cancelId": 1 }),
        )?;
        if answer.get("response").and_then(Value::as_u64) != Some(0) {
            return Ok(self.profiles.list());
        }
        eprintln!("[codexr-ide] Saved terminal profile {command_line}");
        self.profiles.add_custom(&file, args)
    }

    /// `host.terminal.*` from the sidecar: the terminals its services start (tasks, programs, agents' commands).
    pub fn sidecar_terminal(&self, op: &str, params: &Value) -> Result<Value, String> {
        let window = params.get("window").and_then(Value::as_str);
        match op {
            "terminal.defaultProfile" => Ok(self.profiles.resolve(&Value::Null)?.to_json()),
            "terminal.spawn" => {
                let file = params.get("file").and_then(Value::as_str).ok_or("missing file")?;
                let args: Vec<String> = params
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|list| list.iter().filter_map(|a| a.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                let env: Option<Vec<(String, String)>> = params
                    .get("env")
                    .and_then(Value::as_object)
                    .map(|env| env.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect());
                let cwd = params.get("cwd").and_then(Value::as_str).map(PathBuf::from).unwrap_or_else(home_dir);
                let (Some(cols), Some(rows)) = (dimension(params.get("cols").unwrap_or(&Value::Null)), dimension(params.get("rows").unwrap_or(&Value::Null)))
                else {
                    return Err("Invalid terminal size.".into());
                };
                let profile = params.get("profile").and_then(Profile::from_json).unwrap_or_else(|| Profile {
                    id: "program".into(),
                    name: file.into(),
                    path: file.into(),
                    args: args.clone(),
                    custom: true,
                });
                let profile = Profile { path: file.to_string(), ..profile };
                self.start(window, &profile, args, env, cwd, cols, rows, true)
            }
            "terminal.input" => {
                self.terminals.input(window, params.get("id").unwrap_or(&Value::Null), params.get("data").unwrap_or(&Value::Null)).map(|_| Value::Null)
            }
            "terminal.resize" => self
                .terminals
                .resize(
                    window,
                    params.get("id").unwrap_or(&Value::Null),
                    params.get("cols").unwrap_or(&Value::Null),
                    params.get("rows").unwrap_or(&Value::Null),
                )
                .map(|_| Value::Null),
            "terminal.kill" => {
                self.terminals.kill(window, params.get("id").unwrap_or(&Value::Null));
                Ok(Value::Null)
            }
            _ => Err(format!("Unknown host operation {op}.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ipc_gate_holds_calls_until_the_sidecar_opens_it() {
        let gate = Arc::new(IpcGate::default());
        assert!(!gate.wait(Duration::from_millis(10)), "shut at first: the wait times out");
        let opener = gate.clone();
        let started = std::time::Instant::now();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            opener.open();
        });
        assert!(gate.wait(Duration::from_secs(10)), "opened by the sidecar");
        assert!(started.elapsed() < Duration::from_secs(5), "released when opened, not at the timeout");
        thread.join().unwrap();
        assert!(gate.wait(Duration::from_millis(0)), "open for good");
    }

    #[test]
    fn a_folder_that_fails_to_open_keeps_the_previous_one_and_a_switch_stops_the_search() {
        use crate::workspace::tests::Scratch;
        let first = Scratch::new("native-first");
        let second = Scratch::new("native-second");
        first.write("a.txt", "needle\n");
        let folders = Mutex::new(HashMap::new());
        let searches = Arc::new(Searches::default());
        let root = |dir: &Scratch| dir.0.to_string_lossy().into_owned();
        let current = |folders: &Mutex<HashMap<String, Open>>| folders.lock().unwrap().get("w").map(|open| open.workspace.root.clone());
        switch_folder(&folders, &searches, "w", Some(&root(&first))).unwrap();

        let missing = first.0.join("missing").to_string_lossy().into_owned();
        assert!(switch_folder(&folders, &searches, "w", Some(&missing)).is_err());
        assert_eq!(current(&folders), Some(first.0.clone()), "still on the folder it had");

        // The search's events wait until released, so it is still running when the folder changes.
        let (release, released) = std::sync::mpsc::channel::<()>();
        let released = Mutex::new(released);
        let workspace = folders.lock().unwrap().get("w").unwrap().workspace.clone();
        let query = json!({ "pattern": "needle", "isRegex": false, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" });
        searches.start("w", workspace, &json!(1), &query, move |_, _| {
            let _ = released.lock().unwrap().recv_timeout(Duration::from_secs(10));
        });
        assert!(searches.is_running("w"));
        switch_folder(&folders, &searches, "w", Some(&root(&second))).unwrap();
        assert!(!searches.is_running("w"), "the search over the old folder is stopped");
        assert_eq!(current(&folders), Some(second.0.clone()));
        drop(release);

        switch_folder(&folders, &searches, "w", None).unwrap();
        assert_eq!(current(&folders), None);
    }
}
