//! Crash-safe file writes (#507): the new bytes go to a temporary file in the
//! same folder, which is flushed to disk and then renamed over the target, so
//! a full disk, a crash or a power cut leaves either the old file or the new
//! one, never a truncated one. `fs::write` truncated the file first.
//!
//! The rename is not used where it would change what the file is: a symlink
//! (the link would become a plain file), a file with other hard links (they
//! would keep the old content), a file owned by someone else (the new file
//! would be ours), a Windows hidden or system file (the attributes would go),
//! or a folder where no new file may be created. Those are written in place,
//! as before. On Windows a rename over a file another program holds open
//! (an indexer, an antivirus) fails for a moment: it is retried, then written
//! in place.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// How the file was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Written {
    /// A temporary file renamed over the target.
    Replaced,
    /// The target itself, truncated and written (the cases listed above).
    InPlace,
}

static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);

/// Writes `bytes` to `path` (created if missing), atomically where it can.
pub fn write_file(path: &Path, bytes: &[u8]) -> io::Result<Written> {
    let existing = match fs::symlink_metadata(path) {
        Ok(metadata) => Some(metadata),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    if existing.as_ref().is_some_and(|metadata| must_write_in_place(path, metadata)) {
        return write_in_place(path, bytes);
    }
    let (temporary, mut file) = match create_temporary(path) {
        Ok(created) => created,
        // A folder that takes no new file, where the file itself may still be writable.
        Err(error) if existing.is_some() && error.kind() == ErrorKind::PermissionDenied => return write_in_place(path, bytes),
        Err(error) => return Err(error),
    };
    let prepared = prepare(&mut file, &temporary, existing.as_ref(), bytes);
    drop(file);
    match prepared {
        Ok(true) => {}
        Ok(false) => {
            let _ = fs::remove_file(&temporary);
            return write_in_place(path, bytes);
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    }
    match rename_with_retry(&temporary, path) {
        Ok(()) => {
            sync_folder(path);
            Ok(Written::Replaced)
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            if existing.is_some() {
                write_in_place(path, bytes)
            } else {
                Err(error)
            }
        }
    }
}

fn write_in_place(path: &Path, bytes: &[u8]) -> io::Result<Written> {
    let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_data()?;
    Ok(Written::InPlace)
}

/// A new, empty file beside `path`, hidden on Unix (a leading dot) and unique to this write.
fn create_temporary(path: &Path) -> io::Result<(PathBuf, File)> {
    let folder = path.parent().filter(|folder| !folder.as_os_str().is_empty()).unwrap_or(Path::new("."));
    loop {
        let n = NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed);
        let temporary = folder.join(format!(".codexr-save-{}-{n}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&temporary) {
            Ok(file) => return Ok((temporary, file)),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
}

/// Writes and flushes the temporary file with the target's permissions; false when it cannot
/// take the target's place (another owner, Unix), so the caller writes in place.
fn prepare(file: &mut File, temporary: &Path, existing: Option<&fs::Metadata>, bytes: &[u8]) -> io::Result<bool> {
    file.write_all(bytes)?;
    if let Some(metadata) = existing {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let created = file.metadata()?;
            if created.uid() != metadata.uid() || created.gid() != metadata.gid() {
                return Ok(false);
            }
        }
        fs::set_permissions(temporary, metadata.permissions())?;
    }
    file.sync_all()?;
    Ok(true)
}

fn must_write_in_place(path: &Path, metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = path;
        metadata.nlink() > 1
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        metadata.file_attributes() & (HIDDEN | SYSTEM) != 0 || link_count(path).is_none_or(|links| links > 1)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = path;
        false
    }
}

/// The number of hard links of a Windows file (std reports it on nightly only).
#[cfg(windows)]
fn link_count(path: &Path) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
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
            FILE_FLAG_BACKUP_SEMANTICS,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: an all-zero BY_HANDLE_FILE_INFORMATION is valid, and `handle` is open.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
    unsafe { CloseHandle(handle) };
    (ok != 0).then_some(info.nNumberOfLinks)
}

/// Windows refuses to replace a file another process holds without FILE_SHARE_DELETE
/// (access denied, sharing or lock violation) until it lets go: a few tries, about 0.3 s.
fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut delay = std::time::Duration::from_millis(10);
    for _ in 0..5 {
        match fs::rename(from, to) {
            Err(error) if is_transient(&error) => {
                std::thread::sleep(delay);
                delay *= 2;
            }
            result => return result,
        }
    }
    fs::rename(from, to)
}

fn is_transient(error: &io::Error) -> bool {
    // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION.
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// The rename is durable once the folder's entry is on disk (Unix; Windows has no such call).
fn sync_folder(path: &Path) {
    #[cfg(unix)]
    if let Some(folder) = path.parent().filter(|folder| !folder.as_os_str().is_empty()) {
        if let Ok(folder) = File::open(folder) {
            let _ = folder.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tests::Scratch;

    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".codexr-save-"))
            .collect()
    }

    #[test]
    fn replaces_a_file_through_a_temporary_and_leaves_nothing_behind() {
        let dir = Scratch::new("atomic-replace");
        let file = dir.0.join("a.txt");
        fs::write(&file, "old content that is longer").unwrap();
        assert_eq!(write_file(&file, b"new").unwrap(), Written::Replaced);
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(write_file(&dir.0.join("created.txt"), b"fresh").unwrap(), Written::Replaced);
        assert_eq!(fs::read_to_string(dir.0.join("created.txt")).unwrap(), "fresh");
        assert!(leftovers(&dir.0).is_empty());
    }

    #[test]
    fn a_failed_write_keeps_the_old_file_whole() {
        let dir = Scratch::new("atomic-fail");
        // The target is a folder: the rename and the in-place write both fail, and nothing is left behind.
        let folder = dir.0.join("taken");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("inside.txt"), "kept").unwrap();
        assert!(write_file(&folder, b"x").is_err());
        assert_eq!(fs::read_to_string(folder.join("inside.txt")).unwrap(), "kept");
        assert!(leftovers(&dir.0).is_empty());
        // A missing folder: no temporary can be made, and no file appears.
        assert!(write_file(&dir.0.join("missing").join("a.txt"), b"x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Scratch::new("atomic-mode");
        let file = dir.0.join("run.sh");
        fs::write(&file, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o750)).unwrap();
        assert_eq!(write_file(&file, b"#!/bin/sh\necho hi\n").unwrap(), Written::Replaced);
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o750);
    }

    #[cfg(unix)]
    #[test]
    fn writes_symlinks_and_hard_links_in_place() {
        let dir = Scratch::new("atomic-links");
        let target = dir.0.join("target.txt");
        fs::write(&target, "old").unwrap();
        let link = dir.0.join("link.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(write_file(&link, b"through the link").unwrap(), Written::InPlace);
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "still a link");
        assert_eq!(fs::read_to_string(&target).unwrap(), "through the link");

        let hard = dir.0.join("hard.txt");
        fs::hard_link(&target, &hard).unwrap();
        assert_eq!(write_file(&target, b"both names").unwrap(), Written::InPlace);
        assert_eq!(fs::read_to_string(&hard).unwrap(), "both names", "the other name sees the new content");
        assert!(leftovers(&dir.0).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn writes_hard_links_in_place_on_windows() {
        let dir = Scratch::new("atomic-links");
        let target = dir.0.join("target.txt");
        fs::write(&target, "old").unwrap();
        assert_eq!(write_file(&target, b"alone").unwrap(), Written::Replaced);
        let hard = dir.0.join("hard.txt");
        fs::hard_link(&target, &hard).unwrap();
        assert_eq!(write_file(&target, b"both names").unwrap(), Written::InPlace);
        assert_eq!(fs::read_to_string(&hard).unwrap(), "both names");
    }
}
