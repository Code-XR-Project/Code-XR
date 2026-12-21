//! JavaScript regular expressions in Rust (#496), with the semantics of
//! `new RegExp(source, flags)` without the `u` flag, which is how the
//! TypeScript code builds every pattern it matches with (search, the
//! `.gitignore` rules, the include and exclude globs).
//!
//! The engine is `regress`, an ECMAScript regex engine: look-around,
//! backreferences, named groups and the Annex B syntax that browsers accept
//! (`\8`, `]`, `a{`, legacy octal escapes) work as in V8, on UTF-16 code
//! units, so `.` is one code unit and columns are counted as JavaScript counts
//! them. Two things are done here before regress sees the pattern, because
//! regress's non-`u` mode departs from the specification on them:
//!
//! - Case-insensitive matching uses JavaScript's non-`u` canonicalization
//!   (simple uppercase, and no non-ASCII character ever equals an ASCII one,
//!   so `s` does not match `ſ` and `k` does not match the Kelvin sign).
//!   regress folds `ſ`, `ı`, `K`, `Ω`, `Å`, `ϴ`, `ẞ` with their ASCII or
//!   Greek partners. So the pattern is compiled case-sensitively after every
//!   literal and every class has been mapped through [`canonicalize`], and the
//!   text is matched in canonical form (positions are the same, one unit for
//!   one unit), which is exactly the specification's
//!   `Canonicalize(ch) == Canonicalize(cc)` test, backreferences included.
//! - Escapes are decided here (`\u{61}` is `u` repeated 61 times without the
//!   `u` flag, `[\c1]` is U+0011, `\12` is a backreference only with twelve
//!   groups), and every character class is rebuilt as an explicit list of
//!   ranges, so regress only ever parses the plain subset.
//!
//! A pattern with group modifiers (`(?i:...)`, which V8 accepts since 2024)
//! cannot be canonicalized as a whole; it falls back to regress's own
//! case-insensitive mode.

use std::sync::OnceLock;

/// A compiled JavaScript pattern (flags `g` or `gi`).
#[derive(Debug)]
pub struct JsRegex {
    regex: regress::Regex,
    /// True when the subject must be matched in canonical form.
    canonical: bool,
    /// Each capturing group's name, in order (`None` for an unnamed group).
    group_names: Vec<Option<String>>,
}

/// One match: code-unit offsets into the line, and each group's range (`None` when it did not take part).
pub struct JsMatch {
    pub start: usize,
    pub end: usize,
    pub groups: Vec<Option<(usize, usize)>>,
}

/// JavaScript's Canonicalize for a pattern with the `i` flag and without `u`.
///
/// Read from V8's own table (`test/fixtures/rust-parity/canonicalize.json`, written by
/// `test/rustParity.test.ts` from Node's `toUpperCase`), not from Rust's `char::to_uppercase`:
/// the two follow different Unicode versions (Rust 1.100 is on Unicode 17 and uppercases
/// U+0277, U+027C, U+AB4B and U+AB4C, which V8 leaves alone), so std would move with the
/// toolchain while the TypeScript search it mirrors moves with Node.
pub fn canonicalize(unit: u16) -> u16 {
    static TABLE: OnceLock<Vec<u16>> = OnceLock::new();
    TABLE.get_or_init(v8_table)[unit as usize]
}

fn v8_table() -> Vec<u16> {
    let mut table: Vec<u16> = (0..=u16::MAX).collect();
    let data: serde_json::Value = serde_json::from_str(include_str!("../../test/fixtures/rust-parity/canonicalize.json")).expect("canonicalize.json is JSON");
    for pair in data["table"].as_array().expect("a table") {
        let (Some(unit), Some(canonical)) = (pair[0].as_u64(), pair[1].as_u64()) else { continue };
        table[unit as usize] = canonical as u16;
    }
    table
}

/// `\s` without the `u` flag: WhiteSpace and LineTerminator.
pub fn is_js_space(unit: u16) -> bool {
    matches!(unit, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

fn is_word(unit: u16) -> bool {
    matches!(unit, 0x30..=0x39 | 0x41..=0x5A | 0x61..=0x7A | 0x5F)
}

fn hex_value(unit: u16) -> Option<u32> {
    char::from_u32(unit as u32).and_then(|c| c.to_digit(16))
}

fn is_octal(unit: Option<&u16>) -> bool {
    matches!(unit, Some(0x30..=0x37))
}

/// A set of UTF-16 code units.
struct UnitSet(Vec<u64>);

impl UnitSet {
    fn new() -> Self {
        Self(vec![0; 1024])
    }
    fn add(&mut self, unit: u16) {
        self.0[unit as usize / 64] |= 1 << (unit % 64);
    }
    fn add_range(&mut self, from: u16, to: u16) {
        for unit in from..=to {
            self.add(unit);
        }
    }
    fn add_where(&mut self, keep: impl Fn(u16) -> bool) {
        for unit in 0..=u16::MAX {
            if keep(unit) {
                self.add(unit);
            }
        }
    }
    fn contains(&self, unit: u16) -> bool {
        self.0[unit as usize / 64] & (1 << (unit % 64)) != 0
    }
    fn canonical(&self) -> Self {
        let mut out = Self::new();
        for unit in 0..=u16::MAX {
            if self.contains(unit) {
                out.add(canonicalize(unit));
            }
        }
        out
    }
    /// The set as a class body of `\uXXXX` ranges.
    fn emit(&self, out: &mut Vec<u32>) {
        let mut unit: u32 = 0;
        while unit <= 0xFFFF {
            if !self.contains(unit as u16) {
                unit += 1;
                continue;
            }
            let start = unit;
            while unit < 0xFFFF && self.contains((unit + 1) as u16) {
                unit += 1;
            }
            push_escape(out, start as u16);
            if unit > start {
                out.push('-' as u32);
                push_escape(out, unit as u16);
            }
            unit += 1;
        }
    }
}

/// A unit as `\uXXXX`. Surrogates go in raw: regress joins an escaped pair even without the `u` flag.
fn push_escape(out: &mut Vec<u32>, unit: u16) {
    if (0xD800..=0xDFFF).contains(&unit) {
        out.push(unit as u32);
        return;
    }
    out.extend(format!("\\u{unit:04X}").chars().map(u32::from));
}

/// One element of a character class.
enum ClassAtom {
    Unit(u16),
    Escape(u16),
}

struct Rewriter<'p> {
    p: &'p [u16],
    i: usize,
    out: Vec<u32>,
    canonical: bool,
    group_count: usize,
    has_named_groups: bool,
}

impl Rewriter<'_> {
    fn peek(&self, offset: usize) -> Option<u16> {
        self.p.get(self.i + offset).copied()
    }

    fn is(&self, offset: usize, c: char) -> bool {
        self.peek(offset) == Some(c as u16)
    }

    fn literal(&mut self, unit: u16) {
        let unit = if self.canonical { canonicalize(unit) } else { unit };
        push_escape(&mut self.out, unit);
    }

    fn copy(&mut self, count: usize) {
        for _ in 0..count {
            if let Some(unit) = self.peek(0) {
                self.out.push(unit as u32);
                self.i += 1;
            }
        }
    }

    /// Copies a group name up to and including `>`, joining surrogate pairs (names may use them without `u`).
    fn copy_name(&mut self) {
        while let Some(unit) = self.peek(0) {
            self.i += 1;
            if (0xD800..0xDC00).contains(&unit) {
                if let Some(low @ 0xDC00..=0xDFFF) = self.peek(0) {
                    self.i += 1;
                    self.out.push(0x10000 + ((unit as u32 - 0xD800) << 10) + (low as u32 - 0xDC00));
                    continue;
                }
            }
            self.out.push(unit as u32);
            if unit == '>' as u16 {
                break;
            }
        }
    }

    /// A legacy octal escape after the backslash (Annex B): up to three digits, at most \377.
    fn octal(&mut self) -> u16 {
        let first = self.peek(0).unwrap_or(0x30) - 0x30;
        self.i += 1;
        let mut value = first;
        if is_octal(self.p.get(self.i)) {
            value = value * 8 + (self.p[self.i] - 0x30);
            self.i += 1;
            if first <= 3 && is_octal(self.p.get(self.i)) {
                value = value * 8 + (self.p[self.i] - 0x30);
                self.i += 1;
            }
        }
        value
    }

    /// `\xHH`, `\uHHHH`, or the letter itself when the digits are missing (no `u` flag).
    fn hex_escape(&mut self, digits: usize) -> u16 {
        let value = (1..=digits).try_fold(0u32, |acc, k| self.peek(k).and_then(hex_value).map(|d| acc * 16 + d));
        match value {
            Some(value) => {
                self.i += 1 + digits;
                value as u16
            }
            None => {
                let letter = self.peek(0).unwrap_or(0);
                self.i += 1;
                letter
            }
        }
    }

    fn control(&mut self, letter: u16) -> Option<u16> {
        match letter {
            0x66 => Some(0x0C),
            0x6E => Some(0x0A),
            0x72 => Some(0x0D),
            0x74 => Some(0x09),
            0x76 => Some(0x0B),
            _ => None,
        }
    }

    /// True when a quantifier starts here (`*`, `+`, `?`, or a well-formed `{n}`, `{n,}`, `{n,m}`).
    fn quantifier_here(&self) -> bool {
        match self.peek(0).and_then(|unit| char::from_u32(unit as u32)) {
            Some('*' | '+' | '?') => true,
            Some('{') => {
                let rest = &self.p[self.i + 1..];
                let digits = |from: usize| rest[from..].iter().take_while(|u| (0x30..=0x39).contains(*u)).count();
                let first = digits(0);
                if first == 0 {
                    return false;
                }
                match rest.get(first).copied() {
                    Some(0x7D) => true,
                    Some(0x2C) => rest.get(first + 1 + digits(first + 1)) == Some(&0x7D),
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// Copies an assertion (`^`, `$`, `\b`, `\B`); a quantifier after it is an error, as in V8.
    fn assertion(&mut self, length: usize) -> Result<(), String> {
        self.copy(length);
        if self.quantifier_here() {
            return Err("Nothing to repeat".into());
        }
        Ok(())
    }

    fn rewrite(&mut self) -> Result<(), String> {
        while let Some(unit) = self.peek(0) {
            match char::from_u32(unit as u32) {
                Some('\\') => self.escape()?,
                Some('[') => self.class()?,
                Some('(') => {
                    if self.is(1, '?') && self.is(2, '<') && (self.is(3, '=') || self.is(3, '!')) {
                        self.copy(4);
                    } else if self.is(1, '?') && self.is(2, '<') {
                        self.copy(3);
                        self.copy_name();
                    } else if self.is(1, '?') && (self.is(2, ':') || self.is(2, '=') || self.is(2, '!')) {
                        self.copy(3);
                    } else if self.is(1, '?') && !self.is(2, ':') && !self.is(2, '=') && !self.is(2, '!') && !self.is(2, '<') {
                        // Group modifiers, `(?i:` / `(?-i:`: copied as they are (see the module comment).
                        self.copy(2);
                        while let Some(next) = self.peek(0) {
                            if next == ':' as u16 || next == ')' as u16 {
                                break;
                            }
                            self.copy(1);
                        }
                    } else {
                        self.copy(1);
                    }
                }
                Some('^' | '$') => self.assertion(1)?,
                Some('.' | '*' | '+' | '?' | '|' | ')' | '{' | '}' | ']') => self.copy(1),
                // Only a letter whose canonical form differs needs rewriting; anything else is copied
                // as it is, so quantifier braces and Annex B literals stay what regress expects.
                _ if self.canonical && canonicalize(unit) != unit => {
                    self.i += 1;
                    self.literal(unit);
                }
                _ => self.copy(1),
            }
        }
        Ok(())
    }

    fn escape(&mut self) -> Result<(), String> {
        let Some(next) = self.peek(1) else {
            return Err("\\ at end of pattern".into());
        };
        match char::from_u32(next as u32).unwrap_or('\u{FFFD}') {
            '1'..='9' => {
                let digits = self.p[self.i + 1..].iter().take_while(|u| (0x30..=0x39).contains(*u)).count();
                let number = self.p[self.i + 1..self.i + 1 + digits].iter().fold(0usize, |acc, u| acc.saturating_mul(10).saturating_add((u - 0x30) as usize));
                if number <= self.group_count {
                    self.copy(1 + digits);
                } else if next >= 0x38 {
                    self.i += 2;
                    self.literal(next);
                } else {
                    self.i += 1;
                    let value = self.octal();
                    self.literal(value);
                }
            }
            '0' => {
                self.i += 1;
                let value = self.octal();
                self.literal(value);
            }
            'b' | 'B' => self.assertion(2)?,
            'd' | 'D' | 's' | 'S' | 'w' | 'W' => self.copy(2),
            'k' if self.has_named_groups => {
                self.copy(2);
                if self.is(0, '<') {
                    self.copy_name();
                }
            }
            'c' => match self.peek(2) {
                Some(letter) if letter < 128 && (letter as u8).is_ascii_alphabetic() => {
                    self.i += 3;
                    self.literal(letter % 32);
                }
                _ => {
                    // `\c` not followed by a letter is a backslash, and the `c` is read next.
                    self.i += 1;
                    self.literal('\\' as u16);
                }
            },
            'x' => {
                self.i += 1;
                let value = self.hex_escape(2);
                self.literal(value);
            }
            'u' => {
                self.i += 1;
                let value = self.hex_escape(4);
                self.literal(value);
            }
            _ => {
                self.i += 2;
                let value = self.control(next).unwrap_or(next);
                self.literal(value);
            }
        }
        Ok(())
    }

    fn class_atom(&mut self) -> Result<ClassAtom, String> {
        let unit = self.peek(0).ok_or("Unterminated character class")?;
        if unit != '\\' as u16 {
            self.i += 1;
            return Ok(ClassAtom::Unit(unit));
        }
        let next = self.peek(1).ok_or("\\ at end of pattern")?;
        let atom = match char::from_u32(next as u32).unwrap_or('\u{FFFD}') {
            'd' | 'D' | 's' | 'S' | 'w' | 'W' => {
                self.i += 2;
                ClassAtom::Escape(next)
            }
            'b' => {
                self.i += 2;
                ClassAtom::Unit(0x08)
            }
            'c' => match self.peek(2) {
                Some(letter) if letter < 128 && ((letter as u8).is_ascii_alphanumeric() || letter == '_' as u16) => {
                    self.i += 3;
                    ClassAtom::Unit(letter % 32)
                }
                _ => {
                    self.i += 1;
                    ClassAtom::Unit('\\' as u16)
                }
            },
            '0'..='7' => {
                self.i += 1;
                ClassAtom::Unit(self.octal())
            }
            'x' => {
                self.i += 1;
                ClassAtom::Unit(self.hex_escape(2))
            }
            'u' => {
                self.i += 1;
                ClassAtom::Unit(self.hex_escape(4))
            }
            'k' if self.has_named_groups => return Err("Invalid escape".into()),
            _ => {
                self.i += 2;
                ClassAtom::Unit(self.control(next).unwrap_or(next))
            }
        };
        Ok(atom)
    }

    fn add_atom(set: &mut UnitSet, atom: &ClassAtom) {
        match atom {
            ClassAtom::Unit(unit) => set.add(*unit),
            ClassAtom::Escape(kind) => match char::from_u32(*kind as u32) {
                Some('d') => set.add_range(0x30, 0x39),
                Some('D') => set.add_where(|u| !(0x30..=0x39).contains(&u)),
                Some('s') => set.add_where(is_js_space),
                Some('S') => set.add_where(|u| !is_js_space(u)),
                Some('w') => set.add_where(is_word),
                _ => set.add_where(|u| !is_word(u)),
            },
        }
    }

    /// A class, rebuilt as `[\uXXXX-\uYYYY...]` (canonical when matching without case).
    fn class(&mut self) -> Result<(), String> {
        self.i += 1;
        let negated = self.is(0, '^');
        if negated {
            self.i += 1;
        }
        let mut set = UnitSet::new();
        loop {
            match self.peek(0) {
                None => return Err("Unterminated character class".into()),
                Some(0x5D) => {
                    self.i += 1;
                    break;
                }
                Some(_) => {}
            }
            let first = self.class_atom()?;
            if self.is(0, '-') && self.peek(1).is_some_and(|u| u != ']' as u16) {
                self.i += 1;
                let second = self.class_atom()?;
                match (&first, &second) {
                    (ClassAtom::Unit(from), ClassAtom::Unit(to)) => {
                        if from > to {
                            return Err("Range out of order in character class".into());
                        }
                        set.add_range(*from, *to);
                    }
                    _ => {
                        // Annex B: a class escape on either side makes the dash literal.
                        Self::add_atom(&mut set, &first);
                        set.add('-' as u16);
                        Self::add_atom(&mut set, &second);
                    }
                }
            } else {
                Self::add_atom(&mut set, &first);
            }
        }
        let set = if self.canonical { set.canonical() } else { set };
        self.out.push('[' as u32);
        if negated {
            self.out.push('^' as u32);
        }
        set.emit(&mut self.out);
        self.out.push(']' as u32);
        Ok(())
    }
}

/// The capturing groups' names in order, and whether the pattern uses group modifiers
/// (`\k` and octal escapes depend on the groups).
fn scan_groups(p: &[u16]) -> (Vec<Option<String>>, bool) {
    let (mut names, mut modifiers) = (Vec::new(), false);
    let mut in_class = false;
    let mut i = 0;
    let at = |k: usize, c: char| p.get(k) == Some(&(c as u16));
    while i < p.len() {
        if at(i, '\\') {
            i += 2;
            continue;
        }
        if in_class {
            in_class = !at(i, ']');
        } else if at(i, '[') {
            in_class = true;
            if at(i + 1, '^') {
                i += 1;
            }
            if at(i + 1, ']') {
                // `[]` and `[^]`: the bracket closes the class at once.
                i += 1;
                in_class = false;
            }
        } else if at(i, '(') {
            if !at(i + 1, '?') {
                names.push(None);
            } else if at(i + 2, '<') && !at(i + 3, '=') && !at(i + 3, '!') {
                let name: Vec<u16> = p[i + 3..].iter().take_while(|unit| **unit != '>' as u16).copied().collect();
                names.push(Some(String::from_utf16_lossy(&name)));
            } else if !at(i + 2, ':') && !at(i + 2, '=') && !at(i + 2, '!') && !at(i + 2, '<') {
                modifiers = true;
            }
        }
        i += 1;
    }
    (names, modifiers)
}

impl JsRegex {
    /// `new RegExp(source, ignore_case ? 'gi' : 'g')`; the error is V8's reason where this code decides it.
    pub fn new(source: &str, ignore_case: bool) -> Result<Self, String> {
        let units: Vec<u16> = source.encode_utf16().collect();
        let (group_names, modifiers) = scan_groups(&units);
        let canonical = ignore_case && !modifiers;
        let has_named_groups = group_names.iter().any(Option::is_some);
        let mut rewriter = Rewriter { p: &units, i: 0, out: Vec::with_capacity(units.len() * 2), canonical, group_count: group_names.len(), has_named_groups };
        rewriter.rewrite()?;
        let flags = regress::Flags { icase: ignore_case && !canonical, ..regress::Flags::default() };
        let regex = regress::Regex::from_unicode(rewriter.out.into_iter(), flags).map_err(|error| error.text)?;
        Ok(Self { regex, canonical, group_names })
    }

    /// True when the pattern has a named group (String.replace then hands its callback a `groups` object).
    pub fn has_named_groups(&self) -> bool {
        self.group_names.iter().any(Option::is_some)
    }

    /// The range a named group captured: of the groups with that name, the one that took part.
    pub fn named_group(&self, found: &JsMatch, name: &str) -> Option<(usize, usize)> {
        self.group_names.iter().zip(&found.groups).find_map(|(group, range)| if group.as_deref() == Some(name) { *range } else { None })
    }

    /// The units to match against: the line itself, or its canonical form without case.
    pub fn subject(&self, line: &[u16]) -> Vec<u16> {
        if self.canonical {
            line.iter().map(|unit| canonicalize(*unit)).collect()
        } else {
            line.to_vec()
        }
    }

    /// The first match at or after `start` (`lastIndex`), in a subject from [`JsRegex::subject`].
    pub fn find_at(&self, subject: &[u16], start: usize) -> Option<JsMatch> {
        if start > subject.len() {
            return None;
        }
        let found = self.regex.find_from_ucs2(subject, start).next()?;
        let groups = found.captures.iter().map(|range| range.as_ref().map(|range| (range.start, range.end))).collect();
        Some(JsMatch { start: found.start(), end: found.end(), groups })
    }

    /// Whether the pattern matches anywhere in `text` (`regex.test(text)` for a non-global pattern).
    pub fn test(&self, text: &str) -> bool {
        let units: Vec<u16> = text.encode_utf16().collect();
        self.find_at(&self.subject(&units), 0).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(source: &str, ignore_case: bool, text: &str) -> Vec<(usize, usize)> {
        let regex = JsRegex::new(source, ignore_case).unwrap();
        let line: Vec<u16> = text.encode_utf16().collect();
        let subject = regex.subject(&line);
        let mut out = Vec::new();
        let mut at = 0;
        while let Some(found) = regex.find_at(&subject, at) {
            out.push((found.start, found.end));
            at = if found.end == found.start { found.end + 1 } else { found.end };
        }
        out
    }

    #[test]
    fn canonicalizes_like_javascript_without_the_u_flag() {
        assert_eq!(canonicalize('a' as u16), 'A' as u16);
        assert_eq!(canonicalize(0x17F), 0x17F); // ſ: its uppercase is ASCII, so it stays
        assert_eq!(canonicalize(0x131), 0x131); // ı
        assert_eq!(canonicalize(0xDF), 0xDF); // ß: uppercase is two characters
        assert_eq!(canonicalize(0x3C2), 0x3A3); // ς -> Σ
        assert_eq!(canonicalize(0xD83D), 0xD83D);
    }

    #[test]
    fn matches_look_around_backreferences_and_case_like_v8() {
        assert_eq!(matches("a(?=b)", false, "ab ac"), vec![(0, 1)]);
        assert_eq!(matches("(?<=x)y", false, "xy zy"), vec![(1, 2)]);
        assert_eq!(matches(r"(\w)\1", true, "aA bc"), vec![(0, 2)]);
        assert_eq!(matches("s", true, "sSſ"), vec![(0, 1), (1, 2)]);
        assert_eq!(matches("[a-z]+", true, "aZſ\u{212A}k"), vec![(0, 2), (4, 5)]);
        assert_eq!(matches(r"\u{2}", false, "uu"), vec![(0, 2)]);
        assert_eq!(matches(r"[\c1]", false, "\u{11}"), vec![(0, 1)]);
        assert_eq!(matches(".", false, "😀"), vec![(0, 1), (1, 2)]);
        assert_eq!(matches(r"\12", false, "\n"), vec![(0, 1)]);
        assert!(JsRegex::new("[z-a]", false).is_err());
        assert!(JsRegex::new("(?<a>x)[\\k]", false).is_err());
        assert!(JsRegex::new("(", false).is_err());
    }
}
