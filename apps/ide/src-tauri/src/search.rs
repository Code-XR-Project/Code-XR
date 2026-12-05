//! Search across the workspace (#165, served in Rust since #485): the port of
//! src/main/workspace/searchService.ts, textSearch.ts and the disk side of
//! src/shared/searchText.ts. The files are those quick open lists (no `.git`,
//! `node_modules`, gitignored entries or symbolic links, `ignore`'s gitignore
//! matcher), minus binary and very large files. Lines that can match are
//! found with `grep-searcher` and `grep-regex`; the columns and replacements
//! come from the `regex` crate on the same pattern. Matching is per line, as
//! in VS Code, so `^` and `$` are a line's ends; columns, lengths and previews
//! are counted in UTF-16 units, as Monaco and the JavaScript version count.
//!
//! The engine is Rust's `regex`, not JavaScript's: no look-around and no
//! backreferences (such a pattern reports "Invalid regular expression"), and
//! `\w`, `\d`, `\b` are Unicode-aware. Literal searches, the flags, include
//! and exclude globs and `$1`/`$<name>` replacements behave as before.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks, BinaryDetection, SearcherBuilder};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use regex::{Regex, RegexBuilder};
use serde_json::{json, Value};

use crate::workspace::{list_workspace_files, Workspace, BINARY_SNIFF_BYTES, MODIFIED_ON_DISK};

/// Files above this are skipped (minified bundles, data dumps).
pub const SEARCH_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// The search stops after this many matches and says so.
pub const SEARCH_MAX_MATCHES: usize = 20_000;
/// Matches kept per file; the rest are counted but not listed.
pub const MAX_MATCHES_PER_FILE: usize = 1_000;
const MAX_PATTERN: usize = 2_000;
const MAX_GLOBS: usize = 2_000;
const MAX_REPLACE_PATHS: usize = 50_000;
const FLUSH_EVERY: Duration = Duration::from_millis(100);
const FLUSH_FILES: usize = 100;
const PREVIEW_BEFORE: usize = 40;
const PREVIEW_AFTER: usize = 160;
const SEARCH_FILE_LIMIT: usize = 200_000;

pub const SEARCH_RESULT_EVENT: &str = "codexr:workspace:search-result";
pub const SEARCH_DONE_EVENT: &str = "codexr:workspace:search-done";

#[derive(Clone, Debug)]
pub struct Query {
    pub pattern: String,
    pub is_regex: bool,
    pub match_case: bool,
    pub whole_word: bool,
    pub include: String,
    pub exclude: String,
}

/// Checks the shape of a query from the renderer (parseSearchQuery).
pub fn parse_query(value: &Value) -> Result<Query, String> {
    let record = value.as_object().ok_or("Invalid search query.")?;
    let text = |key: &str, max: usize| -> Result<String, String> {
        record.get(key).and_then(Value::as_str).filter(|text| text.encode_utf16().count() <= max).map(str::to_string).ok_or_else(|| format!("Invalid search query field \"{key}\"."))
    };
    let flag = |key: &str| -> Result<bool, String> { record.get(key).and_then(Value::as_bool).ok_or_else(|| format!("Invalid search query field \"{key}\".")) };
    Ok(Query {
        pattern: text("pattern", MAX_PATTERN)?,
        is_regex: flag("isRegex")?,
        match_case: flag("matchCase")?,
        whole_word: flag("wholeWord")?,
        include: text("include", MAX_GLOBS)?,
        exclude: text("exclude", MAX_GLOBS)?,
    })
}

/// A search id: a non-negative safe integer.
pub fn parse_search_id(value: &Value) -> Result<u64, String> {
    value.as_u64().filter(|id| *id <= 9_007_199_254_740_991).ok_or_else(|| "Invalid search id.".to_string())
}

/// The query as a pattern, or the reason it is not one (compileQuery).
pub fn compile(query: &Query) -> Result<Compiled, String> {
    if query.pattern.is_empty() {
        return Err("Type something to search for.".into());
    }
    let mut source = if query.is_regex { query.pattern.clone() } else { regex::escape(&query.pattern) };
    if query.whole_word {
        source = format!(r"\b(?:{source})\b");
    }
    let regex = RegexBuilder::new(&source).case_insensitive(!query.match_case).build().map_err(|error| format!("Invalid regular expression: {}", first_line(&error.to_string())))?;
    // Lines that can match, found fast; a pattern grep refuses per line (one naming `\n`) is scanned line by line instead.
    let lines = RegexMatcherBuilder::new().case_insensitive(!query.match_case).line_terminator(Some(b'\n')).build(&source).ok();
    Ok(Compiled { regex, lines, is_regex: query.is_regex })
}

fn first_line(text: &str) -> String {
    text.lines().rfind(|line| !line.trim().is_empty()).unwrap_or(text).trim().to_string()
}

pub struct Compiled {
    regex: Regex,
    lines: Option<grep_regex::RegexMatcher>,
    is_regex: bool,
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// One match for display: 1-based line and column (UTF-16), and the line around it.
fn preview(line: &str, line_number: usize, start_byte: usize, end_byte: usize) -> Value {
    let units: Vec<u16> = line.encode_utf16().collect();
    let start = utf16_len(&line[..start_byte]);
    let length = utf16_len(&line[start_byte..end_byte]);
    let from = start.saturating_sub(PREVIEW_BEFORE);
    // Do not cut a line just before the match when only a few characters precede it.
    let cut_start = if from <= 8 { 0 } else { from };
    let to = units.len().min(start + length + PREVIEW_AFTER);
    let body = String::from_utf16_lossy(&units[cut_start..to]).replace('\t', " ");
    let text = if cut_start > 0 { format!("…{body}") } else { body };
    let preview_start = if cut_start > 0 { start + 1 - cut_start } else { start };
    json!({ "line": line_number, "column": start + 1, "length": length, "preview": text.trim_end(), "previewStart": preview_start })
}

/// Every non-empty match in `text`, line by line, at most `limit` listed; `total` counts them all (findInText).
pub fn find_in_text(text: &str, compiled: &Compiled, limit: usize) -> (Vec<Value>, usize) {
    let mut matches = Vec::new();
    let mut total = 0;
    let mut scan = |line_number: usize, raw: &str| {
        let line = raw.strip_suffix('\n').unwrap_or(raw);
        let line = line.strip_suffix('\r').unwrap_or(line);
        for found in compiled.regex.find_iter(line) {
            if found.start() == found.end() {
                continue;
            }
            total += 1;
            if matches.len() < limit {
                matches.push(preview(line, line_number, found.start(), found.end()));
            }
        }
    };
    match &compiled.lines {
        Some(matcher) => {
            let mut searcher = SearcherBuilder::new().line_number(true).binary_detection(BinaryDetection::none()).build();
            let _ = searcher.search_slice(
                matcher,
                text.as_bytes(),
                sinks::UTF8(|line_number, line| {
                    scan(line_number as usize, line);
                    Ok(true)
                }),
            );
        }
        None => {
            for (index, line) in text.split('\n').enumerate() {
                scan(index + 1, line);
            }
        }
    }
    (matches, total)
}

/// "src/**, *.ts" as gitignore-style patterns, or None when the field is empty (compileGlobs).
pub fn compile_globs(text: &str) -> Option<Gitignore> {
    let patterns: Vec<&str> = text.split(',').map(str::trim).filter(|pattern| !pattern.is_empty()).collect();
    if patterns.is_empty() {
        return None;
    }
    let mut builder = GitignoreBuilder::new("");
    for pattern in patterns {
        let _ = builder.add_line(None, pattern);
    }
    builder.build().ok()
}

/// A file matches when it, or one of its folders, matches a pattern (pathMatches).
pub fn path_matches(relative: &str, globs: &Gitignore) -> bool {
    if globs.matched(relative, false).is_ignore() {
        return true;
    }
    let parts: Vec<&str> = relative.split('/').collect();
    (1..parts.len()).any(|depth| globs.matched(parts[..depth].join("/"), true).is_ignore())
}

/// A text file for searching; None for binary, too large or unreadable files.
fn read_searchable(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > SEARCH_MAX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub struct Stats {
    pub files: usize,
    pub matches: usize,
    pub limit_hit: bool,
    pub cancelled: bool,
}

/// Searches every file under `root`, reporting each file with matches as it is read (searchWorkspace).
pub fn search_workspace(root: &Path, rules: &Gitignore, query: &Query, compiled: &Compiled, cancelled: &AtomicBool, max_matches: usize, mut on_file: impl FnMut(&str, Vec<Value>, usize)) -> Stats {
    let include = compile_globs(&query.include);
    let exclude = compile_globs(&query.exclude);
    let (files, _) = list_workspace_files(root, rules, SEARCH_FILE_LIMIT);
    let mut stats = Stats { files: 0, matches: 0, limit_hit: false, cancelled: false };
    for file in files {
        if cancelled.load(Ordering::Relaxed) {
            stats.cancelled = true;
            return stats;
        }
        if include.as_ref().is_some_and(|globs| !path_matches(&file, globs)) || exclude.as_ref().is_some_and(|globs| path_matches(&file, globs)) {
            continue;
        }
        let Some(text) = read_searchable(&file.split('/').fold(root.to_path_buf(), |path, segment| path.join(segment))) else { continue };
        let (found, total) = find_in_text(&text, compiled, MAX_MATCHES_PER_FILE.min(max_matches - stats.matches));
        if total == 0 {
            continue;
        }
        stats.files += 1;
        stats.matches += found.len();
        on_file(&file, found, total);
        if stats.matches >= max_matches {
            stats.limit_hit = true;
            return stats;
        }
    }
    stats.cancelled = cancelled.load(Ordering::Relaxed);
    stats
}

/// Expands `$$`, `$&`, `$1`..`$99` and `$<name>` for one match, as JavaScript's String.replace does.
pub fn expand_replacement(replacement: &str, captures: &regex::Captures, regex: &Regex) -> String {
    let group_count = captures.len() - 1;
    let has_names = regex.capture_names().any(|name| name.is_some());
    let group = |index: usize| captures.get(index).map(|m| m.as_str()).unwrap_or("");
    let chars: Vec<char> = replacement.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '$' || i + 1 >= chars.len() {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let next = chars[i + 1];
        if next == '$' {
            out.push('$');
            i += 2;
        } else if next == '&' {
            out.push_str(group(0));
            i += 2;
        } else if next == '<' {
            match chars[i + 2..].iter().position(|c| *c == '>') {
                Some(close) => {
                    let name: String = chars[i + 2..i + 2 + close].iter().collect();
                    if has_names {
                        out.push_str(captures.name(&name).map(|m| m.as_str()).unwrap_or(""));
                    } else {
                        out.push_str(&format!("$<{name}>"));
                    }
                    i += 3 + close;
                }
                None => {
                    out.push('$');
                    i += 1;
                }
            }
        } else if next.is_ascii_digit() {
            let two = chars.get(i + 2).filter(|c| c.is_ascii_digit()).map(|c| format!("{next}{c}"));
            let digits = two.clone().unwrap_or_else(|| next.to_string());
            let number: usize = digits.parse().unwrap_or(0);
            if number >= 1 && number <= group_count {
                out.push_str(group(number));
                i += 1 + digits.len();
            } else if two.is_some() && (1..=group_count).contains(&(number / 10)) {
                out.push_str(group(number / 10));
                out.push(chars[i + 2]);
                i += 3;
            } else {
                out.push('$');
                out.push_str(&digits);
                i += 1 + digits.len();
            }
        } else {
            out.push('$');
            i += 1;
        }
    }
    out
}

/// Replaces every non-empty match, line by line, keeping line endings (replaceInText).
pub fn replace_in_text(text: &str, compiled: &Compiled, replacement: &str) -> (String, usize) {
    let mut count = 0;
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| {
            let (body, carriage) = match line.strip_suffix('\r') {
                Some(body) => (body, true),
                None => (line, false),
            };
            let replaced = compiled.regex.replace_all(body, |captures: &regex::Captures| {
                let whole = captures.get(0).map(|m| m.as_str()).unwrap_or("");
                if whole.is_empty() {
                    return String::new();
                }
                count += 1;
                if compiled.is_regex {
                    expand_replacement(replacement, captures, &compiled.regex)
                } else {
                    replacement.to_string()
                }
            });
            if carriage {
                format!("{replaced}\r")
            } else {
                replaced.into_owned()
            }
        })
        .collect();
    (lines.join("\n"), count)
}

/// #165: replaces every match in each file through the workspace's read and write, so paths are
/// checked like any other and a file that changed between the read and the write is reported.
pub fn replace_in_files(workspace: &Workspace, query: &Value, replacement: &Value, paths: &Value) -> Result<Value, String> {
    let query = parse_query(query)?;
    let replacement = replacement.as_str().filter(|text| text.encode_utf16().count() <= MAX_PATTERN).ok_or("Invalid replacement.")?;
    let paths = paths.as_array().filter(|list| list.len() <= MAX_REPLACE_PATHS && list.iter().all(Value::is_string)).ok_or("Invalid list of files to replace in.")?;
    let compiled = compile(&query)?;
    let (mut files, mut replacements, mut failed) = (0, 0, Vec::new());
    for path in paths {
        let attempt = || -> Result<usize, String> {
            let content = workspace.read_file(path)?;
            if content["kind"] != "text" {
                return Ok(0);
            }
            let (text, count) = replace_in_text(content["text"].as_str().unwrap_or(""), &compiled, replacement);
            if count == 0 {
                return Ok(0);
            }
            workspace.write_file(path, &Value::String(text), &content["mtimeMs"])?;
            Ok(count)
        };
        match attempt() {
            Ok(0) => {}
            Ok(count) => {
                files += 1;
                replacements += count;
            }
            Err(message) => {
                let message = if message.contains(MODIFIED_ON_DISK) { "changed on disk during the replace".to_string() } else { format!("Error: {message}") };
                failed.push(json!({ "path": path, "message": message }));
            }
        }
    }
    Ok(json!({ "files": files, "replacements": replacements, "failed": failed }))
}

/// One search at a time per window; results reach the renderer in batches (every 100 ms or 100 files).
#[derive(Default)]
pub struct Searches {
    running: Mutex<HashMap<String, (u64, Arc<AtomicBool>)>>,
}

impl Searches {
    pub fn cancel(&self, window: &str, search_id: &Value) -> Result<(), String> {
        let wanted = if search_id.is_null() { None } else { Some(parse_search_id(search_id)?) };
        let mut running = self.running.lock().unwrap();
        if let Some((current, flag)) = running.get(window) {
            if wanted.is_none_or(|id| id == *current) {
                flag.store(true, Ordering::Relaxed);
                running.remove(window);
            }
        }
        Ok(())
    }

    /// Starts a search in the background; `send` delivers an event to the window.
    pub fn start(self: &Arc<Self>, window: &str, workspace: Arc<Workspace>, search_id: &Value, query: &Value, send: impl Fn(&str, Value) + Send + 'static) {
        // As on Electron, a malformed id or query starts nothing and answers nothing.
        let (Ok(search_id), Ok(query)) = (parse_search_id(search_id), parse_query(query)) else { return };
        let _ = self.cancel(window, &Value::Null);
        let compiled = match compile(&query) {
            Ok(compiled) => compiled,
            Err(error) => {
                send(SEARCH_DONE_EVENT, json!({ "searchId": search_id, "files": 0, "matches": 0, "limitHit": false, "cancelled": false, "error": error }));
                return;
            }
        };
        let flag = Arc::new(AtomicBool::new(false));
        self.running.lock().unwrap().insert(window.to_string(), (search_id, flag.clone()));
        let this = self.clone();
        let window = window.to_string();
        std::thread::spawn(move || {
            let mut pending: Vec<Value> = Vec::new();
            let mut last_flush = Instant::now();
            let flush = |pending: &mut Vec<Value>, last_flush: &mut Instant| {
                for event in pending.drain(..) {
                    send(SEARCH_RESULT_EVENT, event);
                }
                *last_flush = Instant::now();
            };
            let stats = search_workspace(&workspace.real_root, &workspace.rules, &query, &compiled, &flag, SEARCH_MAX_MATCHES, |path, matches, total| {
                if flag.load(Ordering::Relaxed) {
                    return;
                }
                pending.push(json!({ "searchId": search_id, "path": path, "matches": matches, "total": total }));
                if pending.len() >= FLUSH_FILES || last_flush.elapsed() >= FLUSH_EVERY {
                    flush(&mut pending, &mut last_flush);
                }
            });
            let aborted = flag.load(Ordering::Relaxed);
            if !aborted {
                flush(&mut pending, &mut last_flush);
            }
            send(SEARCH_DONE_EVENT, json!({ "searchId": search_id, "files": stats.files, "matches": stats.matches, "limitHit": stats.limit_hit, "cancelled": aborted || stats.cancelled }));
            let mut running = this.running.lock().unwrap();
            if running.get(&window).is_some_and(|(_, current)| Arc::ptr_eq(current, &flag)) {
                running.remove(&window);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::tests::Scratch;

    fn query(pattern: &str, is_regex: bool, match_case: bool, whole_word: bool) -> Query {
        Query { pattern: pattern.into(), is_regex, match_case, whole_word, include: String::new(), exclude: String::new() }
    }

    fn columns(text: &str, q: &Query) -> Vec<(u64, u64, u64)> {
        let (found, _) = find_in_text(text, &compile(q).unwrap(), MAX_MATCHES_PER_FILE);
        found.iter().map(|m| (m["line"].as_u64().unwrap(), m["column"].as_u64().unwrap(), m["length"].as_u64().unwrap())).collect()
    }

    #[test]
    fn escapes_a_literal_query_and_honours_case_and_whole_word() {
        assert_eq!(columns("a.b axb A.B", &query("a.b", false, false, false)), vec![(1, 1, 3), (1, 9, 3)]);
        assert_eq!(columns("a.b A.B", &query("a.b", false, true, false)), vec![(1, 1, 3)]);
        assert_eq!(columns("cat concat cat_x cat", &query("cat", false, true, true)), vec![(1, 1, 3), (1, 18, 3)]);
    }

    #[test]
    fn reports_an_invalid_pattern_or_an_empty_query() {
        assert_eq!(compile(&query("", false, false, false)).err().unwrap(), "Type something to search for.");
        assert!(compile(&query("(", true, false, false)).err().unwrap().starts_with("Invalid regular expression"));
        assert!(compile(&query("a(?=b)", true, false, false)).err().unwrap().starts_with("Invalid regular expression"));
        assert!(compile(&query("\\/x", true, false, false)).is_ok());
    }

    #[test]
    fn gives_utf16_lines_and_columns_on_crlf_text_and_skips_empty_matches() {
        let q = query("b", false, true, false);
        assert_eq!(columns("ab\r\ncb\r\n", &q), vec![(1, 2, 1), (2, 2, 1)]);
        assert_eq!(columns("😀b", &q), vec![(1, 3, 1)]);
        assert_eq!(columns("xyz", &query("a*", true, true, false)), vec![]);
        assert_eq!(columns("one\ntwo", &query("^t", true, true, false)), vec![(2, 1, 1)]);
        assert_eq!(columns("one\ntwo", &query("o$", true, true, false)), vec![(2, 3, 1)]);
        // A pattern grep refuses per line still runs, finding nothing across lines.
        assert_eq!(columns("a\nb", &query("a\\nb", true, true, false)), vec![]);
    }

    #[test]
    fn cuts_a_long_line_around_the_match_and_points_inside_the_preview() {
        let line = format!("{}needle{}", "x".repeat(100), "y".repeat(300));
        let (found, _) = find_in_text(&line, &compile(&query("needle", false, true, false)).unwrap(), 10);
        let preview = found[0]["preview"].as_str().unwrap();
        let start = found[0]["previewStart"].as_u64().unwrap() as usize;
        assert!(preview.starts_with('…'));
        assert_eq!(preview.encode_utf16().skip(start).take(6).collect::<Vec<u16>>(), "needle".encode_utf16().collect::<Vec<u16>>());
        assert_eq!(found[0]["column"], 101);
        let short = find_in_text("\tab needle", &compile(&query("needle", false, true, false)).unwrap(), 10).0;
        assert_eq!(short[0]["preview"], " ab needle");
        assert_eq!(short[0]["previewStart"], 4);
    }

    #[test]
    fn caps_the_listed_matches_but_counts_them_all() {
        let (found, total) = find_in_text(&"a ".repeat(50), &compile(&query("a", false, true, false)).unwrap(), 10);
        assert_eq!((found.len(), total), (10, 50));
    }

    #[test]
    fn replaces_literally_or_with_groups_keeping_line_endings() {
        let literal = compile(&query("$x", false, true, false)).unwrap();
        assert_eq!(replace_in_text("a $x\r\n$x", &literal, "$1$&"), ("a $1$&\r\n$1$&".to_string(), 2));
        let groups = compile(&query("(\\w+)@(?<host>\\w+)", true, true, false)).unwrap();
        assert_eq!(replace_in_text("me@home", &groups, "$2/$1/$<host>/$$/$&/$3/$10"), ("home/me/home/$/me@home/$3/me0".to_string(), 1));
        let plain = compile(&query("(a)", true, true, false)).unwrap();
        assert_eq!(replace_in_text("a", &plain, "$<x>"), ("$<x>".to_string(), 1));
    }

    #[test]
    fn matches_globs_against_the_file_or_any_of_its_folders() {
        let globs = compile_globs("src, *.md").unwrap();
        assert!(path_matches("src/a/b.ts", &globs));
        assert!(path_matches("docs/x.md", &globs));
        assert!(!path_matches("lib/src.ts", &globs));
        assert!(compile_globs(" , ").is_none());
    }

    #[test]
    fn searches_files_with_include_exclude_and_ignore_rules_skipping_binary_files_and_stops_at_the_limit() {
        let dir = Scratch::new("search");
        dir.write("src/a.ts", "const needle = 1;\nneedle();\n");
        dir.write("src/b.md", "needle");
        dir.write("dist/c.ts", "needle");
        dir.write(".gitignore", "dist/\n");
        dir.write("node_modules/m.js", "needle");
        std::fs::write(dir.0.join("bin.dat"), b"needle\0").unwrap();
        let ws = Workspace::open(&dir.0).unwrap();
        let mut q = query("needle", false, true, false);
        let run = |q: &Query, max: usize| {
            let mut seen = Vec::new();
            let stats = search_workspace(&ws.real_root, &ws.rules, q, &compile(q).unwrap(), &AtomicBool::new(false), max, |path, matches, total| seen.push((path.to_string(), matches.len(), total)));
            seen.sort();
            (seen, stats)
        };
        let (seen, stats) = run(&q, SEARCH_MAX_MATCHES);
        assert_eq!(seen, vec![("src/a.ts".to_string(), 2, 2), ("src/b.md".to_string(), 1, 1)]);
        assert_eq!((stats.files, stats.matches, stats.limit_hit), (2, 3, false));
        q.include = "*.ts".into();
        assert_eq!(run(&q, SEARCH_MAX_MATCHES).0.len(), 1);
        q.include = String::new();
        q.exclude = "src".into();
        assert!(run(&q, SEARCH_MAX_MATCHES).0.is_empty());
        q.exclude = String::new();
        assert!(run(&q, 2).1.limit_hit);
        let cancelled = search_workspace(&ws.real_root, &ws.rules, &q, &compile(&q).unwrap(), &AtomicBool::new(true), 10, |_, _, _| panic!("no file after a cancel"));
        assert!(cancelled.cancelled);
    }

    #[test]
    fn replaces_on_disk_through_the_workspace_checking_every_path() {
        let dir = Scratch::new("replace");
        dir.write("a.txt", "foo foo\nbar");
        dir.write("b.txt", "nothing");
        let ws = Workspace::open(&dir.0).unwrap();
        let q = json!({ "pattern": "foo", "isRegex": false, "matchCase": true, "wholeWord": false, "include": "", "exclude": "" });
        let result = replace_in_files(&ws, &q, &json!("baz"), &json!(["a.txt", "b.txt", "../x.txt"])).unwrap();
        assert_eq!(result["files"], 1);
        assert_eq!(result["replacements"], 2);
        assert_eq!(result["failed"][0]["path"], "../x.txt");
        assert_eq!(dir.read("a.txt"), "baz baz\nbar");
        assert!(replace_in_files(&ws, &q, &json!(3), &json!([])).is_err());
        assert!(replace_in_files(&ws, &q, &json!("x"), &json!([1])).is_err());
    }

    #[test]
    fn accepts_only_a_well_formed_query_and_id() {
        assert!(parse_query(&json!({ "pattern": "a", "isRegex": false, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" })).is_ok());
        assert!(parse_query(&json!({ "pattern": "a", "isRegex": "no", "matchCase": false, "wholeWord": false, "include": "", "exclude": "" })).is_err());
        assert!(parse_query(&json!({ "pattern": "a".repeat(2001), "isRegex": false, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" })).is_err());
        assert!(parse_query(&json!(null)).is_err());
        assert!(parse_search_id(&json!(-1)).is_err());
        assert!(parse_search_id(&json!(1.5)).is_err());
        assert_eq!(parse_search_id(&json!(4)).unwrap(), 4);
    }

    #[test]
    fn runs_one_search_per_window_and_reports_done() {
        let dir = Scratch::new("searches");
        dir.write("a.txt", "needle");
        let ws = Arc::new(Workspace::open(&dir.0).unwrap());
        let searches = Arc::new(Searches::default());
        let (sender, receiver) = std::sync::mpsc::channel();
        let q = json!({ "pattern": "needle", "isRegex": false, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" });
        let tx = sender.clone();
        searches.start("main", ws.clone(), &json!(1), &q, move |channel, payload| tx.send((channel.to_string(), payload)).unwrap());
        let (channel, result) = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(channel, SEARCH_RESULT_EVENT);
        assert_eq!(result["path"], "a.txt");
        let (channel, done) = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(channel, SEARCH_DONE_EVENT);
        assert_eq!(done["files"], 1);
        assert_eq!(done["cancelled"], false);
        let bad = json!({ "pattern": "(", "isRegex": true, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" });
        searches.start("main", ws, &json!(2), &bad, move |channel, payload| sender.send((channel.to_string(), payload)).unwrap());
        let (_, error) = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(error["error"].as_str().unwrap().starts_with("Invalid regular expression"));
        assert!(searches.cancel("main", &json!("x")).is_err());
    }
}
