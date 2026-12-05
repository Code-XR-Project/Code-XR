//! The explorer's natural order (#496): what
//! `new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })`
//! answers in the TypeScript code, with ICU4X's collator, which carries the
//! same CLDR rules as the ICU inside V8: digit runs compare by value, case and
//! accents are ignored (`é` sorts with `e`, `Ü` with `u`) and the language's
//! tailoring applies (`ñ` after `n` in Spanish, `å` after `z` in Swedish).
//!
//! The locale is the one V8's `Intl` uses by default, which is ICU's default
//! locale. Measured with V8's ICU under Linux, it follows `LC_ALL`, then
//! `LC_MESSAGES`, then `LANG` (not `LANGUAGE`, and not the app's display
//! language), and `C`/`POSIX` give `en-US`; ICU reads the same variables on
//! macOS, and asks `GetUserDefaultLocaleName` on Windows.

use std::cmp::Ordering;
use std::sync::OnceLock;

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use icu_locale_core::Locale;

/// A POSIX locale name (`es_ES.UTF-8@euro`) as a BCP 47 tag (`es-ES`), as ICU converts it.
#[cfg_attr(windows, allow(dead_code))]
pub fn posix_to_bcp47(name: &str) -> String {
    let base = name.split(['.', '@']).next().unwrap_or("");
    if base.is_empty() || base == "C" || base == "POSIX" {
        return "en-US".into();
    }
    base.replace('_', "-")
}

/// ICU's default locale on Unix: the first set of `LC_ALL`, `LC_MESSAGES`, `LANG`.
#[cfg_attr(windows, allow(dead_code))]
pub fn posix_default_locale(get: impl Fn(&str) -> Option<String>) -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|name| get(name))
        .find(|value| !value.is_empty())
        .map_or_else(|| "en-US".into(), |value| posix_to_bcp47(&value))
}

/// The tag `Intl` resolves `undefined` to.
#[cfg(not(windows))]
pub fn default_locale() -> String {
    posix_default_locale(|name| std::env::var(name).ok())
}

/// The tag `Intl` resolves `undefined` to.
#[cfg(windows)]
pub fn default_locale() -> String {
    use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;
    let mut buffer = [0u16; 85];
    // SAFETY: the buffer is LOCALE_NAME_MAX_LENGTH (85) units, as the call requires.
    let length = unsafe { GetUserDefaultLocaleName(buffer.as_mut_ptr(), buffer.len() as i32) };
    if length <= 1 {
        return "en-US".into();
    }
    String::from_utf16_lossy(&buffer[..length as usize - 1])
}

/// The collator for a BCP 47 tag; an unknown or malformed tag falls back to the root rules (as `en`).
pub fn natural_collator(tag: &str) -> CollatorBorrowed<'static> {
    let locale: Locale = tag.parse().unwrap_or_else(|_| "en".parse().expect("a valid tag"));
    let mut preferences = CollatorPreferences::from(&locale);
    preferences.numeric_ordering = Some(CollationNumericOrdering::True);
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Primary);
    Collator::try_new(preferences, options).or_else(|_| Collator::try_new(CollatorPreferences::default(), options)).expect("the root collation is compiled in")
}

/// Names compared as the explorer sorts them, in the OS's locale.
pub fn natural_compare(a: &str, b: &str) -> Ordering {
    static COLLATOR: OnceLock<CollatorBorrowed<'static>> = OnceLock::new();
    COLLATOR.get_or_init(|| natural_collator(&default_locale())).compare(a, b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_locale_as_icu_does() {
        let env =
            |pairs: &'static [(&'static str, &'static str)]| move |name: &str| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| value.to_string());
        assert_eq!(posix_default_locale(env(&[("LANG", "es_ES.UTF-8")])), "es-ES");
        assert_eq!(posix_default_locale(env(&[("LANGUAGE", "es"), ("LANG", "en_US.UTF-8")])), "en-US");
        assert_eq!(posix_default_locale(env(&[("LC_ALL", "sv_SE.UTF-8"), ("LANG", "en_US.UTF-8")])), "sv-SE");
        assert_eq!(posix_default_locale(env(&[("LC_MESSAGES", "de_DE.UTF-8"), ("LANG", "es_ES.UTF-8")])), "de-DE");
        assert_eq!(posix_default_locale(env(&[("LANG", "C")])), "en-US");
        assert_eq!(posix_default_locale(env(&[])), "en-US");
        assert_eq!(posix_to_bcp47("ca_ES@valencia"), "ca-ES");
    }

    #[test]
    fn sorts_numbers_by_value_and_ignores_case_and_accents() {
        let collator = natural_collator("en-US");
        let mut names = vec!["file10.txt", "File2.txt", "file1.txt", "b", "A", "é", "f"];
        names.sort_by(|a, b| collator.compare(a, b));
        assert_eq!(names, vec!["A", "b", "é", "f", "file1.txt", "File2.txt", "file10.txt"]);
        assert_eq!(collator.compare("Résumé", "resume"), Ordering::Equal);
        assert_eq!(natural_collator("es").compare("ñ", "o"), Ordering::Less);
        assert_eq!(natural_collator("es").compare("ñ", "nz"), Ordering::Greater);
        assert_eq!(natural_collator("not a tag!").compare("a", "B"), Ordering::Less);
    }
}
