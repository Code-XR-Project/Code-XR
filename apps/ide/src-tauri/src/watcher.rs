//! Watches what a window shows (#14, served in Rust since #485): the folders
//! expanded in the explorer and the folders that hold its open files, the
//! port of src/main/workspace/watcher.ts on `notify`. One non-recursive
//! watch per folder, so a large project costs only what is on screen, and
//! watching the folder rather than the file survives editors that save by
//! rename. Changes are reported as workspace paths, batched over 150 ms: the
//! entry that changed and the folder whose listing it belongs to.

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;

use crate::workspace::{child_path, is_excluded, is_inside, parse_workspace_str, Result};

pub const DELAY: Duration = Duration::from_millis(150);
const MAX_WATCHED_ENTRIES: usize = 10_000;

/// The folders to watch for a set of open entries (`WatchedEntry[]` from the renderer): each folder, and each file's parent.
pub fn folders_to_watch(entries: &Value) -> Result<Vec<String>> {
    let list = entries.as_array().filter(|list| list.len() <= MAX_WATCHED_ENTRIES).ok_or("Watched entries must be an array of at most 10000 items.")?;
    let mut parsed = Vec::with_capacity(list.len());
    for entry in list {
        let path = entry.get("path").and_then(Value::as_str);
        let kind = entry.get("kind").and_then(Value::as_str);
        match (path, kind) {
            (Some(path), Some(kind @ ("file" | "directory"))) => parsed.push((path, kind)),
            _ => return Err("Each watched entry needs a path and a kind.".into()),
        }
    }
    let mut folders = BTreeSet::new();
    for (path, kind) in parsed {
        let segments = parse_workspace_str(path)?;
        let folder = if kind == "directory" { segments.join("/") } else { segments[..segments.len().saturating_sub(1)].join("/") };
        folders.insert(folder);
    }
    Ok(folders.into_iter().collect())
}

type OnChange = Arc<dyn Fn(Vec<String>) + Send + Sync>;

struct State {
    /// Workspace folder -> its real path, for the folders watched now.
    folders: HashMap<String, PathBuf>,
    pending: BTreeSet<String>,
    scheduled: bool,
}

pub struct WorkspaceWatcher {
    root: PathBuf,
    real_root: PathBuf,
    state: Arc<Mutex<State>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

impl WorkspaceWatcher {
    pub fn new(root: PathBuf, real_root: PathBuf, on_change: impl Fn(Vec<String>) + Send + Sync + 'static) -> Self {
        let state = Arc::new(Mutex::new(State { folders: HashMap::new(), pending: BTreeSet::new(), scheduled: false }));
        let on_change: OnChange = Arc::new(on_change);
        let events = state.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let paths = match event {
                // Opening or reading an entry is not a change (fs.watch never reports it); a listing
                // of a watched folder opens it, so reporting it would relist the folder forever.
                Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
                Ok(event) if is_folder_metadata(&event.kind, &event.paths) => return,
                Ok(event) => event.paths,
                Err(error) => error.paths,
            };
            record(&events, &on_change, &paths);
        });
        if let Err(error) = &watcher {
            eprintln!("[codexr-ide] The file watcher could not start: {error}");
        }
        Self { root, real_root, state, watcher: Mutex::new(watcher.ok()) }
    }

    /// Replaces the watched folders (workspace paths; `''` is the root).
    pub fn set_folders(&self, folders: &[String]) {
        let mut guard = self.watcher.lock().unwrap();
        let Some(watcher) = guard.as_mut() else { return };
        let mut state = self.state.lock().unwrap();
        let stale: Vec<(String, PathBuf)> = state.folders.iter().filter(|(folder, _)| !folders.contains(folder)).map(|(f, p)| (f.clone(), p.clone())).collect();
        for (folder, real) in stale {
            state.folders.remove(&folder);
            if !state.folders.values().any(|other| other == &real) {
                let _ = watcher.unwatch(&real);
            }
        }
        for folder in folders {
            if state.folders.contains_key(folder) {
                continue;
            }
            let Ok(segments) = parse_workspace_str(folder) else { continue };
            let absolute = segments.iter().fold(self.root.clone(), |path, segment| path.join(segment));
            // Gone, or not a folder, or its real path leaves the workspace: nothing to watch.
            let Ok(real) = std::fs::canonicalize(&absolute) else { continue };
            if !is_inside(&self.real_root, &real) || !real.is_dir() {
                continue;
            }
            // Two workspace folders behind one real folder (a symlink inside) share its watch.
            let shared = state.folders.values().any(|other| other == &real);
            if !shared && watcher.watch(&real, RecursiveMode::NonRecursive).is_err() {
                continue;
            }
            state.folders.insert(folder.clone(), real);
        }
    }

    #[cfg(test)]
    pub fn watched_folders(&self) -> Vec<String> {
        let mut folders: Vec<String> = self.state.lock().unwrap().folders.keys().cloned().collect();
        folders.sort();
        folders
    }
}

/// Whether an event only says that a folder's own metadata changed. Windows reports a
/// folder's last-write time as a modification of the folder in its parent listing, and
/// NTFS writes that time lazily, often when the folder is next opened: listing a watched
/// folder's sub-folder reported the sub-folder as changed (#489), and the explorer, which
/// relists on every change, would list it again. The explorer shows no folder times, and
/// what changes inside a folder arrives as its own path (an entry added, removed, renamed
/// or written), so dropping these loses nothing it shows. A folder renamed or deleted is
/// a different kind (Name, Remove), and a path that is no longer a folder is kept.
fn is_folder_metadata(kind: &EventKind, paths: &[PathBuf]) -> bool {
    matches!(kind, EventKind::Modify(ModifyKind::Any | ModifyKind::Metadata(_))) && !paths.is_empty() && paths.iter().all(|path| path.is_dir())
}

/// An event's paths as workspace paths: the folder that lists each, and the entry itself.
fn record(state: &Arc<Mutex<State>>, on_change: &OnChange, paths: &[PathBuf]) {
    let mut guard = state.lock().unwrap();
    let mut changed = false;
    for path in paths {
        for (folder, real) in &guard.folders.clone() {
            if path == real {
                // The watched folder itself (deleted, renamed): report it, and stop watching it once gone.
                guard.pending.insert(folder.clone());
                changed = true;
                if !real.exists() {
                    guard.folders.remove(folder);
                }
            } else if path.parent() == Some(real.as_path()) {
                let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
                if name.is_empty() || is_excluded(&name) {
                    continue;
                }
                guard.pending.insert(folder.clone());
                guard.pending.insert(child_path(folder, &name));
                changed = true;
            }
        }
    }
    if !changed || guard.scheduled {
        return;
    }
    guard.scheduled = true;
    drop(guard);
    let state = state.clone();
    let on_change = on_change.clone();
    std::thread::spawn(move || {
        std::thread::sleep(DELAY);
        let paths: Vec<String> = {
            let mut guard = state.lock().unwrap();
            guard.scheduled = false;
            std::mem::take(&mut guard.pending).into_iter().collect()
        };
        if !paths.is_empty() {
            on_change(paths);
        }
    });
}

/// For tests: whether `path` is watched under its real path.
#[cfg(test)]
fn watches(watcher: &WorkspaceWatcher, path: &std::path::Path) -> bool {
    watcher.state.lock().unwrap().folders.values().any(|real| real == path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tests::Scratch;
    use serde_json::json;
    use std::sync::mpsc;

    #[test]
    fn watches_folders_and_the_parent_of_each_file_once() {
        let entries = json!([{ "path": "src", "kind": "directory" }, { "path": "src/a.ts", "kind": "file" }, { "path": "top.txt", "kind": "file" }]);
        assert_eq!(folders_to_watch(&entries).unwrap(), vec!["", "src"]);
        assert!(folders_to_watch(&json!([{ "path": "../x", "kind": "file" }])).is_err());
        assert!(folders_to_watch(&json!([{ "path": "x" }])).unwrap_err().contains("path and a kind"));
        assert!(folders_to_watch(&json!("x")).is_err());
        assert!(folders_to_watch(&json!(vec![json!({ "path": "", "kind": "directory" }); MAX_WATCHED_ENTRIES + 1])).is_err());
        assert!(folders_to_watch(&json!([{ "path": 3, "kind": "file" }])).is_err());
    }

    #[test]
    fn reports_a_changed_file_with_its_folder_batched_and_ignores_excluded_names() {
        let dir = Scratch::new("watch");
        dir.write("src/a.ts", "a");
        let (sender, receiver) = mpsc::channel();
        let watcher = WorkspaceWatcher::new(dir.0.clone(), dir.0.clone(), move |paths| sender.send(paths).unwrap());
        watcher.set_folders(&["src".to_string(), "".to_string(), "missing".to_string()]);
        assert_eq!(watcher.watched_folders(), vec!["", "src"]);
        assert!(watches(&watcher, &dir.0.join("src")));
        std::thread::sleep(Duration::from_millis(50));
        dir.write("node_modules/x.js", "x");
        dir.write("src/b.ts", "b");
        let mut seen = BTreeSet::new();
        while let Ok(paths) = receiver.recv_timeout(Duration::from_secs(3)) {
            seen.extend(paths);
            if seen.contains("src/b.ts") {
                break;
            }
        }
        assert!(seen.contains("src") && seen.contains("src/b.ts"), "{seen:?}");
        assert!(!seen.iter().any(|path| path.contains("node_modules")), "{seen:?}");
        // Reading a watched folder or a file in it is not a change.
        // Windows delivers the writes' own events late (and in several parts), so wait for a quiet second first.
        while receiver.recv_timeout(Duration::from_millis(1000)).is_ok() {}
        let _ = std::fs::read_dir(dir.0.join("src")).unwrap().count();
        let _ = std::fs::read_to_string(dir.0.join("src/a.ts")).unwrap();
        let late = receiver.recv_timeout(Duration::from_millis(500));
        assert!(late.is_err(), "a read was reported as a change: {late:?}");
        watcher.set_folders(&["src".to_string()]);
        assert_eq!(watcher.watched_folders(), vec!["src"]);
        watcher.set_folders(&[]);
        assert!(watcher.watched_folders().is_empty());
    }

    #[test]
    fn a_folder_metadata_change_is_not_a_change() {
        use notify::event::{CreateKind, DataChange, MetadataKind, RemoveKind};
        let dir = Scratch::new("watch-meta");
        dir.write("src/a.ts", "a");
        let folder = vec![dir.0.join("src")];
        let file = vec![dir.0.join("src/a.ts")];
        assert!(is_folder_metadata(&EventKind::Modify(ModifyKind::Any), &folder));
        assert!(is_folder_metadata(&EventKind::Modify(ModifyKind::Metadata(MetadataKind::WriteTime)), &folder));
        // A file's write, a folder created or removed, and a path that is gone are changes.
        assert!(!is_folder_metadata(&EventKind::Modify(ModifyKind::Any), &file));
        assert!(!is_folder_metadata(&EventKind::Modify(ModifyKind::Data(DataChange::Any)), &folder));
        assert!(!is_folder_metadata(&EventKind::Create(CreateKind::Folder), &folder));
        assert!(!is_folder_metadata(&EventKind::Remove(RemoveKind::Folder), &folder));
        assert!(!is_folder_metadata(&EventKind::Modify(ModifyKind::Any), &[dir.0.join("gone")]));
        assert!(!is_folder_metadata(&EventKind::Modify(ModifyKind::Any), &[]));
    }

    #[cfg(unix)]
    #[test]
    fn never_watches_a_folder_whose_real_path_leaves() {
        let outside = Scratch::new("watch-out");
        let dir = Scratch::new("watch-link");
        std::os::unix::fs::symlink(&outside.0, dir.0.join("out")).unwrap();
        let watcher = WorkspaceWatcher::new(dir.0.clone(), dir.0.clone(), |_| {});
        watcher.set_folders(&["out".to_string()]);
        assert!(watcher.watched_folders().is_empty());
    }
}
