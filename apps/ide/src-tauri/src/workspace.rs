//! One open project folder, served in Rust (#485). The sidecar's services read
//! and write through src/main/workspace/workspace.ts, with the same answers,
//! limits and refusals. Every path comes from the renderer and is
//! workspace-relative (`/`-separated, `''` is the root); every file touched
//! is checked, by real path, to be inside the folder, so neither `..` nor a
//! symlink can lead out.
//!
//! The sidecar decides which folder a window has open (it owns the folder
//! picker, the recent list, `--folder=` and every service that follows the
//! folder) and tells the core (`host.workspace.set`, native.rs); this module
//! is the core's copy, opened from that root.

use std::cmp::Ordering;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine;
use serde_json::{json, Value};

use crate::collation::natural_compare;
use crate::ignore_rules::{is_ignored, parse_gitignore, IgnoreRule};

/// Files above this are not sent to the editor (Monaco slows down well before).
pub const MAX_EDITOR_FILE_BYTES: u64 = 5 * 1024 * 1024;
/// A NUL byte in the first chunk marks a file as binary, as git does.
pub const BINARY_SNIFF_BYTES: usize = 8000;
/// #179: the largest image the Markdown preview inlines.
pub const MAX_PREVIEW_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
/// #256: the largest document the PDF viewer reads.
pub const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;
/// The renderer's marker for a file that moved on disk since it was read (src/shared/api.ts).
pub const MODIFIED_ON_DISK: &str = "CODEXR_MODIFIED_ON_DISK";
/// Never listed in the explorer (ignoreRules.ts).
pub const EXCLUDED_NAMES: [&str; 3] = [".git", "node_modules", ".DS_Store"];
/// #164: quick open's limit.
pub const QUICK_OPEN_FILE_LIMIT: usize = 50_000;
const MAX_PATH_LENGTH: usize = 4096;
const MAX_NAME_LENGTH: usize = 255;

/// #285: the most one copy may write.
#[derive(Clone, Copy)]
pub struct CopyLimits {
    pub max_entries: usize,
    pub max_bytes: u64,
}
pub const COPY_LIMITS: CopyLimits = CopyLimits { max_entries: 10_000, max_bytes: 512 * 1024 * 1024 };

pub type Result<T> = std::result::Result<T, String>;

pub fn is_excluded(name: &str) -> bool {
    EXCLUDED_NAMES.contains(&name)
}

fn io_error(error: std::io::Error, what: &str, path: &Path) -> String {
    let code = match error.kind() {
        ErrorKind::NotFound => "ENOENT: no such file or directory",
        ErrorKind::AlreadyExists => "EEXIST: file already exists",
        ErrorKind::PermissionDenied => "EACCES: permission denied",
        _ => return format!("{error}, {what} '{}'", path.display()),
    };
    format!("{code}, {what} '{}'", path.display())
}

// -- Workspace-relative paths (workspacePath.ts) ------------------------------------------

/// Validates a workspace-relative path from the renderer and returns its segments.
/// `''` is the root. Refuses absolute paths, drive letters, `\`, `.`/`..`, empty segments, NUL.
pub fn parse_workspace_path(input: &Value) -> Result<Vec<String>> {
    let text = input.as_str().ok_or("A workspace path must be a string.")?;
    parse_workspace_str(text)
}

pub fn parse_workspace_str(input: &str) -> Result<Vec<String>> {
    if input.is_empty() {
        return Ok(Vec::new());
    }
    if input.encode_utf16().count() > MAX_PATH_LENGTH {
        return Err("Workspace path is too long.".into());
    }
    let quoted = || serde_json::to_string(input).unwrap_or_default();
    if input.contains('\0') || input.contains('\\') {
        return Err(format!("Invalid workspace path: {}", quoted()));
    }
    let bytes = input.as_bytes();
    if input.starts_with('/') || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':') {
        return Err(format!("Workspace paths are relative: {}", quoted()));
    }
    let segments: Vec<String> = input.split('/').map(str::to_string).collect();
    if segments.iter().any(|segment| segment.is_empty() || segment == "." || segment == "..") {
        return Err(format!("Invalid workspace path: {}", quoted()));
    }
    Ok(segments)
}

/// `value` as text, for the messages that name a path the renderer sent.
fn shown(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

/// True when `candidate` is `root` or below it, component by component (case-insensitively on Windows, as Node's path.win32.relative).
pub fn is_inside(root: &Path, candidate: &Path) -> bool {
    let root: Vec<Component> = root.components().filter(|c| !matches!(c, Component::CurDir)).collect();
    let candidate: Vec<Component> = candidate.components().filter(|c| !matches!(c, Component::CurDir)).collect();
    if candidate.len() < root.len() || candidate.iter().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    root.iter().zip(candidate.iter()).all(|(a, b)| same_component(a.as_os_str(), b.as_os_str()))
}

#[cfg(windows)]
fn same_component(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

#[cfg(not(windows))]
fn same_component(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    a == b
}

/// Joins a workspace-relative parent and a child name with `/`.
pub fn child_path(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

/// Validates the name of a file or folder to create or rename to (portable across the three OS).
pub fn validate_entry_name(input: &Value) -> Result<String> {
    let name = input.as_str().ok_or("A name must be a string.")?;
    let quoted = serde_json::to_string(name).unwrap_or_default();
    if name.trim().is_empty() {
        return Err("A name is required.".into());
    }
    if name.encode_utf16().count() > MAX_NAME_LENGTH {
        return Err("That name is too long.".into());
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err(format!("Not a valid name: {quoted}"));
    }
    if name.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 0x20) {
        return Err(format!("A name may not contain < > : \" | ? * or control characters: {quoted}"));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(format!("A name may not end with a dot or a space: {quoted}"));
    }
    if is_windows_reserved(name) {
        return Err(format!("{quoted} is reserved on Windows."));
    }
    Ok(name.to_string())
}

fn is_windows_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_lowercase();
    if matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") {
        return true;
    }
    let mut chars = stem.chars();
    let prefix: String = chars.by_ref().take(3).collect();
    let rest: Vec<char> = chars.collect();
    (prefix == "com" || prefix == "lpt") && rest.len() == 1 && (rest[0].is_ascii_digit() || matches!(rest[0], '¹' | '²' | '³'))
}

/// The modification time as Node's `stat.mtimeMs` computes it (sec * 1e3 + nsec / 1e6), so the
/// numbers the renderer compares are the same whichever shell read the file.
pub fn mtime_ms(metadata: &fs::Metadata) -> f64 {
    match metadata.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()) {
        Some(duration) => duration.as_secs() as f64 * 1000.0 + f64::from(duration.subsec_nanos()) / 1e6,
        None => 0.0,
    }
}

/// A real path without Windows' verbatim prefix (`\\?\C:\` -> `C:\`), for the paths handed to
/// the OS shell, the trash and a terminal's working folder.
#[cfg(windows)]
pub fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.len() >= 3 && rest.as_bytes()[1] == b':' => PathBuf::from(rest.to_string()),
        _ => path,
    }
}

#[cfg(not(windows))]
pub fn plain_path(path: PathBuf) -> PathBuf {
    path
}

// -- The workspace ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EntryKind {
    File,
    Directory,
}

impl EntryKind {
    fn as_str(self) -> &'static str {
        match self {
            EntryKind::File => "file",
            EntryKind::Directory => "directory",
        }
    }
}

pub struct Workspace {
    /// The folder as the sidecar opened it (absolute).
    pub root: PathBuf,
    /// The root with symlinks resolved.
    pub real_root: PathBuf,
    /// The root `.gitignore`'s rules (ignore_rules.rs).
    pub rules: Vec<IgnoreRule>,
}

struct CopyItem {
    relative: Vec<String>,
    kind: EntryKind,
    source: PathBuf,
}

struct CopyPlan {
    items: Vec<CopyItem>,
    bytes: u64,
}

impl Workspace {
    pub fn open(folder: &Path) -> Result<Self> {
        let root = std::path::absolute(folder).map_err(|error| error.to_string())?;
        let metadata = fs::metadata(&root).map_err(|error| io_error(error, "stat", &root))?;
        if !metadata.is_dir() {
            return Err(format!("Not a folder: {}", root.display()));
        }
        let real_root = fs::canonicalize(&root).map_err(|error| io_error(error, "realpath", &root))?;
        // As fs.readFile(..., 'utf8'): invalid bytes become U+FFFD, a missing file is empty, a bad rule fails the open.
        let gitignore = fs::read(root.join(".gitignore")).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
        let rules = parse_gitignore(&gitignore)?;
        Ok(Self { root, real_root, rules })
    }

    /// The absolute path of a validated workspace path (not resolved).
    fn resolve(&self, relative: &Value) -> Result<PathBuf> {
        let mut absolute = self.root.clone();
        for segment in parse_workspace_path(relative)? {
            absolute.push(segment);
        }
        Ok(absolute)
    }

    /// The real path of a workspace path; refused if it (or a symlink on the way) leads outside.
    pub fn real_path_inside(&self, relative: &Value) -> Result<PathBuf> {
        let absolute = self.resolve(relative)?;
        let real = fs::canonicalize(&absolute).map_err(|error| io_error(error, "realpath", &absolute))?;
        if !is_inside(&self.real_root, &real) {
            return Err(format!("Path leaves the workspace: {}", shown(relative)));
        }
        Ok(real)
    }

    /// File or folder; a symlink counts as its target only when the target stays inside.
    fn kind_of(&self, entry: &fs::DirEntry) -> Option<EntryKind> {
        let file_type = entry.file_type().ok()?;
        if file_type.is_dir() {
            return Some(EntryKind::Directory);
        }
        if file_type.is_file() {
            return Some(EntryKind::File);
        }
        if !file_type.is_symlink() {
            return None;
        }
        let target = fs::canonicalize(entry.path()).ok()?;
        if !is_inside(&self.real_root, &target) {
            return None;
        }
        let metadata = fs::metadata(&target).ok()?;
        if metadata.is_dir() {
            Some(EntryKind::Directory)
        } else if metadata.is_file() {
            Some(EntryKind::File)
        } else {
            None
        }
    }

    /// The children of a workspace folder, folders first, then by name (`DirEntry[]`).
    pub fn list_directory(&self, relative: &Value) -> Result<Value> {
        let parent = parse_workspace_path(relative)?.join("/");
        let absolute = self.real_path_inside(relative)?;
        let reader = fs::read_dir(&absolute).map_err(|error| io_error(error, "scandir", &absolute))?;
        let mut entries: Vec<(String, EntryKind, String, bool)> = Vec::new();
        for entry in readdir_order(reader.flatten().collect()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_excluded(&name) {
                continue;
            }
            let Some(kind) = self.kind_of(&entry) else { continue };
            let path = child_path(&parent, &name);
            let ignored = is_ignored(&path, kind == EntryKind::Directory, &self.rules);
            entries.push((name, kind, path, ignored));
        }
        // A stable sort, as Array.prototype.sort: names the collator calls equal keep readdir's order.
        entries.sort_by(|a, b| match (a.1, b.1) {
            (x, y) if x == y => natural_compare(&a.0, &b.0),
            (EntryKind::Directory, _) => Ordering::Less,
            _ => Ordering::Greater,
        });
        Ok(Value::Array(
            entries.into_iter().map(|(name, kind, path, ignored)| json!({ "name": name, "path": path, "kind": kind.as_str(), "ignored": ignored })).collect(),
        ))
    }

    /// #167: an entry's path for the clipboard or the core, absolute or relative, with the OS's separators.
    pub fn display_path(&self, relative: &Value, kind: &str) -> Result<String> {
        let segments = parse_workspace_path(relative)?;
        match kind {
            "absolute" => {
                let mut path = self.root.clone();
                for segment in &segments {
                    path.push(segment);
                }
                Ok(path.to_string_lossy().into_owned())
            }
            "relative" => Ok(segments.join(std::path::MAIN_SEPARATOR_STR)),
            _ => Err("Unknown path kind.".into()),
        }
    }

    /// #164: every file for quick open, from the real root so a symlinked root lists like the explorer.
    pub fn list_files(&self, limit: usize) -> (Vec<String>, bool) {
        list_workspace_files(&self.real_root, &self.rules, limit)
    }

    pub fn read_file(&self, relative: &Value) -> Result<Value> {
        let entry_path = parse_workspace_path(relative)?.join("/");
        let absolute = self.real_path_inside(relative)?;
        let metadata = fs::metadata(&absolute).map_err(|error| io_error(error, "stat", &absolute))?;
        if !metadata.is_file() {
            return Err(format!("Not a file: {entry_path}"));
        }
        if metadata.len() > MAX_EDITOR_FILE_BYTES {
            return Ok(json!({ "kind": "too-large", "path": entry_path, "size": metadata.len() }));
        }
        let bytes = fs::read(&absolute).map_err(|error| io_error(error, "open", &absolute))?;
        if bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
            return Ok(json!({ "kind": "binary", "path": entry_path, "size": metadata.len() }));
        }
        Ok(json!({ "kind": "text", "path": entry_path, "text": crate::text_encoding::decode_text(bytes), "mtimeMs": mtime_ms(&metadata) }))
    }

    /// #179: an image of the folder as a data: URL; null for another kind of file or one too large.
    pub fn read_image(&self, relative: &Value) -> Result<Value> {
        let name = parse_workspace_path(relative)?.join("/");
        let Some(mime) = image_mime_type(&name) else { return Ok(Value::Null) };
        let absolute = self.real_path_inside(relative)?;
        let metadata = fs::metadata(&absolute).map_err(|error| io_error(error, "stat", &absolute))?;
        if !metadata.is_file() || metadata.len() > MAX_PREVIEW_IMAGE_BYTES {
            return Ok(Value::Null);
        }
        let bytes = fs::read(&absolute).map_err(|error| io_error(error, "open", &absolute))?;
        Ok(Value::String(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
    }

    /// #256: a document (a PDF) as bytes (`{"$bytes": base64}`, src/shared/jsonCodec.ts); null otherwise.
    pub fn read_document(&self, relative: &Value) -> Result<Value> {
        let name = parse_workspace_path(relative)?.join("/");
        if extension_of(&name).as_deref() != Some("pdf") {
            return Ok(Value::Null);
        }
        let absolute = self.real_path_inside(relative)?;
        let metadata = fs::metadata(&absolute).map_err(|error| io_error(error, "stat", &absolute))?;
        if !metadata.is_file() || metadata.len() > MAX_DOCUMENT_BYTES {
            return Ok(Value::Null);
        }
        let bytes = fs::read(&absolute).map_err(|error| io_error(error, "open", &absolute))?;
        Ok(json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(bytes) }))
    }

    /// Overwrites an existing file with `text` (atomically, atomic_file.rs); refuses a folder, a text over the editor limit and,
    /// with `expected_mtime_ms`, a file whose modification time moved (`MODIFIED_ON_DISK`).
    pub fn write_file(&self, relative: &Value, text: &Value, expected_mtime_ms: &Value) -> Result<Value> {
        let text = text.as_str().ok_or("File content must be a string.")?;
        if text.len() as u64 > MAX_EDITOR_FILE_BYTES {
            return Err("File is too large to save from the editor.".into());
        }
        let expected = match expected_mtime_ms {
            Value::Null => None,
            Value::Number(number) => number.as_f64(),
            _ => return Err("expectedMtimeMs must be a number.".into()),
        };
        let absolute = self.real_path_inside(relative)?;
        let before = fs::metadata(&absolute).map_err(|error| io_error(error, "stat", &absolute))?;
        if !before.is_file() {
            return Err(format!("Not a file: {}", parse_workspace_path(relative)?.join("/")));
        }
        if let Some(expected) = expected {
            if mtime_ms(&before) != expected {
                return Err(MODIFIED_ON_DISK.into());
            }
        }
        // #507: a temporary file renamed over it, so a full disk or a crash never leaves it truncated.
        let existing = fs::read(&absolute).map_err(|error| io_error(error, "open", &absolute))?;
        crate::atomic_file::write_file(&absolute, &crate::text_encoding::encode_text_like(text, &existing))
            .map_err(|error| io_error(error, "open", &absolute))?;
        let after = fs::metadata(&absolute).map_err(|error| io_error(error, "stat", &absolute))?;
        Ok(json!({ "mtimeMs": mtime_ms(&after) }))
    }

    fn check_creatable_name(&self, name: &Value) -> Result<String> {
        let valid = validate_entry_name(name)?;
        if is_excluded(&valid) {
            return Err(format!("{valid} is hidden by the explorer; create it outside the IDE."));
        }
        Ok(valid)
    }

    /// Creates an empty file or a folder in `parent`; never overwrites. Returns its workspace path.
    pub fn create_entry(&self, parent: &Value, name: &Value, kind: &Value) -> Result<Value> {
        let kind = match kind.as_str() {
            Some("file") => EntryKind::File,
            Some("directory") => EntryKind::Directory,
            _ => return Err("kind must be \"file\" or \"directory\".".into()),
        };
        let entry_name = self.check_creatable_name(name)?;
        let folder = self.real_path_inside(parent)?;
        if !fs::metadata(&folder).map_err(|error| io_error(error, "stat", &folder))?.is_dir() {
            return Err(format!("Not a folder: {}", shown(parent)));
        }
        let target = folder.join(&entry_name);
        let created = match kind {
            EntryKind::Directory => fs::create_dir(&target),
            EntryKind::File => fs::OpenOptions::new().write(true).create_new(true).open(&target).map(|_| ()),
        };
        created.map_err(
            |error| if error.kind() == ErrorKind::AlreadyExists { format!("{entry_name} already exists.") } else { io_error(error, "open", &target) },
        )?;
        Ok(Value::String(child_path(&parse_workspace_path(parent)?.join("/"), &entry_name)))
    }

    /// The path of an entry itself (a symlink not resolved) whose parent folder is really inside. Refuses the root.
    fn entry_path_inside(&self, relative: &Value) -> Result<PathBuf> {
        let segments = parse_workspace_path(relative)?;
        let Some((name, parent)) = segments.split_last() else {
            return Err("The workspace folder itself cannot be renamed, moved, copied or deleted here.".into());
        };
        let entry = self.real_path_inside(&Value::String(parent.join("/")))?.join(name);
        fs::symlink_metadata(&entry).map_err(|error| io_error(error, "lstat", &entry))?;
        Ok(entry)
    }

    /// The real path of a workspace folder; refused when it is not a folder.
    fn folder_inside(&self, relative: &Value) -> Result<PathBuf> {
        let folder = self.real_path_inside(relative)?;
        if !fs::metadata(&folder).map_err(|error| io_error(error, "stat", &folder))?.is_dir() {
            return Err(format!("Not a folder: {}", shown(relative)));
        }
        Ok(folder)
    }

    /// Renames within its folder; a symlink as a link. Refuses the root and a taken name (a case change alone is allowed).
    pub fn rename(&self, relative: &Value, new_name: &Value) -> Result<Value> {
        let source = self.entry_path_inside(relative)?;
        let name = self.check_creatable_name(new_name)?;
        let target = source.parent().map(|parent| parent.join(&name)).ok_or("No parent folder.")?;
        // As workspace.ts: a taken name is refused unless lstat says it is the same entry (dev and ino),
        // which is what lets a case-only rename through on a case-insensitive disk, on every OS.
        if let Ok(existing) = entry_id(&target) {
            let same = entry_id(&source).map_err(|error| io_error(error, "lstat", &source))?;
            if !same_id(existing, same) {
                return Err(format!("{name} already exists."));
            }
        }
        fs::rename(&source, &target).map_err(|error| io_error(error, "rename", &source))?;
        let segments = parse_workspace_path(relative)?;
        Ok(Value::String(child_path(&segments[..segments.len() - 1].join("/"), &name)))
    }

    /// The real absolute path of an entry to move to the OS trash (never the root, never outside).
    pub fn trashable_path(&self, relative: &Value) -> Result<PathBuf> {
        self.entry_path_inside(relative).map(plain_path)
    }

    /// #285: the real path of an entry for the OS file manager.
    pub fn revealable_path(&self, relative: &Value) -> Result<PathBuf> {
        self.real_path_inside(relative).map(plain_path)
    }

    /// #285: where a terminal opened on an entry starts: the folder, or a file's folder.
    pub fn terminal_folder(&self, relative: &Value) -> Result<PathBuf> {
        let real = self.real_path_inside(relative)?;
        let metadata = fs::metadata(&real).map_err(|error| io_error(error, "stat", &real))?;
        let folder = if metadata.is_dir() { real } else { real.parent().map(Path::to_path_buf).unwrap_or(real) };
        Ok(plain_path(folder))
    }

    /// #285: copies an entry (a file, or a folder with everything in it) into `to_folder`; never overwrites.
    pub fn copy_entry(&self, from: &Value, to_folder: &Value, limits: CopyLimits) -> Result<Value> {
        let entry = self.entry_path_inside(from)?;
        let source = fs::canonicalize(&entry).map_err(|error| io_error(error, "realpath", &entry))?;
        if !is_inside(&self.real_root, &source) {
            return Err(format!("Path leaves the workspace: {}", shown(from)));
        }
        let name = entry.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        if is_excluded(&name) {
            return Err(format!("{name} is hidden by the explorer; copy it outside the IDE."));
        }
        let folder = self.folder_inside(to_folder)?;
        let metadata = fs::metadata(&source).map_err(|error| io_error(error, "stat", &source))?;
        if metadata.is_dir() && is_inside(&source, &folder) {
            return Err("A folder cannot be pasted into itself or a folder inside it.".into());
        }
        let plan = self.plan_copy(&source, &metadata, limits)?;
        let copy_name = free_copy_name(&folder, &name, metadata.is_dir())?;
        write_copy(&plan, &folder.join(&copy_name))?;
        Ok(Value::String(child_path(&parse_workspace_path(to_folder)?.join("/"), &copy_name)))
    }

    /// #285: moves an entry into `to_folder` (cut and paste); a symlink as a link; never overwrites.
    pub fn move_entry(&self, from: &Value, to_folder: &Value, limits: CopyLimits) -> Result<Value> {
        let source = self.entry_path_inside(from)?;
        let folder = self.folder_inside(to_folder)?;
        let name = source.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let to_folder_path = parse_workspace_path(to_folder)?.join("/");
        let destination = child_path(&to_folder_path, &name);
        if source.parent() == Some(folder.as_path()) {
            return Ok(Value::String(destination));
        }
        if is_excluded(&name) {
            return Err(format!("{name} is hidden by the explorer; move it outside the IDE."));
        }
        let metadata = fs::symlink_metadata(&source).map_err(|error| io_error(error, "lstat", &source))?;
        if metadata.is_dir() {
            let real = fs::canonicalize(&source).map_err(|error| io_error(error, "realpath", &source))?;
            if is_inside(&real, &folder) {
                return Err("A folder cannot be moved into itself or a folder inside it.".into());
            }
        }
        let target = folder.join(&name);
        if fs::symlink_metadata(&target).is_ok() {
            let shown_folder = if to_folder_path.is_empty() { "the top folder".to_string() } else { to_folder_path };
            return Err(format!("{name} already exists in {shown_folder}."));
        }
        if let Err(error) = fs::rename(&source, &target) {
            if error.kind() != ErrorKind::CrossesDevices {
                return Err(io_error(error, "rename", &source));
            }
            // Another disk (behind a symlinked folder): copy, then remove the original.
            let real = fs::canonicalize(&source).map_err(|error| io_error(error, "realpath", &source))?;
            let real_metadata = fs::metadata(&real).map_err(|error| io_error(error, "stat", &real))?;
            write_copy(&self.plan_copy(&real, &real_metadata, limits)?, &target)?;
            let removed = if metadata.is_dir() { fs::remove_dir_all(&source) } else { fs::remove_file(&source) };
            removed.map_err(|error| io_error(error, "rm", &source))?;
        }
        Ok(Value::String(destination))
    }

    /// Walks what a copy will write before anything is written, refused over `limits`.
    fn plan_copy(&self, source: &Path, metadata: &fs::Metadata, limits: CopyLimits) -> Result<CopyPlan> {
        let mut plan = CopyPlan { items: Vec::new(), bytes: 0 };
        let add = |plan: &mut CopyPlan, item: CopyItem, size: u64| -> Result<()> {
            plan.items.push(item);
            plan.bytes += size;
            if plan.items.len() > limits.max_entries {
                return Err(format!("The copy would hold more than {} files and folders; copy it outside the IDE.", limits.max_entries));
            }
            if plan.bytes > limits.max_bytes {
                return Err(format!("The copy would be larger than {} MB; copy it outside the IDE.", (limits.max_bytes as f64 / (1024.0 * 1024.0)).round()));
            }
            Ok(())
        };
        if !metadata.is_dir() {
            if !metadata.is_file() {
                return Err("Only files and folders can be copied.".into());
            }
            add(&mut plan, CopyItem { relative: Vec::new(), kind: EntryKind::File, source: source.to_path_buf() }, metadata.len())?;
            return Ok(plan);
        }
        add(&mut plan, CopyItem { relative: Vec::new(), kind: EntryKind::Directory, source: source.to_path_buf() }, 0)?;
        let mut stack: Vec<(PathBuf, Vec<String>, Vec<PathBuf>)> = vec![(source.to_path_buf(), Vec::new(), vec![source.to_path_buf()])];
        while let Some((folder, relative, ancestors)) = stack.pop() {
            let mut children: Vec<fs::DirEntry> = fs::read_dir(&folder).map_err(|error| io_error(error, "scandir", &folder))?.flatten().collect();
            children.sort_by_key(|entry| entry.file_name());
            let mut subfolders = Vec::new();
            for child in children {
                let name = child.file_name().to_string_lossy().into_owned();
                let mut real = child.path();
                if child.file_type().map(|t| t.is_symlink()).unwrap_or(false) {
                    match fs::canonicalize(&real) {
                        Ok(target) if is_inside(&self.real_root, &target) && !ancestors.iter().any(|ancestor| is_inside(&target, ancestor)) => real = target,
                        _ => continue,
                    }
                }
                let Ok(child_metadata) = fs::metadata(&real) else { continue };
                let mut child_relative = relative.clone();
                child_relative.push(name);
                if child_metadata.is_dir() {
                    add(&mut plan, CopyItem { relative: child_relative.clone(), kind: EntryKind::Directory, source: real.clone() }, 0)?;
                    let mut child_ancestors = ancestors.clone();
                    child_ancestors.push(real.clone());
                    subfolders.push((real, child_relative, child_ancestors));
                } else if child_metadata.is_file() {
                    add(&mut plan, CopyItem { relative: child_relative, kind: EntryKind::File, source: real }, child_metadata.len())?;
                }
            }
            // Depth first, each folder before its contents (write_copy relies on it).
            subfolders.reverse();
            stack.extend(subfolders);
        }
        Ok(plan)
    }
}

/// An entry's `(dev, ino)` as Node's `fs.lstat` reports them, without following a symlink.
#[cfg(unix)]
fn entry_id(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::symlink_metadata(path)?;
    Ok((metadata.dev(), metadata.ino()))
}

/// Windows: libuv's lstat opens the entry itself (a reparse point is not followed) and reports the
/// volume serial number as `dev` and the NTFS file index as `ino`; GetFileInformationByHandle gives
/// the same two numbers. A case-only rename is the same file index, a different file is not.
#[cfg(windows)]
fn entry_id(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is NUL-terminated and outlives the call; the handle is closed below.
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: an all-zero BY_HANDLE_FILE_INFORMATION is valid, and `handle` is open.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
    let error = std::io::Error::last_os_error();
    unsafe { CloseHandle(handle) };
    if ok == 0 {
        return Err(error);
    }
    Ok((info.dwVolumeSerialNumber as u64, ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64))
}

/// `existing.ino !== same.ino || existing.dev !== same.dev`, negated. Node hands both as JavaScript
/// numbers (doubles), so they are compared as doubles too: above 2^53 two numbers can round alike.
fn same_id(a: (u64, u64), b: (u64, u64)) -> bool {
    a.0 as f64 == b.0 as f64 && a.1 as f64 == b.1 as f64
}

fn write_copy(plan: &CopyPlan, target: &Path) -> Result<()> {
    for item in &plan.items {
        let mut destination = target.to_path_buf();
        for segment in &item.relative {
            destination.push(segment);
        }
        match item.kind {
            EntryKind::Directory => fs::create_dir(&destination).map_err(|error| io_error(error, "mkdir", &destination))?,
            EntryKind::File => {
                if fs::symlink_metadata(&destination).is_ok() {
                    return Err(io_error(std::io::Error::from(ErrorKind::AlreadyExists), "copyfile", &destination));
                }
                fs::copy(&item.source, &destination).map_err(|error| io_error(error, "copyfile", &destination))?;
            }
        }
    }
    Ok(())
}

/// #285: a free name for a copy in `folder`: the name, then " copy", " copy 2"... before the extension.
pub fn free_copy_name(folder: &Path, name: &str, is_directory: bool) -> Result<String> {
    let dot = if is_directory { None } else { name.rfind('.').filter(|&index| index > 0) };
    let (base, extension) = match dot {
        Some(index) => (&name[..index], &name[index..]),
        None => (name, ""),
    };
    let (stem, mut next) = match counted_copy(base) {
        Some((stem, number)) => (stem.to_string(), number + 1),
        None => (base.to_string(), 1),
    };
    let mut candidate = name.to_string();
    for _ in 0..10_000 {
        if fs::symlink_metadata(folder.join(&candidate)).is_err() {
            return if candidate == name { Ok(candidate) } else { validate_entry_name(&Value::String(candidate)) };
        }
        candidate = if next >= 2 { format!("{stem} copy {next}{extension}") } else { format!("{stem} copy{extension}") };
        next += 1;
    }
    Err(format!("No free name for a copy of {name}."))
}

/// `base` as "<stem> copy" (1) or "<stem> copy N" (N).
fn counted_copy(base: &str) -> Option<(&str, u64)> {
    if let Some(stem) = base.strip_suffix(" copy") {
        return (!stem.is_empty()).then_some((stem, 1));
    }
    let (head, digits) = base.rsplit_once(' ')?;
    if digits.is_empty() || digits.len() > 15 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let stem = head.strip_suffix(" copy")?;
    (!stem.is_empty()).then(|| (stem, digits.parse().unwrap_or(1)))
}

fn extension_of(name: &str) -> Option<String> {
    let dot = name.rfind('.')?;
    if name.rfind('/').is_some_and(|slash| slash > dot) {
        return None;
    }
    Some(name[dot + 1..].to_lowercase())
}

/// Raster images only (an SVG can carry script).
pub fn image_mime_type(name: &str) -> Option<&'static str> {
    Some(match extension_of(name)?.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// The order Node's `fs.readdir` returns: libuv sorts a folder's names by their bytes (`strcmp`) on
/// Unix, and keeps the file system's order on Windows. (`fs.opendir`, which quick open walks, keeps
/// the file system's order everywhere, as `read_dir` does.)
#[cfg_attr(not(unix), allow(unused_mut))]
fn readdir_order(mut entries: Vec<fs::DirEntry>) -> Vec<fs::DirEntry> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        entries.sort_by(|a, b| a.file_name().as_bytes().cmp(b.file_name().as_bytes()));
    }
    entries
}

/// Every file of the workspace, breadth first (shallow files survive the limit), skipping the
/// excluded names and what the root `.gitignore` ignores, not following symlinks (fileIndex.ts).
pub fn list_workspace_files(root: &Path, rules: &[IgnoreRule], limit: usize) -> (Vec<String>, bool) {
    let mut files = Vec::new();
    let mut queue = vec![String::new()];
    while !queue.is_empty() {
        let mut next = Vec::new();
        for relative in &queue {
            let folder =
                if relative.is_empty() { root.to_path_buf() } else { relative.split('/').fold(root.to_path_buf(), |path, segment| path.join(segment)) };
            let Ok(reader) = fs::read_dir(&folder) else { continue };
            for entry in reader.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if is_excluded(&name) {
                    continue;
                }
                let Ok(file_type) = entry.file_type() else { continue };
                let entry_path = child_path(relative, &name);
                if file_type.is_dir() {
                    if !is_ignored(&entry_path, true, rules) {
                        next.push(entry_path);
                    }
                } else if file_type.is_file() && !is_ignored(&entry_path, false, rules) {
                    files.push(entry_path);
                    if files.len() >= limit {
                        return (files, true);
                    }
                }
            }
        }
        queue = next;
    }
    (files, false)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub struct Scratch(pub PathBuf);

    impl Scratch {
        pub fn new(name: &str) -> Self {
            let mut bytes = [0u8; 8];
            getrandom::fill(&mut bytes).unwrap();
            let dir = std::env::temp_dir().join(format!("codexr-{name}-{}-{:x}", std::process::id(), u64::from_le_bytes(bytes)));
            fs::create_dir_all(&dir).unwrap();
            Self(fs::canonicalize(dir).unwrap())
        }

        pub fn write(&self, relative: &str, text: &str) {
            let file = self.0.join(relative);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }

        pub fn read(&self, relative: &str) -> String {
            fs::read_to_string(self.0.join(relative)).unwrap()
        }

        pub fn exists(&self, relative: &str) -> bool {
            fs::symlink_metadata(self.0.join(relative)).is_ok()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn s(text: &str) -> Value {
        Value::String(text.to_string())
    }

    #[test]
    fn parses_only_plain_relative_paths() {
        assert_eq!(parse_workspace_str("").unwrap(), Vec::<String>::new());
        assert_eq!(parse_workspace_str("src/main.ts").unwrap(), vec!["src", "main.ts"]);
        for bad in ["/etc/passwd", "C:/x", "c:x", "a\\b", "a//b", "a/./b", "../x", "a/..", "a/", "a\0b"] {
            assert!(parse_workspace_str(bad).is_err(), "{bad} must be refused");
        }
        assert!(parse_workspace_path(&json!(3)).unwrap_err().contains("must be a string"));
        assert!(parse_workspace_str(&"a".repeat(4097)).unwrap_err().contains("too long"));
    }

    #[test]
    fn tells_inside_from_outside() {
        assert!(is_inside(Path::new("/a/b"), Path::new("/a/b")));
        assert!(is_inside(Path::new("/a/b"), Path::new("/a/b/c")));
        assert!(!is_inside(Path::new("/a/b"), Path::new("/a/bc")));
        assert!(!is_inside(Path::new("/a/b"), Path::new("/a")));
        assert!(!is_inside(Path::new("/a/b"), Path::new("/a/b/../c")));
    }

    #[test]
    fn validates_entry_names_for_every_os() {
        for good in ["a.txt", ".env", "dir name", "çé", "cons", "comx", "lpt10"] {
            assert!(validate_entry_name(&s(good)).is_ok(), "{good}");
        }
        for bad in ["", "  ", ".", "..", "a/b", "a\\b", "a:b", "a?", "a\u{1}", "a.", "a ", "CON", "con.d", "nul.txt", "com1", "LPT²", &"x".repeat(256)] {
            assert!(validate_entry_name(&s(bad)).is_err(), "{bad:?}");
        }
        assert!(validate_entry_name(&json!(null)).is_err());
    }

    #[test]
    fn sorts_names_naturally() {
        let mut names = vec!["file10.txt", "File2.txt", "file1.txt", "_x", "b", "A"];
        names.sort_by(|a, b| natural_compare(a, b));
        assert_eq!(names, vec!["_x", "A", "b", "file1.txt", "File2.txt", "file10.txt"]);
    }

    #[test]
    fn lists_folders_first_without_excluded_names_and_marks_ignored_entries() {
        let dir = Scratch::new("ws-list");
        dir.write("b.txt", "b");
        dir.write("a10.txt", "a");
        dir.write("a9.txt", "a");
        dir.write("src/x.ts", "x");
        dir.write("node_modules/m/index.js", "m");
        dir.write(".git/HEAD", "ref");
        dir.write("dist/out.js", "o");
        dir.write(".gitignore", "dist/\n*.log\n!keep.log\n");
        dir.write("debug.log", "");
        dir.write("keep.log", "");
        let ws = Workspace::open(&dir.0).unwrap();
        let listed = ws.list_directory(&s("")).unwrap();
        let names: Vec<&str> = listed.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["dist", "src", ".gitignore", "a9.txt", "a10.txt", "b.txt", "debug.log", "keep.log"]);
        let ignored: Vec<bool> = listed.as_array().unwrap().iter().map(|e| e["ignored"].as_bool().unwrap()).collect();
        assert_eq!(ignored, vec![true, false, false, false, false, false, true, false]);
        assert_eq!(ws.list_directory(&s("src")).unwrap()[0]["path"], "src/x.ts");
        assert!(ws.list_directory(&s("../")).is_err());
    }

    #[test]
    fn reads_text_and_reports_binary_and_oversized_files() {
        let dir = Scratch::new("ws-read");
        dir.write("a.txt", "héllo");
        fs::write(dir.0.join("bin.dat"), [1u8, 0, 2]).unwrap();
        fs::write(dir.0.join("big.txt"), vec![b'a'; (MAX_EDITOR_FILE_BYTES + 1) as usize]).unwrap();
        let ws = Workspace::open(&dir.0).unwrap();
        let text = ws.read_file(&s("a.txt")).unwrap();
        assert_eq!(text["kind"], "text");
        assert_eq!(text["text"], "héllo");
        assert!(text["mtimeMs"].as_f64().unwrap() > 0.0);
        assert_eq!(ws.read_file(&s("bin.dat")).unwrap()["kind"], "binary");
        assert_eq!(ws.read_file(&s("big.txt")).unwrap()["kind"], "too-large");
        assert!(ws.read_file(&s("")).unwrap_err().starts_with("Not a file"));
        assert!(ws.read_file(&s("missing.txt")).unwrap_err().contains("ENOENT"));
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_a_symlink_out_but_follows_one_inside() {
        let outside = Scratch::new("ws-outside");
        outside.write("secret.txt", "s");
        let dir = Scratch::new("ws-links");
        dir.write("in/real.txt", "r");
        std::os::unix::fs::symlink(outside.0.join("secret.txt"), dir.0.join("leak.txt")).unwrap();
        std::os::unix::fs::symlink(dir.0.join("in"), dir.0.join("alias")).unwrap();
        let ws = Workspace::open(&dir.0).unwrap();
        assert!(ws.read_file(&s("leak.txt")).unwrap_err().contains("leaves the workspace"));
        let names: Vec<String> = ws.list_directory(&s("")).unwrap().as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, vec!["alias", "in"]);
        assert_eq!(ws.read_file(&s("alias/real.txt")).unwrap()["text"], "r");
        assert!(ws.trashable_path(&s("leak.txt")).unwrap().ends_with("leak.txt"));
    }

    /// #1506: the window sends the modification time back as JSON, and one digit off means "changed on disk".
    #[test]
    fn a_modification_time_comes_back_from_the_window_as_it_went() {
        for step in 0..10_000u32 {
            let time = 1_798_274_000_000.0 + f64::from(step) * 1000.0 + f64::from(step * 99_991) / 1e6;
            let sent = serde_json::to_string(&json!({ "mtimeMs": time })).unwrap();
            let back: Value = serde_json::from_str(&sent).unwrap();
            assert_eq!(back["mtimeMs"].as_f64(), Some(time), "{sent}");
        }
    }

    #[test]
    fn saves_and_refuses_a_file_that_changed_on_disk() {
        let dir = Scratch::new("ws-write");
        dir.write("a.txt", "one");
        let ws = Workspace::open(&dir.0).unwrap();
        let read = ws.read_file(&s("a.txt")).unwrap();
        let saved = ws.write_file(&s("a.txt"), &s("two"), &read["mtimeMs"]).unwrap();
        assert_eq!(dir.read("a.txt"), "two");
        assert!(saved["mtimeMs"].as_f64().is_some());
        // #507: written through a temporary file, which is gone afterwards.
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        assert_eq!(ws.write_file(&s("a.txt"), &s("three"), &json!(1.5)).unwrap_err(), MODIFIED_ON_DISK);
        assert!(ws.write_file(&s("a.txt"), &json!(3), &Value::Null).is_err());
        assert!(ws.write_file(&s("a.txt"), &s("x"), &s("1")).unwrap_err().contains("must be a number"));
        assert!(ws.write_file(&s("missing.txt"), &s("x"), &Value::Null).is_err());
        assert!(ws.write_file(&s(""), &s("x"), &Value::Null).unwrap_err().starts_with("Not a file"));
        assert!(ws.write_file(&s("a.txt"), &s(&"a".repeat((MAX_EDITOR_FILE_BYTES + 1) as usize)), &Value::Null).unwrap_err().contains("too large"));
    }

    #[test]
    fn creates_and_renames_without_overwriting() {
        let dir = Scratch::new("ws-create");
        dir.write("a.txt", "a");
        let ws = Workspace::open(&dir.0).unwrap();
        assert_eq!(ws.create_entry(&s(""), &s("b.txt"), &s("file")).unwrap(), "b.txt");
        assert_eq!(ws.create_entry(&s(""), &s("d"), &s("directory")).unwrap(), "d");
        assert_eq!(ws.create_entry(&s("d"), &s("e.txt"), &s("file")).unwrap(), "d/e.txt");
        assert_eq!(ws.create_entry(&s(""), &s("a.txt"), &s("file")).unwrap_err(), "a.txt already exists.");
        assert!(ws.create_entry(&s(""), &s("node_modules"), &s("directory")).unwrap_err().contains("hidden"));
        assert!(ws.create_entry(&s(""), &s("x"), &s("link")).is_err());
        assert_eq!(dir.read("a.txt"), "a");
        assert_eq!(ws.rename(&s("d/e.txt"), &s("f.txt")).unwrap(), "d/f.txt");
        assert_eq!(ws.rename(&s("a.txt"), &s("b.txt")).unwrap_err(), "b.txt already exists.");
        assert!(ws.rename(&s(""), &s("x")).unwrap_err().contains("workspace folder itself"));
        assert!(ws.rename(&s("../a"), &s("x")).is_err());
    }

    #[test]
    fn copies_with_free_names_and_limits() {
        let dir = Scratch::new("ws-copy");
        dir.write("a.txt", "a");
        dir.write("src/x/y.txt", "y");
        dir.write("dest/.keep", "");
        let ws = Workspace::open(&dir.0).unwrap();
        assert_eq!(ws.copy_entry(&s("a.txt"), &s("dest"), COPY_LIMITS).unwrap(), "dest/a.txt");
        assert_eq!(ws.copy_entry(&s("a.txt"), &s(""), COPY_LIMITS).unwrap(), "a copy.txt");
        assert_eq!(ws.copy_entry(&s("a.txt"), &s(""), COPY_LIMITS).unwrap(), "a copy 2.txt");
        assert_eq!(ws.copy_entry(&s("a copy 2.txt"), &s(""), COPY_LIMITS).unwrap(), "a copy 3.txt");
        assert_eq!(ws.copy_entry(&s("src"), &s("dest"), COPY_LIMITS).unwrap(), "dest/src");
        assert_eq!(dir.read("dest/src/x/y.txt"), "y");
        assert!(ws.copy_entry(&s("src"), &s("src/x"), COPY_LIMITS).unwrap_err().contains("into itself"));
        assert!(ws.copy_entry(&s("a.txt"), &s("a.txt"), COPY_LIMITS).unwrap_err().starts_with("Not a folder"));
        let tight = CopyLimits { max_entries: 2, max_bytes: 1 << 20 };
        assert!(ws.copy_entry(&s("src"), &s(""), tight).unwrap_err().contains("more than 2"));
        assert!(!dir.exists("src copy"));
        assert_eq!(free_copy_name(&dir.0, ".env", false).unwrap(), ".env");
    }

    #[test]
    fn moves_without_overwriting() {
        let dir = Scratch::new("ws-move");
        dir.write("a.txt", "a");
        dir.write("d/a.txt", "other");
        dir.write("e/f/g.txt", "g");
        let ws = Workspace::open(&dir.0).unwrap();
        assert_eq!(ws.move_entry(&s("a.txt"), &s(""), COPY_LIMITS).unwrap(), "a.txt");
        assert!(ws.move_entry(&s("a.txt"), &s("d"), COPY_LIMITS).unwrap_err().contains("already exists in d"));
        assert!(ws.move_entry(&s("e"), &s("e/f"), COPY_LIMITS).unwrap_err().contains("into itself"));
        assert_eq!(ws.move_entry(&s("e/f"), &s(""), COPY_LIMITS).unwrap(), "f");
        assert_eq!(dir.read("f/g.txt"), "g");
        assert!(ws.move_entry(&s(""), &s("d"), COPY_LIMITS).is_err());
    }

    #[test]
    fn resolves_terminal_folders_and_display_paths() {
        let dir = Scratch::new("ws-term");
        dir.write("src/a.ts", "");
        let ws = Workspace::open(&dir.0).unwrap();
        assert_eq!(ws.terminal_folder(&s("src/a.ts")).unwrap(), plain_path(dir.0.join("src")));
        assert_eq!(ws.terminal_folder(&s("src")).unwrap(), plain_path(dir.0.join("src")));
        assert_eq!(ws.display_path(&s("src/a.ts"), "relative").unwrap(), ["src", "a.ts"].join(std::path::MAIN_SEPARATOR_STR));
        assert!(ws.display_path(&s("src"), "other").is_err());
    }

    #[test]
    fn lists_files_breadth_first_with_a_limit() {
        let dir = Scratch::new("ws-files");
        dir.write("deep/er/z.txt", "");
        dir.write("top.txt", "");
        dir.write("node_modules/x.js", "");
        dir.write("build/out.js", "");
        dir.write(".gitignore", "build\n");
        let ws = Workspace::open(&dir.0).unwrap();
        let (mut files, truncated) = ws.list_files(QUICK_OPEN_FILE_LIMIT);
        assert!(!truncated);
        files.sort();
        assert_eq!(files, vec![".gitignore", "deep/er/z.txt", "top.txt"]);
        let (files, truncated) = ws.list_files(2);
        assert!(truncated);
        assert!(!files.contains(&"deep/er/z.txt".to_string()));
    }

    #[test]
    fn reads_images_and_documents_by_type() {
        let dir = Scratch::new("ws-media");
        fs::write(dir.0.join("a.png"), [137u8, 80, 78, 71]).unwrap();
        dir.write("b.svg", "<svg/>");
        fs::write(dir.0.join("c.pdf"), b"%PDF-1.4").unwrap();
        let ws = Workspace::open(&dir.0).unwrap();
        assert_eq!(ws.read_image(&s("a.png")).unwrap(), "data:image/png;base64,iVBORw==");
        assert_eq!(ws.read_image(&s("b.svg")).unwrap(), Value::Null);
        assert_eq!(ws.read_document(&s("c.pdf")).unwrap()["$bytes"], "JVBERi0xLjQ=");
        assert_eq!(ws.read_document(&s("a.png")).unwrap(), Value::Null);
    }

    /// A project with a folder beside it that nothing may reach.
    fn project(name: &str) -> (Scratch, Workspace) {
        let base = Scratch::new(name);
        base.write("secret/key.txt", "top secret");
        base.write("project/src/main.ts", "main");
        base.write("project/src/lib/util.ts", "util");
        base.write("project/docs/readme.md", "docs");
        base.write("project/.env", "X=1");
        let ws = Workspace::open(&base.0.join("project")).unwrap();
        (base, ws)
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_copy_never_overwrites_and_folders_and_dotfiles_have_no_extension() {
        let (base, ws) = project("ws-copy-names");
        assert_eq!(ws.copy_entry(&s("src/lib"), &s("src"), COPY_LIMITS).unwrap(), "src/lib copy");
        assert_eq!(ws.copy_entry(&s("src/lib"), &s("src"), COPY_LIMITS).unwrap(), "src/lib copy 2");
        assert_eq!(base.read("project/src/lib copy 2/util.ts"), "util");
        assert_eq!(ws.copy_entry(&s(".env"), &s(""), COPY_LIMITS).unwrap(), ".env copy");
        // A folder beside itself is a duplicate; inside itself is refused and writes nothing.
        assert!(ws.copy_entry(&s("docs"), &s("docs"), COPY_LIMITS).unwrap_err().contains("into itself"));
        assert_eq!(names(&ws.root.join("docs")), vec!["readme.md"]);
        assert_eq!(ws.copy_entry(&s("docs"), &s(""), COPY_LIMITS).unwrap(), "docs copy");
        assert_eq!(base.read("project/src/main.ts"), "main");
    }

    #[test]
    fn a_copy_over_the_limits_writes_nothing() {
        let (_base, ws) = project("ws-copy-limits");
        let limits = |max_entries, max_bytes| CopyLimits { max_entries, max_bytes };
        assert!(ws.copy_entry(&s("src"), &s("docs"), limits(100, 5)).unwrap_err().contains("larger than"));
        assert!(ws.copy_entry(&s("src/main.ts"), &s("docs"), limits(100, 2)).unwrap_err().contains("larger than"));
        assert!(ws.copy_entry(&s("src"), &s("docs"), limits(3, 1024)).unwrap_err().contains("more than 3"));
        assert_eq!(names(&ws.root.join("docs")), vec!["readme.md"]);
        // src, main.ts, lib and util.ts are exactly four.
        assert_eq!(ws.copy_entry(&s("src"), &s("docs"), limits(4, 1024)).unwrap(), "docs/src");
    }

    #[test]
    fn copy_move_reveal_and_trash_refuse_paths_out_of_the_folder_and_the_folder_itself() {
        let (base, ws) = project("ws-paths-out");
        for (from, to) in [("../secret/key.txt", ""), ("src/main.ts", "../secret")] {
            assert!(ws.copy_entry(&s(from), &s(to), COPY_LIMITS).unwrap_err().contains("Invalid workspace path"), "copy {from} to {to:?}");
            assert!(ws.move_entry(&s(from), &s(to), COPY_LIMITS).unwrap_err().contains("Invalid workspace path"), "move {from} to {to:?}");
        }
        assert!(ws.copy_entry(&s(""), &s("docs"), COPY_LIMITS).unwrap_err().contains("cannot be renamed, moved, copied"));
        assert!(ws.move_entry(&s(""), &s("docs"), COPY_LIMITS).unwrap_err().contains("cannot be renamed, moved, copied"));
        assert!(ws.copy_entry(&s("missing.txt"), &s("docs"), COPY_LIMITS).is_err());
        assert!(ws.trashable_path(&s("")).unwrap_err().contains("cannot be renamed, moved, copied"));
        assert!(ws.trashable_path(&s("../secret/key.txt")).is_err());
        assert!(ws.trashable_path(&s("docs/missing.txt")).is_err());
        assert!(ws.revealable_path(&s("../secret")).is_err());
        assert!(ws.terminal_folder(&s("../secret")).is_err());
        assert!(ws.read_image(&s("../secret/x.png")).is_err());
        assert!(ws.read_document(&s("../secret/x.pdf")).is_err());
        assert_eq!(names(&base.0.join("secret")), vec!["key.txt"]);
        assert_eq!(ws.revealable_path(&s("src/main.ts")).unwrap(), plain_path(ws.root.join("src").join("main.ts")));
        assert_eq!(ws.revealable_path(&s("")).unwrap(), plain_path(ws.root.clone()));
    }

    #[cfg(unix)]
    #[test]
    fn no_link_leads_a_copy_a_move_or_a_terminal_out() {
        use std::os::unix::fs::symlink;
        let (base, ws) = project("ws-links-out");
        let secret = base.0.join("secret");
        symlink(secret.join("key.txt"), ws.root.join("key-link.txt")).unwrap();
        symlink(&secret, ws.root.join("out")).unwrap();
        for result in [
            ws.copy_entry(&s("key-link.txt"), &s("docs"), COPY_LIMITS),
            ws.copy_entry(&s("src/main.ts"), &s("out"), COPY_LIMITS),
            ws.move_entry(&s("src/main.ts"), &s("out"), COPY_LIMITS),
            ws.move_entry(&s("out/key.txt"), &s(""), COPY_LIMITS),
        ] {
            assert!(result.unwrap_err().contains("leaves the workspace"));
        }
        assert!(ws.revealable_path(&s("out")).unwrap_err().contains("leaves the workspace"));
        assert!(ws.terminal_folder(&s("out")).unwrap_err().contains("leaves the workspace"));
        // Inside a copied folder, a link that leads out is left out; one that stays in is copied as its target.
        symlink(secret.join("key.txt"), ws.root.join("src/key-link.txt")).unwrap();
        symlink(ws.root.join("docs/readme.md"), ws.root.join("src/readme-link.md")).unwrap();
        assert_eq!(ws.copy_entry(&s("src"), &s("docs"), COPY_LIMITS).unwrap(), "docs/src");
        assert_eq!(names(&ws.root.join("docs/src")), vec!["lib", "main.ts", "readme-link.md"]);
        assert_eq!(base.read("project/docs/src/readme-link.md"), "docs");
        assert_eq!(names(&secret), vec!["key.txt"]);
        assert_eq!(base.read("project/src/main.ts"), "main");
    }

    #[test]
    fn saves_a_latin_1_file_without_destroying_its_accents() {
        let (_base, ws) = project("ws-latin-1");
        let file = ws.root.join("old.c");
        std::fs::write(&file, b"// a\xF1o\n").unwrap();
        assert_eq!(ws.read_file(&s("old.c")).unwrap()["text"], "// a\u{F1}o\n");
        ws.write_file(&s("old.c"), &s("// a\u{F1}os\n"), &Value::Null).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"// a\xF1os\n");
    }

    #[test]
    fn renames_a_change_of_case_and_refuses_a_name_some_os_reserves() {
        let (base, ws) = project("ws-rename-case");
        assert_eq!(ws.rename(&s("src/main.ts"), &s("MAIN.ts")).unwrap(), "src/MAIN.ts");
        assert_eq!(names(&ws.root.join("src")), vec!["MAIN.ts", "lib"]);
        assert_eq!(ws.rename(&s("src"), &s("code")).unwrap(), "code");
        assert_eq!(base.read("project/code/lib/util.ts"), "util");
        assert!(ws.rename(&s("missing.txt"), &s("x.txt")).is_err());
        assert!(ws.rename(&s("docs/readme.md"), &s("CON")).unwrap_err().contains("reserved"));
        assert!(ws.create_entry(&s("docs/readme.md"), &s("x"), &s("file")).unwrap_err().starts_with("Not a folder"));
        assert!(ws.create_entry(&s("../secret"), &s("x"), &s("file")).is_err());
    }

    #[test]
    fn image_types_follow_the_extension_alone() {
        assert_eq!(image_mime_type("a/b.JPG"), Some("image/jpeg"));
        assert_eq!(image_mime_type("a.b/c"), None);
        let (_base, ws) = project("ws-document-types");
        assert_eq!(ws.read_document(&s("docs")).unwrap(), Value::Null);
        assert!(ws.read_document(&json!(42)).is_err());
    }
}
