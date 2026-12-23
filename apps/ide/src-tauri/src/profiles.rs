//! Shell profiles for the terminal panel (#137, served in Rust since #485):
//! the port of src/main/terminal/shellProfiles.ts and profileRegistry.ts.
//! Which shells exist on this machine, in the order the default is picked
//! from, plus the custom profiles the person saved; the default and the
//! custom profiles are kept in `terminal-settings.json` in the user-data
//! folder, the same file and keys as the Node implementation, so both
//! shells share it. Detection is pure (the file system, the environment and
//! the Windows registry are passed in), so every OS is tested on every OS.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

pub const MAX_CUSTOM_PROFILES: usize = 20;
pub const MAX_PROFILE_ARGS: usize = 32;
const MAX_ARG_LENGTH: usize = 1024;
/// Where Git for Windows records its install folder.
pub const GIT_FOR_WINDOWS_KEY: &str = r"HKLM\SOFTWARE\GitForWindows";
const DEFAULT_KEY: &str = "defaultProfile";
const CUSTOM_KEY: &str = "customProfiles";

#[derive(Clone, Debug, PartialEq)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
    pub custom: bool,
}

impl Profile {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "path": self.path, "args": self.args, "source": if self.custom { "custom" } else { "detected" } })
    }

    /// A profile the sidecar describes (a task's or a program's terminal, `TerminalProfile`).
    pub fn from_json(value: &Value) -> Option<Self> {
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
        let args =
            value.get("args").and_then(Value::as_array).map(|args| args.iter().filter_map(|a| a.as_str().map(str::to_string)).collect()).unwrap_or_default();
        Some(Self { id: text("id")?, name: text("name")?, path: text("path")?, args, custom: value.get("source").and_then(Value::as_str) == Some("custom") })
    }
}

/// What detection reads from the machine.
pub struct Detection<'a> {
    pub windows: bool,
    pub mac: bool,
    pub env: &'a dyn Fn(&str) -> Option<String>,
    pub exists: &'a dyn Fn(&str) -> bool,
    pub read_registry: &'a dyn Fn(&str, &str) -> Option<String>,
}

struct Candidate {
    id: &'static str,
    name: String,
    paths: Vec<String>,
    args: Vec<String>,
}

fn win_join(base: &str, parts: &[&str]) -> String {
    let mut out = base.trim_end_matches(['\\', '/']).to_string();
    for part in parts {
        out.push('\\');
        out.push_str(part);
    }
    out
}

fn is_win_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/')) || path.starts_with("\\\\")
}

fn windows_candidates(detection: &Detection) -> Vec<Candidate> {
    let env = detection.env;
    let program_files = env("ProgramW6432").or_else(|| env("ProgramFiles")).unwrap_or_else(|| r"C:\Program Files".into());
    let program_files_x86 = env("ProgramFiles(x86)").unwrap_or_else(|| r"C:\Program Files (x86)".into());
    let local_app_data = env("LOCALAPPDATA");
    let system_root = env("SystemRoot").or_else(|| env("windir")).unwrap_or_else(|| r"C:\Windows".into());
    let system32 = win_join(&system_root, &["System32"]);
    let git_install = (detection.read_registry)(GIT_FOR_WINDOWS_KEY, "InstallPath").filter(|path| is_win_absolute(path));
    let mut git_bash = Vec::new();
    if let Some(install) = git_install {
        git_bash.push(win_join(&install, &["bin", "bash.exe"]));
    }
    git_bash.push(win_join(&program_files, &["Git", "bin", "bash.exe"]));
    git_bash.push(win_join(&program_files_x86, &["Git", "bin", "bash.exe"]));
    if let Some(local) = &local_app_data {
        git_bash.push(win_join(local, &["Programs", "Git", "bin", "bash.exe"]));
    }
    let mut pwsh = vec![win_join(&program_files, &["PowerShell", "7", "pwsh.exe"]), win_join(&program_files, &["PowerShell", "7-preview", "pwsh.exe"])];
    if let Some(local) = &local_app_data {
        pwsh.push(win_join(local, &["Microsoft", "WindowsApps", "pwsh.exe"]));
    }
    let mut cmd = Vec::new();
    if let Some(com_spec) = env("ComSpec").filter(|path| is_win_absolute(path)) {
        cmd.push(com_spec);
    }
    cmd.push(win_join(&system32, &["cmd.exe"]));
    vec![
        // Git Bash as a login, interactive shell: what its own shortcut starts, so ~/.bash_profile runs.
        Candidate { id: "git-bash", name: "Git Bash".into(), paths: git_bash, args: vec!["--login".into(), "-i".into()] },
        Candidate { id: "pwsh", name: "PowerShell".into(), paths: pwsh, args: Vec::new() },
        Candidate {
            id: "powershell",
            name: "Windows PowerShell".into(),
            paths: vec![win_join(&system32, &["WindowsPowerShell", "v1.0", "powershell.exe"])],
            args: Vec::new(),
        },
        Candidate { id: "cmd", name: "Command Prompt".into(), paths: cmd, args: Vec::new() },
        Candidate { id: "wsl", name: "WSL".into(), paths: vec![win_join(&system32, &["wsl.exe"])], args: Vec::new() },
    ]
}

fn posix_basename(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

fn posix_candidates(detection: &Detection) -> Vec<(String, Candidate)> {
    // macOS terminals start login shells (Terminal.app, VS Code); Linux ones do not.
    let args: Vec<String> = if detection.mac { vec!["-l".into()] } else { Vec::new() };
    let mut files = Vec::new();
    if let Some(shell) = (detection.env)("SHELL").filter(|shell| shell.starts_with('/')) {
        files.push(shell);
    }
    files.push("/bin/bash".into());
    files.push("/bin/sh".into());
    files
        .into_iter()
        .map(|file| {
            let name = posix_basename(&file).to_string();
            (name.clone(), Candidate { id: "", name, paths: vec![file], args: args.clone() })
        })
        .collect()
}

/// Detected profiles, most preferred first.
pub fn detect_profiles(detection: &Detection) -> Vec<Profile> {
    let candidates: Vec<(String, Candidate)> = if detection.windows {
        windows_candidates(detection).into_iter().map(|candidate| (candidate.id.to_string(), candidate)).collect()
    } else {
        posix_candidates(detection)
    };
    let mut profiles = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut seen_paths = HashSet::new();
    for (id, candidate) in candidates {
        if seen_ids.contains(&id) {
            continue;
        }
        for file in &candidate.paths {
            let key = if detection.windows { file.to_lowercase() } else { file.clone() };
            if seen_paths.contains(&key) || !(detection.exists)(file) {
                continue;
            }
            seen_ids.insert(id.clone());
            seen_paths.insert(key);
            profiles.push(Profile { id: id.clone(), name: candidate.name.clone(), path: file.clone(), args: candidate.args.clone(), custom: false });
            break;
        }
    }
    profiles
}

/// True for an argument list a custom profile may carry.
pub fn is_valid_args(args: &[String]) -> bool {
    args.len() <= MAX_PROFILE_ARGS && args.iter().all(|arg| arg.encode_utf16().count() <= MAX_ARG_LENGTH && !arg.contains('\0'))
}

/// Splits the arguments typed for a custom profile, shell-style without expansion.
pub fn split_args(text: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_arg = false;
    let mut quote: Option<char> = None;
    for c in text.chars() {
        if let Some(open) = quote {
            if c == open {
                quote = None;
            } else {
                current.push(c);
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
            in_arg = true;
        } else if c.is_whitespace() {
            if in_arg {
                args.push(std::mem::take(&mut current));
                in_arg = false;
            }
        } else {
            current.push(c);
            in_arg = true;
        }
    }
    if let Some(open) = quote {
        return Err(format!("Unbalanced {open} in the arguments."));
    }
    if in_arg {
        args.push(current);
    }
    if !is_valid_args(&args) {
        return Err(format!("At most {MAX_PROFILE_ARGS} arguments of up to {MAX_ARG_LENGTH} characters, without NUL."));
    }
    Ok(args)
}

fn is_custom_id(id: &str) -> bool {
    id.strip_prefix("custom-")
        .is_some_and(|rest| !rest.is_empty() && rest.len() <= 64 && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

/// Custom profiles from the settings file; anything malformed is dropped.
pub fn parse_custom_profiles(data: Option<&Value>, windows: bool) -> Vec<Profile> {
    let Some(list) = data.and_then(Value::as_array) else { return Vec::new() };
    let mut profiles = Vec::new();
    let mut ids = HashSet::new();
    for item in list.iter().take(MAX_CUSTOM_PROFILES) {
        let text = |key: &str| item.get(key).and_then(Value::as_str);
        let (Some(id), Some(name), Some(file)) = (text("id"), text("name"), text("path")) else { continue };
        let Some(args) =
            item.get("args").and_then(Value::as_array).and_then(|args| args.iter().map(|a| a.as_str().map(str::to_string)).collect::<Option<Vec<String>>>())
        else {
            continue;
        };
        let absolute = if windows { is_win_absolute(file) } else { file.starts_with('/') };
        if !is_custom_id(id)
            || ids.contains(id)
            || name.is_empty()
            || name.encode_utf16().count() > 200
            || file.contains('\0')
            || !absolute
            || !is_valid_args(&args)
        {
            continue;
        }
        ids.insert(id.to_string());
        profiles.push(Profile { id: id.into(), name: name.into(), path: file.into(), args, custom: true });
    }
    profiles
}

/// A display name for a custom profile: the executable's name without its extension.
pub fn custom_profile_name(file: &str, windows: bool) -> String {
    let base = if windows { file.rsplit(['\\', '/']).next().unwrap_or(file) } else { posix_basename(file) };
    let lower = base.to_lowercase();
    for extension in [".exe", ".cmd", ".bat", ".com"] {
        if lower.ends_with(extension) && base.len() > extension.len() {
            return base[..base.len() - extension.len()].to_string();
        }
    }
    base.to_string()
}

/// The profile list the renderer gets (`TerminalProfileList`).
pub fn profile_list(profiles: &[Profile], saved_default: Option<&Value>) -> Value {
    let default = saved_default
        .and_then(Value::as_str)
        .filter(|id| profiles.iter().any(|p| p.id == *id))
        .map(str::to_string)
        .or_else(|| profiles.first().map(|p| p.id.clone()));
    json!({ "profiles": profiles.iter().map(Profile::to_json).collect::<Vec<_>>(), "defaultProfileId": default })
}

/// `terminal-settings.json`: a JSON object rewritten whole through a temporary file (jsonStore.ts).
pub struct SettingsFile {
    file: Option<PathBuf>,
    data: Mutex<Map<String, Value>>,
}

impl SettingsFile {
    pub fn open(file: Option<PathBuf>) -> Self {
        let data = file
            .as_ref()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default();
        Self { file, data: Mutex::new(data) }
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        self.data.lock().unwrap().get(key).cloned()
    }

    pub fn update(&self, key: &str, value: Option<Value>) -> Result<(), String> {
        let mut data = self.data.lock().unwrap();
        match value {
            Some(value) => data.insert(key.to_string(), value),
            None => data.remove(key),
        };
        let Some(file) = &self.file else { return Ok(()) };
        let text = format!("{}\n", serde_json::to_string_pretty(&Value::Object(data.clone())).map_err(|error| error.to_string())?);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let temporary = file.with_extension(format!("json.{}.tmp", std::process::id()));
        std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
        std::fs::rename(&temporary, file).map_err(|error| error.to_string())
    }
}

/// The profiles of this machine: detected (again on every listing, so a shell installed while
/// the IDE runs shows up) plus custom ones, and the saved default.
pub struct ProfileRegistry {
    store: SettingsFile,
}

impl ProfileRegistry {
    pub fn new(store: SettingsFile) -> Self {
        Self { store }
    }

    fn custom(&self) -> Vec<Profile> {
        parse_custom_profiles(self.store.get(CUSTOM_KEY).as_ref(), cfg!(windows))
    }

    fn all(&self) -> Vec<Profile> {
        let mut profiles = detect_machine_profiles();
        profiles.extend(self.custom());
        profiles
    }

    pub fn list(&self) -> Value {
        profile_list(&self.all(), self.store.get(DEFAULT_KEY).as_ref())
    }

    /// The profile for `id` (null: the default). Refuses anything not listed.
    pub fn resolve(&self, id: &Value) -> Result<Profile, String> {
        let profiles = self.all();
        let list = profile_list(&profiles, self.store.get(DEFAULT_KEY).as_ref());
        let wanted = if id.is_null() { list["defaultProfileId"].as_str().map(str::to_string) } else { id.as_str().map(str::to_string) };
        match wanted.and_then(|wanted| profiles.into_iter().find(|p| p.id == wanted)) {
            Some(profile) => Ok(profile),
            None if list["profiles"].as_array().is_none_or(Vec::is_empty) => Err("No shell was found on this machine.".into()),
            None => Err("Unknown terminal profile.".into()),
        }
    }

    pub fn set_default(&self, id: &Value) -> Result<Value, String> {
        let wanted = Value::String(id.as_str().unwrap_or("").to_string());
        let profile = self.resolve(&wanted)?;
        self.store.update(DEFAULT_KEY, Some(Value::String(profile.id)))?;
        Ok(self.list())
    }

    /// Saves a custom profile: only with a path from a native dialog and arguments the person confirmed.
    pub fn add_custom(&self, file: &str, args: Vec<String>) -> Result<Value, String> {
        let custom = self.custom();
        if custom.len() >= MAX_CUSTOM_PROFILES {
            return Err(format!("At most {MAX_CUSTOM_PROFILES} custom profiles."));
        }
        if !is_valid_args(&args) {
            return Err("Invalid arguments.".into());
        }
        let mut list: Vec<Value> = custom.iter().map(stored).collect();
        list.push(json!({ "id": format!("custom-{}", random_uuid()), "name": custom_profile_name(file, cfg!(windows)), "path": file, "args": args }));
        self.store.update(CUSTOM_KEY, Some(Value::Array(list)))?;
        Ok(self.list())
    }

    pub fn remove_custom(&self, id: &Value) -> Result<Value, String> {
        let custom = self.custom();
        let id = id.as_str().filter(|id| custom.iter().any(|p| p.id == *id)).ok_or("Unknown custom profile.")?;
        let list: Vec<Value> = custom.iter().filter(|p| p.id != id).map(stored).collect();
        self.store.update(CUSTOM_KEY, Some(Value::Array(list)))?;
        if self.store.get(DEFAULT_KEY).as_ref().and_then(Value::as_str) == Some(id) {
            self.store.update(DEFAULT_KEY, None)?;
        }
        Ok(self.list())
    }
}

fn stored(profile: &Profile) -> Value {
    json!({ "id": profile.id, "name": profile.name, "path": profile.path, "args": profile.args })
}

/// A random version-4 UUID, lower case (crypto.randomUUID()).
pub fn random_uuid() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the OS random source");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

/// The environment variable `name`, case-insensitively on Windows.
fn env_value(name: &str) -> Option<String> {
    if let Some(value) = std::env::var_os(name).filter(|value| !value.is_empty()) {
        return Some(value.to_string_lossy().into_owned());
    }
    if cfg!(windows) {
        let lower = name.to_lowercase();
        return std::env::vars_os()
            .find(|(key, value)| key.to_string_lossy().to_lowercase() == lower && !value.is_empty())
            .map(|(_, value)| value.to_string_lossy().into_owned());
    }
    None
}

fn is_file(path: &str) -> bool {
    Path::new(path).is_file()
}

/// `reg query <key> /v <value>` (Windows only); None when missing.
#[cfg(windows)]
fn read_registry(key: &str, value: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("reg.exe").args(["query", key, "/v", value]).creation_flags(CREATE_NO_WINDOW).output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_registry_output(&String::from_utf8_lossy(&output.stdout), value)
}

#[cfg(not(windows))]
fn read_registry(_key: &str, _value: &str) -> Option<String> {
    None
}

/// The value of `name` in `reg query` output (`    InstallPath    REG_SZ    C:\Program Files\Git`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_registry_output(stdout: &str, name: &str) -> Option<String> {
    let line = stdout.lines().find(|line| line.trim_start().starts_with(name))?;
    let index = line.find("REG_SZ").map(|i| i + "REG_SZ".len()).or_else(|| line.find("REG_EXPAND_SZ").map(|i| i + "REG_EXPAND_SZ".len()))?;
    let value = line[index..].trim();
    (!value.is_empty()).then(|| value.to_string())
}

pub fn detect_machine_profiles() -> Vec<Profile> {
    let detection = Detection { windows: cfg!(windows), mac: cfg!(target_os = "macos"), env: &env_value, exists: &is_file, read_registry: &read_registry };
    detect_profiles(&detection)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn detect(windows: bool, mac: bool, env: &[(&str, &str)], files: &[&str], registry: Option<&str>) -> Vec<Profile> {
        let env: HashMap<String, String> = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let files: Vec<String> = files.iter().map(|f| f.to_string()).collect();
        let registry = registry.map(str::to_string);
        let env_fn = move |name: &str| env.get(name).cloned();
        let exists_fn = move |file: &str| files.iter().any(|f| f == file);
        let registry_fn = move |_: &str, _: &str| registry.clone();
        detect_profiles(&Detection { windows, mac, env: &env_fn, exists: &exists_fn, read_registry: &registry_fn })
    }

    #[test]
    fn detects_posix_shells_with_shell_first() {
        let profiles = detect(false, false, &[("SHELL", "/usr/bin/zsh")], &["/usr/bin/zsh", "/bin/bash", "/bin/sh"], None);
        assert_eq!(profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["zsh", "bash", "sh"]);
        assert!(profiles[0].args.is_empty());
        let mac = detect(false, true, &[("SHELL", "/bin/zsh")], &["/bin/zsh", "/bin/bash"], None);
        assert_eq!(mac[0].args, vec!["-l"]);
        let same = detect(false, false, &[("SHELL", "/bin/bash")], &["/bin/bash"], None);
        assert_eq!(same.len(), 1);
    }

    #[test]
    fn detects_windows_shells_in_preference_order() {
        let files = [
            r"D:\Git\bin\bash.exe",
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            r"C:\Windows\System32\cmd.exe",
        ];
        let profiles = detect(true, false, &[("ProgramFiles", r"C:\Program Files"), ("SystemRoot", r"C:\Windows")], &files, Some(r"D:\Git"));
        assert_eq!(profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["git-bash", "pwsh", "powershell", "cmd"]);
        assert_eq!(profiles[0].path, r"D:\Git\bin\bash.exe");
        assert_eq!(profiles[0].args, vec!["--login", "-i"]);
    }

    #[test]
    fn splits_arguments_without_expansion() {
        assert_eq!(split_args(r#"-l "a b" 'c d' e"#).unwrap(), vec!["-l", "a b", "c d", "e"]);
        assert_eq!(split_args(r#""""#).unwrap(), vec![""]);
        assert!(split_args("'open").unwrap_err().contains("Unbalanced"));
        assert!(split_args(&"a ".repeat(40)).is_err());
    }

    #[test]
    fn parses_only_well_formed_custom_profiles() {
        let data = json!([
            { "id": "custom-1a", "name": "fish", "path": "/usr/bin/fish", "args": ["-l"] },
            { "id": "custom-1a", "name": "dup", "path": "/bin/x", "args": [] },
            { "id": "other", "name": "bad", "path": "/bin/x", "args": [] },
            { "id": "custom-2", "name": "rel", "path": "bin/x", "args": [] },
            { "id": "custom-3", "name": "args", "path": "/bin/x", "args": [1] },
        ]);
        let profiles = parse_custom_profiles(Some(&data), false);
        assert_eq!(profiles.len(), 1);
        assert!(profiles[0].custom);
        assert_eq!(custom_profile_name(r"C:\x\nu.EXE", true), "nu");
        assert_eq!(custom_profile_name("/usr/bin/fish", false), "fish");
    }

    #[test]
    fn keeps_the_saved_default_while_it_is_listed() {
        let profiles = vec![
            Profile { id: "bash".into(), name: "bash".into(), path: "/bin/bash".into(), args: vec![], custom: false },
            Profile { id: "sh".into(), name: "sh".into(), path: "/bin/sh".into(), args: vec![], custom: false },
        ];
        assert_eq!(profile_list(&profiles, Some(&json!("sh")))["defaultProfileId"], "sh");
        assert_eq!(profile_list(&profiles, Some(&json!("gone")))["defaultProfileId"], "bash");
        assert_eq!(profile_list(&[], None)["defaultProfileId"], Value::Null);
    }

    #[test]
    fn stores_defaults_and_custom_profiles_across_restarts() {
        let dir = crate::workspace::tests::Scratch::new("profiles");
        let file = dir.0.join("terminal-settings.json");
        let registry = ProfileRegistry::new(SettingsFile::open(Some(file.clone())));
        let first = registry.list();
        let detected = first["profiles"].as_array().unwrap().len();
        let shell = if cfg!(windows) { r"C:\opt\shell\nu.exe" } else { "/opt/shell/nu" };
        let added = registry.add_custom(shell, vec!["-i".into()]).unwrap();
        let custom = added["profiles"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(custom["source"], "custom");
        assert_eq!(custom["name"], "nu");
        let id = custom["id"].clone();
        assert!(is_custom_id(id.as_str().unwrap()));
        registry.set_default(&id).unwrap();
        let reopened = ProfileRegistry::new(SettingsFile::open(Some(file)));
        assert_eq!(reopened.list()["defaultProfileId"], id);
        assert_eq!(reopened.resolve(&Value::Null).unwrap().path, shell);
        assert_eq!(reopened.resolve(&json!("nope")).unwrap_err(), "Unknown terminal profile.");
        let removed = reopened.remove_custom(&id).unwrap();
        assert_eq!(removed["profiles"].as_array().unwrap().len(), detected);
        assert!(reopened.remove_custom(&id).is_err());
    }

    #[test]
    fn reads_a_registry_value() {
        let out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows\r\n    InstallPath    REG_SZ    C:\\Program Files\\Git\r\n";
        assert_eq!(parse_registry_output(out, "InstallPath").as_deref(), Some(r"C:\Program Files\Git"));
        assert_eq!(parse_registry_output("", "InstallPath"), None);
    }

    const WINDOWS_ENV: &[(&str, &str)] = &[
        ("ProgramFiles", r"C:\Program Files"),
        ("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        ("LOCALAPPDATA", r"C:\Users\ada\AppData\Local"),
        ("SystemRoot", r"C:\Windows"),
    ];
    const POWERSHELL: &str = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
    const CMD: &str = r"C:\Windows\System32\cmd.exe";

    fn ids(profiles: &[Profile]) -> Vec<&str> {
        profiles.iter().map(|p| p.id.as_str()).collect()
    }

    #[test]
    fn finds_git_bash_wherever_git_for_windows_installs() {
        let program_files = r"C:\Program Files\Git\bin\bash.exe";
        // A registry value that is not an absolute path is ignored.
        assert_eq!(detect(true, false, WINDOWS_ENV, &[POWERSHELL, CMD, program_files], Some("Git"))[0].path, program_files);
        for path in [r"C:\Program Files (x86)\Git\bin\bash.exe", r"C:\Users\ada\AppData\Local\Programs\Git\bin\bash.exe"] {
            let profiles = detect(true, false, WINDOWS_ENV, &[POWERSHELL, CMD, path], None);
            assert_eq!((profiles[0].id.as_str(), profiles[0].name.as_str(), profiles[0].path.as_str()), ("git-bash", "Git Bash", path));
        }
        // No environment at all: the usual folders.
        assert_eq!(ids(&detect(true, false, &[], &[program_files, CMD], None)), vec!["git-bash", "cmd"]);
    }

    #[test]
    fn lists_the_other_windows_shells_where_they_are() {
        assert_eq!(ids(&detect(true, false, WINDOWS_ENV, &[POWERSHELL, CMD], None)), vec!["powershell", "cmd"]);
        let store = r"C:\Users\ada\AppData\Local\Microsoft\WindowsApps\pwsh.exe";
        assert_eq!(detect(true, false, WINDOWS_ENV, &[POWERSHELL, CMD, store], None)[0].path, store);
        let mut env = WINDOWS_ENV.to_vec();
        env.push(("ComSpec", r"D:\Win\cmd.exe"));
        let only = detect(true, false, &env, &[r"D:\Win\cmd.exe"], None);
        assert_eq!((ids(&only), only[0].path.as_str()), (vec!["cmd"], r"D:\Win\cmd.exe"));
        // WSL is last.
        assert_eq!(ids(&detect(true, false, WINDOWS_ENV, &[r"C:\Windows\System32\wsl.exe", POWERSHELL, CMD], None)), vec!["powershell", "cmd", "wsl"]);
        assert!(detect(true, false, WINDOWS_ENV, &[], None).is_empty());
    }

    #[test]
    fn skips_a_shell_variable_that_cannot_be_used() {
        assert_eq!(ids(&detect(false, false, &[("SHELL", "/usr/bin/fish")], &["/bin/bash", "/bin/sh"], None)), vec!["bash", "sh"]);
        assert_eq!(ids(&detect(false, false, &[("SHELL", "fish")], &["/bin/sh", "fish"], None)), vec!["sh"]);
        assert_eq!(ids(&detect(false, false, &[], &["/bin/sh"], None)), vec!["sh"]);
        // A second bash elsewhere keeps the $SHELL one: ids stay unique.
        let brew = detect(false, true, &[("SHELL", "/opt/homebrew/bin/bash")], &["/opt/homebrew/bin/bash", "/bin/bash", "/bin/sh"], None);
        assert_eq!(ids(&brew), vec!["bash", "sh"]);
        assert_eq!(brew[0].path, "/opt/homebrew/bin/bash");
    }

    #[test]
    fn arguments_keep_quoted_parts_together_and_refuse_nul() {
        assert_eq!(split_args(r#"-c "echo $HOME" --name="x y"z"#).unwrap(), vec!["-c", "echo $HOME", "--name=x yz"]);
        assert!(split_args("").unwrap().is_empty());
        assert!(split_args("a\0b").unwrap_err().contains("NUL"));
        assert!(!is_valid_args(&["x".repeat(2000)]));
    }

    #[test]
    fn a_custom_profile_s_path_is_absolute_on_its_own_os() {
        let data = json!([{ "id": "custom-a", "name": "nu", "path": r"C:\Tools\nu.exe", "args": [] }]);
        assert_eq!(parse_custom_profiles(Some(&data), true).len(), 1);
        assert!(parse_custom_profiles(Some(&data), false).is_empty());
        assert!(parse_custom_profiles(Some(&json!({ "not": "a list" })), false).is_empty());
        assert!(parse_custom_profiles(Some(&json!([null, "text", { "id": "custom-b", "name": "", "path": "/bin/sh", "args": [] }])), false).is_empty());
    }

    #[test]
    fn only_a_listed_profile_becomes_the_default_and_a_removed_one_stops_being_it() {
        let registry = ProfileRegistry::new(SettingsFile::open(None));
        assert!(registry.set_default(&json!("/bin/sh")).is_err());
        assert!(registry.resolve(&json!({ "path": "/bin/sh" })).is_err());
        assert!(registry.remove_custom(&json!("bash")).unwrap_err().contains("Unknown custom profile"));
        let before = registry.list()["defaultProfileId"].clone();
        let added = registry.add_custom(if cfg!(windows) { r"C:\x\fish.exe" } else { "/x/fish" }, Vec::new()).unwrap();
        let id = added["profiles"].as_array().unwrap().last().unwrap()["id"].clone();
        assert_eq!(registry.set_default(&id).unwrap()["defaultProfileId"], id);
        assert_eq!(registry.remove_custom(&id).unwrap()["defaultProfileId"], before);
    }
}
