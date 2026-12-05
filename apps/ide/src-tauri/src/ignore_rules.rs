//! Which explorer entries are dimmed and which files quick open and search
//! skip (#14, served in Rust since #485): a line-by-line port of
//! src/main/workspace/ignoreRules.ts (#496), so both shells hide the same files.
//!
//! It is the same subset of `.gitignore`, read from the workspace's root
//! `.gitignore` only (nested `.gitignore` files are not read, as in the
//! TypeScript code): comments, blank lines, `!` negation (the last matching
//! rule wins), a trailing `/` for folders only, a leading or inner `/`
//! anchoring the pattern to the root, `*`, `?`, `[...]`, `**` and escapes.
//! Each rule becomes the same JavaScript regular expression source as in
//! TypeScript and is matched by [`JsRegex`], so even the corner cases agree
//! (`?` matches one UTF-16 unit, a malformed `[z-a]` is the same error).

use crate::jsregex::{is_js_space, JsRegex};

#[derive(Debug)]
pub struct IgnoreRule {
    pub negated: bool,
    pub directory_only: bool,
    regex: JsRegex,
}

/// `new RegExp(source)`, failing with V8's message shape (`Invalid regular expression: /src/: reason`).
fn compile(source: &str) -> Result<JsRegex, String> {
    JsRegex::new(source, false).map_err(|reason| format!("Invalid regular expression: /{source}/: {reason}"))
}

/// `line.replace(/(?<!\\)\s+$/, '')`: trailing whitespace, but a space escaped by a backslash stays.
/// Every JavaScript space is one BMP character, so chars stand for UTF-16 units here.
fn trim_trailing_space(line: &str) -> &str {
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let is_space = |c: char| (c as u32) <= 0xFFFF && is_js_space(c as u16);
    let mut start = chars.len();
    while start > 0 && is_space(chars[start - 1].1) {
        start -= 1;
    }
    if start == chars.len() {
        return line;
    }
    if start > 0 && chars[start - 1].1 == '\\' {
        start += 1;
    }
    &line[..chars.get(start).map_or(line.len(), |(index, _)| *index)]
}

pub fn parse_gitignore(text: &str) -> Result<Vec<IgnoreRule>, String> {
    let mut rules = Vec::new();
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let mut line = trim_trailing_space(raw);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut negated = false;
        if let Some(rest) = line.strip_prefix('!') {
            negated = true;
            line = rest;
        }
        let mut directory_only = false;
        if let Some(rest) = line.strip_suffix('/') {
            directory_only = true;
            line = rest;
        }
        if line.is_empty() {
            continue;
        }
        // A slash at the start or in the middle anchors the pattern to the root;
        // without one it matches a name at any depth.
        let anchored = line.contains('/');
        let line = line.strip_prefix('/').unwrap_or(line);
        let body = glob_to_regex(line);
        let source = if anchored { format!("^{body}$") } else { format!("^(?:.*/)?{body}$") };
        rules.push(IgnoreRule { negated, directory_only, regex: compile(&source)? });
    }
    Ok(rules)
}

fn escape_regex(c: char, out: &mut String) {
    if ".*+?^${}()|[]\\/".contains(c) {
        out.push('\\');
    }
    out.push(c);
}

fn glob_to_regex(glob: &str) -> String {
    // All the syntax is ASCII, so walking chars instead of UTF-16 units changes no decision.
    let g: Vec<char> = glob.chars().collect();
    let at = |k: usize| g.get(k).copied();
    let mut out = String::new();
    let mut i = 0;
    while i < g.len() {
        let c = g[i];
        if c == '\\' && i + 1 < g.len() {
            i += 1;
            escape_regex(g[i], &mut out);
        } else if c == '*' {
            if at(i + 1) == Some('*') {
                let at_segment_start = i == 0 || at(i - 1) == Some('/');
                let at_segment_end = i + 2 == g.len() || at(i + 2) == Some('/');
                if at_segment_start && at_segment_end {
                    // `**/` matches zero or more folders; a trailing `**` matches everything below.
                    if at(i + 2) == Some('/') {
                        out.push_str("(?:.*/)?");
                        i += 3;
                    } else {
                        out.push_str(".*");
                        i += 2;
                    }
                    continue;
                }
                i += 1;
            }
            out.push_str("[^/]*");
        } else if c == '?' {
            out.push_str("[^/]");
        } else if c == '[' {
            match (i + 2..g.len()).find(|k| g[*k] == ']') {
                None => out.push_str("\\["),
                Some(close) => {
                    let mut set: String = g[i + 1..close].iter().collect::<String>().replace('\\', "\\\\");
                    if let Some(rest) = set.strip_prefix('!') {
                        set = format!("^{rest}");
                    }
                    out.push('[');
                    out.push_str(&set);
                    out.push(']');
                    i = close;
                }
            }
        } else {
            escape_regex(c, &mut out);
        }
        i += 1;
    }
    out
}

/// Whether a workspace-relative path is ignored by the rules, per entry (callers list one folder at a time).
pub fn is_ignored(relative: &str, is_directory: bool, rules: &[IgnoreRule]) -> bool {
    let mut ignored = false;
    for rule in rules {
        if rule.directory_only && !is_directory {
            continue;
        }
        if rule.regex.test(relative) {
            ignored = !rule.negated;
        }
    }
    ignored
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_an_escaped_trailing_space_and_strips_javascript_whitespace() {
        assert_eq!(trim_trailing_space("a  "), "a");
        assert_eq!(trim_trailing_space("a\\  "), "a\\ ");
        assert_eq!(trim_trailing_space("a\\ "), "a\\ ");
        assert_eq!(trim_trailing_space("é\u{feff}\u{a0}"), "é");
        assert_eq!(trim_trailing_space("😀 x\t"), "😀 x");
    }

    #[test]
    fn builds_the_same_sources_as_the_typescript_code() {
        assert_eq!(glob_to_regex("**/a/**"), "(?:.*/)?a\\/.*");
        assert_eq!(glob_to_regex("a**b"), "a[^/]*b");
        assert_eq!(glob_to_regex("[!a-c]x?"), "[^a-c]x[^/]");
        assert_eq!(glob_to_regex("[\\w]\\#"), "[\\\\w]#");
        assert_eq!(glob_to_regex("[x"), "\\[x");
        assert!(parse_gitignore("[z-a]").unwrap_err().starts_with("Invalid regular expression: /^(?:.*/)?[z-a]$/: "));
    }

    #[test]
    fn negates_anchors_and_limits_rules_to_folders() {
        let rules = parse_gitignore("# c\n\n*.log\n!keep.log\n/build\ndist/\nsrc/**/gen\n").unwrap();
        assert!(is_ignored("a/b.log", false, &rules));
        assert!(!is_ignored("keep.log", false, &rules));
        assert!(is_ignored("build", false, &rules));
        assert!(!is_ignored("x/build", false, &rules));
        assert!(is_ignored("dist", true, &rules));
        assert!(!is_ignored("dist", false, &rules));
        assert!(is_ignored("src/gen", true, &rules));
        assert!(is_ignored("src/a/b/gen", false, &rules));
    }
}
