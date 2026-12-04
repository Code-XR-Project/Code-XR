//! The display language the core opens the main window in (#480), before the
//! sidecar has decided it: the renderer reads `?locale=` to draw in it from the
//! first paint (CI13, #405), and the window loads while the sidecar boots.
//!
//! The guess is the sidecar's own last decision, which it keeps in the app's
//! cache folder (`startup-locale`), so the `locale` setting and the OS are read
//! in one place only (src/main/displayLanguage.ts). With no such file (first
//! start, or a benchmark run, whose settings are its own) it is the first
//! language of the environment, as the sidecar reads it (LANGUAGE, LC_ALL,
//! LANG). The sidecar checks the guess and reloads the page in its own
//! decision when they differ, so a wrong guess costs time, never the language.

use std::path::Path;

pub const LOCALE_FILE: &str = "startup-locale";

/// A language tag's primary subtag, if it looks like one (`es_ES.UTF-8` -> `es`).
fn language_of(tag: &str) -> Option<String> {
    let language = tag.trim().split(['-', '_', '.', '@']).next()?.to_ascii_lowercase();
    let valid = (2..=8).contains(&language.len()) && language.bytes().all(|byte| byte.is_ascii_lowercase());
    (valid && language != "c" && language != "posix").then_some(language)
}

/// The first language of the environment, read like tauriHost.ts's
/// getPreferredSystemLanguages: the first of LANGUAGE, LC_ALL, LANG that is set.
pub fn environment_language(get: impl Fn(&str) -> Option<String>) -> Option<String> {
    let value = ["LANGUAGE", "LC_ALL", "LANG"].iter().find_map(|name| get(name))?;
    value.split(':').find_map(language_of)
}

pub fn initial_locale(cache_dir: Option<&Path>, bench: bool) -> String {
    let remembered = if bench { None } else { cache_dir.and_then(|dir| std::fs::read_to_string(dir.join(LOCALE_FILE)).ok()) };
    remembered
        .as_deref()
        .and_then(language_of)
        .or_else(|| environment_language(|name| std::env::var(name).ok()))
        .unwrap_or_else(|| "en".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_environment_like_the_sidecar() {
        let env = |pairs: &'static [(&'static str, &'static str)]| move |name: &str| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| value.to_string());
        assert_eq!(environment_language(env(&[("LANG", "es_ES.UTF-8")])).as_deref(), Some("es"));
        assert_eq!(environment_language(env(&[("LANGUAGE", "C:es"), ("LANG", "en_US.UTF-8")])).as_deref(), Some("es"));
        assert_eq!(environment_language(env(&[("LC_ALL", "C.UTF-8")])), None);
        assert_eq!(environment_language(env(&[])), None);
        // A set LANGUAGE wins even when empty, as `??` does in tauriHost.ts.
        assert_eq!(environment_language(env(&[("LANGUAGE", ""), ("LANG", "es_ES")])), None);
    }

    #[test]
    fn prefers_the_sidecar_s_last_decision_except_in_a_benchmark() {
        let dir = std::env::temp_dir().join(format!("codexr-locale-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(LOCALE_FILE), "es\n").unwrap();
        assert_eq!(initial_locale(Some(&dir), false), "es");
        std::fs::write(dir.join(LOCALE_FILE), "../x").unwrap();
        assert_ne!(initial_locale(Some(&dir), false), "../x");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
