//! The one-time move from the Electron build's profile (R10 #488).
//!
//! Both builds use the same profile folder (`native::user_data_dir`), so the
//! files the Node code writes there (settings, keybindings, recent folders,
//! trust decisions, terminal profiles, extensions, agents) are read in place:
//! nothing is copied. Two things are not files Node can read:
//!
//! - **The renderer's localStorage** (layout, tab sessions, the tour, folded
//!   sections...). Chromium keeps it in a LevelDB under `Local Storage/leveldb`;
//!   the Tauri build's webview has its own store. The core reads the LevelDB
//!   once (a copy in memory: the Electron profile is never written), keeps the
//!   app origin's entries, and hands them to the main window's first page in an
//!   initialization script that sets every key the page does not have yet,
//!   before the page's own scripts run.
//! - **Secrets** sealed with Electron's safeStorage (Chromium OSCrypt). The
//!   sidecar re-seals them (src/sidecar/profileMigration.ts); it asks the core
//!   for the OS-held key OSCrypt used (`legacy_secret_key`).
//!
//! `tauri-migration.json` in the profile records what was done, so each step
//! runs once. The core is its only writer; the sidecar records its steps
//! through `host.migration.record`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

/// The marker file, in the profile folder.
pub const MARKER_FILE: &str = "tauri-migration.json";
/// The Electron renderer's origin (src/main/security.ts `APP_ORIGIN`).
pub const ELECTRON_ORIGIN: &str = "codexr://app";
/// Set in the new localStorage once the script ran: a reload in the same run does not set the keys again.
pub const MIGRATED_FLAG: &str = "codexr.migratedFromElectron";
/// Electron's `app.name`: package.json `name` (it has no `productName`). It names the
/// profile folder and the OSCrypt key's entry in the OS store.
#[cfg_attr(windows, allow(dead_code))]
pub const ELECTRON_APP_NAME: &str = "code-xr-ide";

struct Pending {
    script: String,
    entries: usize,
}

pub struct Migration {
    /// None: nothing is migrated or recorded (a benchmark run leaves no trace).
    marker_file: Option<PathBuf>,
    marker: Mutex<Map<String, Value>>,
    local_storage: Mutex<Option<Pending>>,
}

impl Migration {
    /// Reads the marker and, the first time, the Electron localStorage.
    pub fn start(user_data: &Path, enabled: bool) -> Self {
        let marker_file = enabled.then(|| user_data.join(MARKER_FILE));
        let marker = marker_file.as_deref().map(read_marker).unwrap_or_default();
        let migration = Self { marker_file, marker: Mutex::new(marker), local_storage: Mutex::new(None) };
        if migration.marker_file.is_none() || migration.marker.lock().unwrap().contains_key("localStorage") {
            return migration;
        }
        match read_electron_local_storage(user_data) {
            Ok(Some(entries)) if !entries.is_empty() => {
                eprintln!("[codexr-ide] Carrying over {} localStorage entries from the Electron build (R10).", entries.len());
                *migration.local_storage.lock().unwrap() = Some(Pending { script: injection_script(&entries), entries: entries.len() });
            }
            Ok(found) => migration.record_quietly("localStorage", json!({ "entries": 0, "source": if found.is_some() { "empty" } else { "none" } })),
            Err(error) => {
                eprintln!("[codexr-ide] The Electron build's localStorage could not be read, so it is not carried over: {error}");
                migration.record_quietly("localStorage", json!({ "entries": 0, "error": error }));
            }
        }
        migration
    }

    /// The script for the main window's first page, while the move is pending.
    pub fn main_window_script(&self) -> Option<String> {
        self.local_storage.lock().unwrap().as_ref().map(|pending| pending.script.clone())
    }

    /// The main window loaded a page of the app: its initialization script ran.
    pub fn main_page_loaded(&self) {
        let Some(pending) = self.local_storage.lock().unwrap().take() else { return };
        self.record_quietly("localStorage", json!({ "entries": pending.entries }));
    }

    /// The marker as it is now (`host.migration.get`).
    pub fn get(&self) -> Value {
        Value::Object(self.marker.lock().unwrap().clone())
    }

    /// Records one step (`host.migration.record`) and writes the marker.
    pub fn record(&self, step: &str, value: Value) -> Result<(), String> {
        let Some(file) = &self.marker_file else { return Ok(()) };
        let mut marker = self.marker.lock().unwrap();
        marker.insert(step.to_string(), value);
        marker.insert("version".to_string(), json!(1));
        let text = format!("{}\n", serde_json::to_string_pretty(&Value::Object(marker.clone())).map_err(|error| error.to_string())?);
        write_atomically(file, &text).map_err(|error| format!("{}: {error}", file.display()))
    }

    fn record_quietly(&self, step: &str, value: Value) {
        if let Err(error) = self.record(step, value) {
            eprintln!("[codexr-ide] Could not write the migration marker: {error}");
        }
    }
}

fn read_marker(file: &Path) -> Map<String, Value> {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| if let Value::Object(map) = value { Some(map) } else { None })
        .unwrap_or_default()
}

fn write_atomically(file: &Path, text: &str) -> std::io::Result<()> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = file.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&temporary, text)?;
    std::fs::rename(&temporary, file)
}

// -- localStorage -------------------------------------------------------------------------------

/// The Electron renderer's localStorage entries (key, value), or None when there is no store.
///
/// Chromium's layout (components/services/storage/dom_storage): one LevelDB with the
/// bytewise comparator; an entry of an origin is the key `_<origin>\0<key>` with the
/// value `<value>`, where both strings carry a format byte: 0 for UTF-16LE, 1 for Latin-1.
/// `META:` / `METAACCESS:` / `VERSION` rows are bookkeeping. The files are loaded into
/// an in-memory environment: opening a LevelDB replays and compacts its log, and that
/// must not happen in the Electron profile (Electron may even be running).
pub fn read_electron_local_storage(user_data: &Path) -> Result<Option<Vec<(String, String)>>, String> {
    let dir = user_data.join("Local Storage").join("leveldb");
    if !dir.join("CURRENT").is_file() {
        return Ok(None);
    }
    let env = rusty_leveldb::MemEnv::new();
    let db_dir = Path::new("db");
    let entries = std::fs::read_dir(&dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // The database's own files; LOCK and the info LOGs are left out.
        let wanted = name == "CURRENT" || name.starts_with("MANIFEST-") || name.ends_with(".log") || name.ends_with(".ldb") || name.ends_with(".sst");
        if !wanted || !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        let bytes = std::fs::read(entry.path()).map_err(|error| format!("{}: {error}", entry.path().display()))?;
        use rusty_leveldb::env::Env;
        let mut file = env.open_writable_file(&db_dir.join(&name)).map_err(|error| error.to_string())?;
        std::io::Write::write_all(&mut file, &bytes).map_err(|error| error.to_string())?;
    }
    let options = rusty_leveldb::Options { env: std::rc::Rc::new(Box::new(env)), create_if_missing: false, ..rusty_leveldb::Options::default() };
    let mut db = rusty_leveldb::DB::open(db_dir, options).map_err(|error| error.to_string())?;
    let mut iter = db.new_iter().map_err(|error| error.to_string())?;
    let mut prefix = Vec::with_capacity(ELECTRON_ORIGIN.len() + 2);
    prefix.push(b'_');
    prefix.extend_from_slice(ELECTRON_ORIGIN.as_bytes());
    prefix.push(0);
    use rusty_leveldb::LdbIterator;
    iter.seek(&prefix);
    let mut found = Vec::new();
    while let Some((key, value)) = iter.current() {
        let Some(name) = key.strip_prefix(prefix.as_slice()) else { break };
        match (decode_chromium_string(name), decode_chromium_string(&value)) {
            (Some(name), Some(value)) if name != MIGRATED_FLAG => found.push((name, value)),
            (Some(_), Some(_)) => {}
            _ => eprintln!("[codexr-ide] Skipped a localStorage entry in an unknown format."),
        }
        if !iter.advance() {
            break;
        }
    }
    Ok(Some(found))
}

/// A Chromium localStorage string: a format byte, then UTF-16LE (0) or Latin-1 (1).
pub fn decode_chromium_string(bytes: &[u8]) -> Option<String> {
    let (format, body) = bytes.split_first()?;
    match format {
        0 if body.len() % 2 == 0 => {
            let units: Vec<u16> = body.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
            // A lone surrogate cannot be carried in the script's JSON; it becomes U+FFFD.
            Some(String::from_utf16_lossy(&units))
        }
        1 => Some(body.iter().map(|&byte| char::from(byte)).collect()),
        _ => None,
    }
}

/// The main window's initialization script: sets each carried-over key the page does not
/// have yet (a value saved by the Tauri build wins), once, and only on the app's pages.
pub fn injection_script(entries: &[(String, String)]) -> String {
    let data = serde_json::to_string(entries).unwrap_or_else(|_| "[]".to_string());
    let flag = serde_json::to_string(MIGRATED_FLAG).unwrap_or_default();
    format!(
        r#"(() => {{
  // R10 (#488): the Electron build's localStorage, carried over once (src-tauri/src/migration.rs).
  if (location.protocol !== 'codexr:' && location.hostname !== 'codexr.localhost') return;
  try {{
    const store = window.localStorage;
    if (store.getItem({flag}) !== null) return;
    const entries = {data};
    let set = 0;
    for (const [key, value] of entries) {{
      if (store.getItem(key) === null) {{ store.setItem(key, value); set += 1; }}
    }}
    store.setItem({flag}, String(set));
  }} catch (error) {{
    console.error('Code-XR: the Electron build\'s localStorage was not carried over: ' + error);
  }}
}})();
"#
    )
}

// -- The OSCrypt key ----------------------------------------------------------------------------

/// The key Electron's safeStorage (Chromium OSCrypt) sealed secrets with, as the OS holds it:
/// `{ "secret": base64, "source": ... }`. What the secret is depends on the OS:
///
/// - Linux: the password Chromium stored in the Secret Service (libsecret: schema
///   `chrome_libsecret_os_crypt_password_v2`, attribute `application` = the app name) or in
///   KWallet (folder `Chromium Keys`, entry `Chromium Safe Storage`). The AES-128 key is
///   PBKDF2-SHA1 of it (salt `saltysalt`, 1 iteration). `v10` blobs used the fixed password
///   `peanuts` and need nothing from here.
/// - macOS: the Keychain password `<app> Safe Storage` (account `<app> Key`, or `<app>`):
///   PBKDF2-SHA1, 1003 iterations. macOS asks the person whether this app may read it.
/// - Windows: `os_crypt.encrypted_key` in the profile's `Local State`, unprotected with DPAPI:
///   the AES-256-GCM key itself.
pub fn legacy_secret_key(user_data: &Path) -> Result<Value, String> {
    let (secret, source) = os_secret(user_data)?;
    use base64::Engine;
    Ok(json!({ "secret": base64::engine::general_purpose::STANDARD.encode(secret), "source": source }))
}

#[cfg(target_os = "linux")]
fn os_secret(_user_data: &Path) -> Result<(Vec<u8>, &'static str), String> {
    match libsecret_password() {
        Ok(secret) => Ok((secret, "libsecret")),
        Err(libsecret) => kwallet_password().map(|secret| (secret, "kwallet")).map_err(|kwallet| format!("Secret Service: {libsecret}; KWallet: {kwallet}")),
    }
}

#[cfg(target_os = "linux")]
fn libsecret_password() -> Result<Vec<u8>, String> {
    use dbus_secret_service::{EncryptionType, SecretService};
    use std::collections::HashMap;
    let service = SecretService::connect(EncryptionType::Dh).map_err(|error| error.to_string())?;
    // v2 first (what Chromium writes now), then the schema it used before.
    for schema in ["chrome_libsecret_os_crypt_password_v2", "chrome_libsecret_os_crypt_password_v1"] {
        let attributes = HashMap::from([("xdg:schema", schema), ("application", ELECTRON_APP_NAME)]);
        let found = service.search_items(attributes).map_err(|error| error.to_string())?;
        if let Some(item) = found.unlocked.first() {
            return item.get_secret().map_err(|error| error.to_string());
        }
        if let Some(item) = found.locked.first() {
            item.unlock().map_err(|error| error.to_string())?;
            return item.get_secret().map_err(|error| error.to_string());
        }
    }
    Err(format!("no entry for {ELECTRON_APP_NAME}"))
}

#[cfg(target_os = "linux")]
fn kwallet_password() -> Result<Vec<u8>, String> {
    use dbus::blocking::Connection;
    use std::time::Duration;
    let connection = Connection::new_session().map_err(|error| error.to_string())?;
    let mut last_error = String::from("no KWallet daemon");
    for (name, path) in [("org.kde.kwalletd6", "/modules/kwalletd6"), ("org.kde.kwalletd5", "/modules/kwalletd5")] {
        let proxy = connection.with_proxy(name, path, Duration::from_secs(30));
        let wallet: Result<(String,), _> = proxy.method_call("org.kde.KWallet", "networkWallet", ());
        let wallet = match wallet {
            Ok((wallet,)) => wallet,
            Err(error) if error.name() == Some("org.freedesktop.DBus.Error.ServiceUnknown") => continue,
            Err(error) => {
                last_error = error.to_string();
                continue;
            }
        };
        let app_id = ELECTRON_APP_NAME.to_string();
        let (handle,): (i32,) = proxy.method_call("org.kde.KWallet", "open", (wallet, 0i64, app_id.clone())).map_err(|error| error.to_string())?;
        if handle < 0 {
            return Err("the wallet did not open".to_string());
        }
        let password: Result<(String,), _> =
            proxy.method_call("org.kde.KWallet", "readPassword", (handle, "Chromium Keys", "Chromium Safe Storage", app_id.clone()));
        let _: Result<(i32,), _> = proxy.method_call("org.kde.KWallet", "close", (handle, false, app_id));
        let (password,) = password.map_err(|error| error.to_string())?;
        if password.is_empty() {
            return Err("no Chromium Safe Storage entry".to_string());
        }
        return Ok(password.into_bytes());
    }
    Err(last_error)
}

#[cfg(target_os = "macos")]
fn os_secret(_user_data: &Path) -> Result<(Vec<u8>, &'static str), String> {
    let service = format!("{ELECTRON_APP_NAME} Safe Storage");
    let mut errors = Vec::new();
    for account in [format!("{ELECTRON_APP_NAME} Key"), ELECTRON_APP_NAME.to_string()] {
        let entry = keyring::Entry::new(&service, &account).map_err(|error| error.to_string())?;
        match entry.get_password() {
            Ok(password) => return Ok((password.into_bytes(), "keychain")),
            Err(error) => errors.push(format!("{account}: {error}")),
        }
    }
    Err(format!("Keychain {service}: {}", errors.join("; ")))
}

#[cfg(windows)]
fn os_secret(user_data: &Path) -> Result<(Vec<u8>, &'static str), String> {
    let file = user_data.join("Local State");
    let text = std::fs::read_to_string(&file).map_err(|error| format!("{}: {error}", file.display()))?;
    let encoded = local_state_key(&text)?;
    Ok((dpapi_unprotect(&encoded)?, "dpapi"))
}

/// `os_crypt.encrypted_key` of a `Local State` file, decoded, without its `DPAPI` prefix.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn local_state_key(local_state: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let state: Value = serde_json::from_str(local_state).map_err(|error| format!("Local State: {error}"))?;
    let encoded = state.pointer("/os_crypt/encrypted_key").and_then(Value::as_str).ok_or("Local State has no os_crypt.encrypted_key")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|error| error.to_string())?;
    bytes.strip_prefix(b"DPAPI").map(<[u8]>::to_vec).ok_or_else(|| "the key is not DPAPI-protected".to_string())
}

#[cfg(windows)]
fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: u32::try_from(data.len()).map_err(|error| error.to_string())?, pbData: data.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // SAFETY: `input` points at `data` for the call; DPAPI only reads it. On success `output`
    // holds a buffer DPAPI allocated with LocalAlloc, copied out and freed here.
    let ok = unsafe {
        CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(format!("DPAPI could not unprotect the key ({})", std::io::Error::last_os_error()));
    }
    // SAFETY: DPAPI returned `cbData` readable bytes at `pbData`.
    let key = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    // SAFETY: the buffer came from DPAPI's LocalAlloc and is not used after this.
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(key)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn os_secret(_user_data: &Path) -> Result<(Vec<u8>, &'static str), String> {
    Err("not supported on this OS".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_profile() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("test").join("fixtures").join("electron-profile")
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codexr-migration-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_the_app_origin_of_a_store_written_by_electron() {
        // Written by Electron 45 (test/fixtures/electron-profile): two runs, the second
        // overwriting, deleting and adding keys, and a key of another origin.
        let entries = read_electron_local_storage(&fixture_profile()).unwrap().unwrap();
        let get = |key: &str| entries.iter().find(|(name, _)| name == key).map(|(_, value)| value.as_str());
        assert_eq!(get("codexr.layout"), Some(r#"{"sideBarWidth":333}"#));
        assert_eq!(get("codexr.unicode"), Some("ñandú ✓ 😀"));
        assert_eq!(get("codexr.latin1"), Some("café"));
        assert_eq!(get("codexr.big.0"), Some("small now"));
        assert_eq!(get("codexr.big.1"), None, "removed by the second run");
        assert_eq!(get(""), Some("empty key"));
        assert_eq!(get("codexr.old"), None, "a deleted key stays deleted");
        assert!(entries.iter().all(|(_, value)| value != "other origin"));
        assert_eq!(entries.len(), 5);
    }

    #[test]
    fn reading_leaves_the_electron_files_as_they_were() {
        let dir = fixture_profile().join("Local Storage").join("leveldb");
        let before: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|entry| (entry.file_name(), std::fs::read(entry.path()).unwrap())).collect();
        read_electron_local_storage(&fixture_profile()).unwrap();
        let mut after: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|entry| (entry.file_name(), std::fs::read(entry.path()).unwrap())).collect();
        let mut before = before;
        before.sort();
        after.sort();
        assert_eq!(before, after);
    }

    #[test]
    fn reads_tables_as_well_as_the_log() {
        // A store whose entries were compacted into a table (.ldb), as a long-used profile has.
        let profile = scratch("tables");
        let dir = profile.join("Local Storage").join("leveldb");
        std::fs::create_dir_all(&dir).unwrap();
        let env = rusty_leveldb::MemEnv::new();
        let env: std::rc::Rc<Box<dyn rusty_leveldb::env::Env>> = std::rc::Rc::new(Box::new(env));
        {
            let options = rusty_leveldb::Options { env: env.clone(), ..rusty_leveldb::Options::default() };
            let mut db = rusty_leveldb::DB::open("db", options).unwrap();
            db.put(b"VERSION", b"1").unwrap();
            db.put(b"_codexr://app\0\x01codexr.layout", b"\x01{\"sideBarWidth\":300}").unwrap();
            db.put(b"_codexr://app\0\x01codexr.tabs:/p", b"\x00{\0}\0").unwrap();
            db.put(b"_codexr://app2\0\x01codexr.layout", b"\x01not ours").unwrap();
            db.compact_range(b"\0", b"\xff").unwrap();
            db.put(b"_codexr://app\0\x01codexr.layout", b"\x01{\"sideBarWidth\":333}").unwrap();
            db.flush().unwrap();
        }
        for name in env.children(Path::new("db")).unwrap() {
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut env.open_sequential_file(&Path::new("db").join(&name)).unwrap(), &mut bytes).unwrap();
            std::fs::write(dir.join(&name), bytes).unwrap();
        }
        assert!(std::fs::read_dir(&dir).unwrap().flatten().any(|entry| entry.file_name().to_string_lossy().ends_with(".ldb")));
        let entries = read_electron_local_storage(&profile).unwrap().unwrap();
        assert_eq!(entries, vec![("codexr.layout".to_string(), r#"{"sideBarWidth":333}"#.to_string()), ("codexr.tabs:/p".to_string(), "{}".to_string())]);
        std::fs::remove_dir_all(&profile).unwrap();
    }

    /// A real profile, given by path: `CODEXR_ELECTRON_PROFILE=<userData> cargo test -- --ignored real_profile --nocapture`.
    #[test]
    #[ignore]
    fn real_profile() {
        let profile = PathBuf::from(std::env::var_os("CODEXR_ELECTRON_PROFILE").expect("CODEXR_ELECTRON_PROFILE"));
        for (key, value) in read_electron_local_storage(&profile).unwrap().unwrap_or_default() {
            let shown: String = value.chars().take(60).collect();
            println!("{key} = {shown} ({} chars)", value.chars().count());
        }
    }

    #[test]
    fn no_store_is_none() {
        let profile = scratch("none");
        assert_eq!(read_electron_local_storage(&profile).unwrap(), None);
        std::fs::remove_dir_all(&profile).unwrap();
    }

    #[test]
    fn decodes_both_string_formats() {
        assert_eq!(decode_chromium_string(b"\x01caf\xe9").as_deref(), Some("café"));
        assert_eq!(decode_chromium_string(b"\x00\x3d\xd8\x00\xde").as_deref(), Some("😀"));
        assert_eq!(decode_chromium_string(b"\x00a").as_deref(), None);
        assert_eq!(decode_chromium_string(b"\x02x"), None);
        assert_eq!(decode_chromium_string(b""), None);
    }

    #[test]
    fn the_script_carries_any_text_as_json() {
        let entries = vec![("k'\"</script>".to_string(), "\u{2028}line\nnext\\".to_string())];
        let script = injection_script(&entries);
        let start = script.find("const entries = ").unwrap() + "const entries = ".len();
        let end = start + script[start..].find(";\n").unwrap();
        let parsed: Vec<(String, String)> = serde_json::from_str(&script[start..end]).unwrap();
        assert_eq!(parsed, entries);
        assert!(script.contains("codexr.migratedFromElectron"));
    }

    #[test]
    fn each_step_runs_once() {
        let profile = scratch("marker");
        let leveldb = fixture_profile().join("Local Storage").join("leveldb");
        let target = profile.join("Local Storage").join("leveldb");
        std::fs::create_dir_all(&target).unwrap();
        for entry in std::fs::read_dir(&leveldb).unwrap().flatten() {
            std::fs::copy(entry.path(), target.join(entry.file_name())).unwrap();
        }
        let first = Migration::start(&profile, true);
        assert!(first.main_window_script().is_some());
        assert!(!profile.join(MARKER_FILE).exists(), "recorded only once the page ran the script");
        first.main_page_loaded();
        assert!(first.main_window_script().is_none());
        first.record("secrets", json!({ "done": true })).unwrap();
        let marker: Value = serde_json::from_str(&std::fs::read_to_string(profile.join(MARKER_FILE)).unwrap()).unwrap();
        assert_eq!(marker["localStorage"]["entries"], 5);
        assert_eq!(marker["secrets"]["done"], true);
        let second = Migration::start(&profile, true);
        assert!(second.main_window_script().is_none());
        assert_eq!(second.get()["secrets"]["done"], true);
        // A benchmark run neither reads nor writes anything.
        std::fs::remove_file(profile.join(MARKER_FILE)).unwrap();
        let bench = Migration::start(&profile, false);
        assert!(bench.main_window_script().is_none());
        bench.record("secrets", json!({})).unwrap();
        assert!(!profile.join(MARKER_FILE).exists());
        std::fs::remove_dir_all(&profile).unwrap();
    }

    #[test]
    fn a_profile_without_electron_data_is_recorded_at_once() {
        let profile = scratch("fresh");
        let migration = Migration::start(&profile, true);
        assert!(migration.main_window_script().is_none());
        assert_eq!(migration.get()["localStorage"]["source"], "none");
        std::fs::remove_dir_all(&profile).unwrap();
    }

    #[test]
    fn finds_the_dpapi_key_in_local_state() {
        assert_eq!(local_state_key(r#"{"os_crypt":{"encrypted_key":"RFBBUElrZXk="}}"#).unwrap(), b"key");
        assert!(local_state_key(r#"{"os_crypt":{"encrypted_key":"a2V5"}}"#).is_err());
        assert!(local_state_key(r#"{"uninstall_metrics":{}}"#).is_err());
    }
}
