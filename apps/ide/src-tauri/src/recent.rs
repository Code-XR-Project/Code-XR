//! Recently opened folders (#14, kept by the Rust core since #485): the port
//! of src/main/recentFolders.ts. Most recent first, at most ten, in
//! `recent-folders.json` in the user-data folder (the same file and format as
//! the Node implementation). The list is the only set of paths the renderer
//! may ask to open without the folder picker. The renderer reads it from the
//! core (`codexr:workspace:recent-folders`); the sidecar, which opens folders,
//! changes it through `host.recent.*` and keeps the answer as its copy.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

pub const MAX_RECENT_FOLDERS: usize = 10;

/// `folder` moved to the front of `list`, without duplicates (case-insensitively unless `case_sensitive`), capped.
pub fn with_recent(list: &[String], folder: &str, case_sensitive: bool) -> Vec<String> {
    let key = |path: &str| if case_sensitive { path.to_string() } else { path.to_lowercase() };
    let resolved = std::path::absolute(folder).map(|path| path.to_string_lossy().into_owned()).unwrap_or_else(|_| folder.to_string());
    let mut next = vec![resolved.clone()];
    next.extend(list.iter().filter(|path| key(path) != key(&resolved)).cloned());
    next.truncate(MAX_RECENT_FOLDERS);
    next
}

/// The stored file, dropping anything that is not an absolute path string.
pub fn parse_recent(text: &str) -> Vec<String> {
    let Ok(data) = serde_json::from_str::<Value>(text) else { return Vec::new() };
    data.get("folders")
        .and_then(Value::as_array)
        .map(|folders| folders.iter().filter_map(Value::as_str).filter(|path| Path::new(path).is_absolute()).take(MAX_RECENT_FOLDERS).map(str::to_string).collect())
        .unwrap_or_default()
}

pub struct RecentFolders {
    /// None: nothing is recorded (a benchmark run, which must leave no trace).
    file: Option<PathBuf>,
    list: Mutex<Vec<String>>,
}

impl RecentFolders {
    pub fn open(file: Option<PathBuf>) -> Self {
        let list = file.as_ref().and_then(|file| std::fs::read_to_string(file).ok()).map(|text| parse_recent(&text)).unwrap_or_default();
        Self { file, list: Mutex::new(list) }
    }

    pub fn folders(&self) -> Vec<String> {
        self.list.lock().unwrap().clone()
    }

    fn update(&self, next: Vec<String>) -> Result<Value, String> {
        let Some(file) = &self.file else { return Ok(json!([])) };
        *self.list.lock().unwrap() = next.clone();
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let text = format!("{}\n", serde_json::to_string_pretty(&json!({ "folders": next })).map_err(|error| error.to_string())?);
        std::fs::write(file, text).map_err(|error| error.to_string())?;
        Ok(json!(next))
    }

    pub fn add(&self, folder: &str) -> Result<Value, String> {
        let next = with_recent(&self.folders(), folder, cfg!(target_os = "linux"));
        self.update(next)
    }

    /// Drops a folder that could no longer be opened.
    pub fn remove(&self, folder: &str) -> Result<Value, String> {
        let next = self.folders().into_iter().filter(|path| path != folder).collect();
        self.update(next)
    }

    pub fn clear(&self) -> Result<Value, String> {
        self.update(Vec::new())
    }

    /// `host.recent.*` from the sidecar; each answers the list as it is now.
    pub fn handle(&self, op: &str, params: &Value) -> Result<Value, String> {
        let folder = || params.get("folder").and_then(Value::as_str).ok_or("missing folder");
        match op {
            "recent.list" => Ok(json!(if self.file.is_some() { self.folders() } else { Vec::new() })),
            "recent.add" => self.add(folder()?),
            "recent.remove" => self.remove(folder()?),
            "recent.clear" => self.clear(),
            _ => Err(format!("Unknown host operation {op}.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn list(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[cfg(unix)]
    #[test]
    fn moves_the_folder_to_the_front_without_duplicates_and_caps_the_list() {
        assert_eq!(with_recent(&list(&["/a", "/b", "/c"]), "/b", true), list(&["/b", "/a", "/c"]));
        let many: Vec<String> = (0..12).map(|i| format!("/f{i}")).collect();
        let next = with_recent(&many, "/new", true);
        assert_eq!(next.len(), MAX_RECENT_FOLDERS);
        assert_eq!(next[0], "/new");
        assert_eq!(with_recent(&list(&["/Work"]), "/work", false), list(&["/work"]));
        assert_eq!(with_recent(&list(&["/Work"]), "/work", true), list(&["/work", "/Work"]));
    }

    #[test]
    fn keeps_absolute_path_strings_only_and_survives_a_broken_file() {
        let absolute = std::env::temp_dir().to_string_lossy().into_owned();
        let text = json!({ "folders": [absolute, "relative/x", 3] }).to_string();
        assert_eq!(parse_recent(&text), vec![absolute]);
        assert!(parse_recent("{ not json").is_empty());
        assert!(parse_recent("[]").is_empty());
    }

    #[test]
    fn persists_answers_removes_and_clears() {
        let dir = crate::workspace::tests::Scratch::new("recent");
        let file = dir.0.join("profile").join("recent-folders.json");
        let a = dir.0.join("a").to_string_lossy().into_owned();
        let b = dir.0.join("b").to_string_lossy().into_owned();
        let recent = RecentFolders::open(Some(file.clone()));
        recent.handle("recent.add", &json!({ "folder": a })).unwrap();
        assert_eq!(recent.handle("recent.add", &json!({ "folder": b })).unwrap(), json!([b, a]));
        assert_eq!(RecentFolders::open(Some(file.clone())).folders(), vec![b.clone(), a.clone()]);
        assert!(std::fs::read_to_string(&file).unwrap().ends_with("}\n"));
        assert_eq!(recent.handle("recent.remove", &json!({ "folder": b })).unwrap(), json!([a]));
        assert_eq!(recent.handle("recent.clear", &Value::Null).unwrap(), json!([]));
        assert!(recent.handle("recent.add", &json!({})).is_err());
        let off = RecentFolders::open(None);
        assert_eq!(off.handle("recent.add", &json!({ "folder": a })).unwrap(), json!([]));
        assert_eq!(off.handle("recent.list", &Value::Null).unwrap(), json!([]));
    }
}
