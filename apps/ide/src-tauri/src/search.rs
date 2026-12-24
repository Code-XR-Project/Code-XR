//! Search across the workspace (#165, served in Rust since #485). An agent's
//! search tool runs src/main/workspace/textSearch.ts with the same answers
//! (test/rustParity.test.ts), as src/shared/searchText.ts does on open files.
//! The files are those quick open lists (no `.git`, `node_modules`, entries the root `.gitignore` ignores, or symbolic links),
//! minus binary and very large files. Matching is per line, as in VS Code, so
//! `^` and `$` are a line's ends; columns, lengths and previews are counted in
//! UTF-16 units, as Monaco and the JavaScript version count.
//!
//! Patterns mean what they mean in JavaScript (#496): the TypeScript code
//! builds `new RegExp(source, 'g' | 'gi')`, so a regular expression query, and
//! a literal one that needs JavaScript's case rules, runs on [`JsRegex`]
//! (look-around, backreferences, ASCII `\w`/`\b`, the same case folding). A
//! literal query that is case-sensitive, or ASCII, means the same in Rust's
//! `regex` with Unicode off for `\b` and case: that fast path keeps
//! `grep-searcher`, which finds the lines that can match.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks, BinaryDetection, SearcherBuilder};
use regex::Regex;
use serde_json::{json, Value};

use crate::ignore_rules::{is_ignored, parse_gitignore, IgnoreRule};
use crate::jsregex::{JsMatch, JsRegex};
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
        record
            .get(key)
            .and_then(Value::as_str)
            .filter(|text| text.encode_utf16().count() <= max)
            .map(str::to_string)
            .ok_or_else(|| format!("Invalid search query field \"{key}\"."))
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

/// `query.pattern.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')`.
fn js_escape(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len() * 2);
    for c in pattern.chars() {
        if ".*+?^${}()|[]\\/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The query as a pattern, or the reason it is not one (compileQuery).
pub fn compile(query: &Query) -> Result<Compiled, String> {
    if query.pattern.is_empty() {
        return Err("Type something to search for.".into());
    }
    if !query.is_regex && (query.match_case || query.pattern.is_ascii()) {
        // The same matches as JavaScript: a literal, ASCII word boundaries, ASCII-only case folding.
        let literal = regex::escape(&query.pattern);
        let body = if query.whole_word { format!(r"(?-u:\b)(?:{literal})(?-u:\b)") } else { literal };
        let source = if query.match_case { body } else { format!("(?i-u:{body})") };
        let regex = Regex::new(&source).map_err(|error| format!("Invalid regular expression: {error}"))?;
        // A pattern grep refuses per line (one naming `\n`) is scanned line by line instead.
        let lines = RegexMatcherBuilder::new().line_terminator(Some(b'\n')).build(&source).ok();
        return Ok(Compiled { engine: Engine::Literal { regex, lines }, is_regex: false });
    }
    let mut source = if query.is_regex { query.pattern.clone() } else { js_escape(&query.pattern) };
    if query.whole_word {
        source = format!(r"\b(?:{source})\b");
    }
    let flags = if query.match_case { "g" } else { "gi" };
    // V8's SyntaxError message, wrapped as compileQuery wraps it; the reason's wording can differ.
    let regex = JsRegex::new(&source, !query.match_case)
        .map_err(|reason| format!("Invalid regular expression: Invalid regular expression: /{source}/{flags}: {reason}"))?;
    Ok(Compiled { engine: Engine::Js(regex), is_regex: query.is_regex })
}

enum Engine {
    Literal { regex: Regex, lines: Option<grep_regex::RegexMatcher> },
    Js(JsRegex),
}

pub struct Compiled {
    engine: Engine,
    is_regex: bool,
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// One match for display: 1-based line and column (UTF-16), and the line around it (preview()).
fn preview(units: &[u16], line_number: usize, start: usize, length: usize) -> Value {
    let from = start.saturating_sub(PREVIEW_BEFORE);
    // Do not cut a line just before the match when only a few characters precede it.
    let cut_start = if from <= 8 { 0 } else { from };
    let to = units.len().min(start + length + PREVIEW_AFTER);
    let body = String::from_utf16_lossy(&units[cut_start..to]).replace('\t', " ");
    let text = if cut_start > 0 { format!("…{body}") } else { body };
    let preview_start = if cut_start > 0 { start + 1 - cut_start } else { start };
    // trimEnd(): JavaScript's whitespace.
    let text = text.trim_end_matches(|c: char| (c as u32) <= 0xFFFF && crate::jsregex::is_js_space(c as u16));
    json!({ "line": line_number, "column": start + 1, "length": length, "preview": text, "previewStart": preview_start })
}

/// The line as findInText sees it: `text.split('\n')`, then one trailing `\r` removed.
fn strip_line(raw: &str) -> &str {
    let line = raw.strip_suffix('\n').unwrap_or(raw);
    line.strip_suffix('\r').unwrap_or(line)
}

/// Every non-empty match in `text`, line by line, at most `limit` listed; `total` counts them all (findInText).
pub fn find_in_text(text: &str, compiled: &Compiled, limit: usize) -> (Vec<Value>, usize) {
    let mut matches = Vec::new();
    let mut total = 0;
    match &compiled.engine {
        Engine::Literal { regex, lines } => {
            let mut scan = |line_number: usize, raw: &str| {
                let line = strip_line(raw);
                let mut units: Option<Vec<u16>> = None;
                for found in regex.find_iter(line) {
                    if found.start() == found.end() {
                        continue;
                    }
                    total += 1;
                    if matches.len() < limit {
                        let units = units.get_or_insert_with(|| line.encode_utf16().collect());
                        matches.push(preview(units, line_number, utf16_len(&line[..found.start()]), utf16_len(found.as_str())));
                    }
                }
            };
            match lines {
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
        }
        Engine::Js(regex) => {
            for (index, raw) in text.split('\n').enumerate() {
                let units: Vec<u16> = strip_line(raw).encode_utf16().collect();
                let subject = regex.subject(&units);
                let mut last_index = 0;
                while let Some(found) = regex.find_at(&subject, last_index) {
                    if found.end == found.start {
                        // An empty match ("a*", "^") finds nothing to show; step past it.
                        last_index = found.end + 1;
                        continue;
                    }
                    total += 1;
                    if matches.len() < limit {
                        matches.push(preview(&units, index + 1, found.start, found.end - found.start));
                    }
                    last_index = found.end;
                }
            }
        }
    }
    (matches, total)
}

/// "src/**, *.ts" as rules, or None when the field is empty (compileGlobs); a malformed glob is
/// the SyntaxError the TypeScript code throws.
pub fn compile_globs(text: &str) -> Result<Option<Vec<IgnoreRule>>, String> {
    let patterns: Vec<&str> = text
        .split(',')
        .map(|pattern| pattern.trim_matches(|c: char| (c as u32) <= 0xFFFF && crate::jsregex::is_js_space(c as u16)))
        .filter(|pattern| !pattern.is_empty())
        .collect();
    if patterns.is_empty() {
        return Ok(None);
    }
    parse_gitignore(&patterns.join("\n")).map(Some).map_err(|message| format!("SyntaxError: {message}"))
}

/// A file matches when it, or one of its folders, matches a pattern ("src" covers everything under src/).
pub fn path_matches(relative: &str, globs: &[IgnoreRule]) -> bool {
    if is_ignored(relative, false, globs) {
        return true;
    }
    let parts: Vec<&str> = relative.split('/').collect();
    (1..parts.len()).any(|depth| is_ignored(&parts[..depth].join("/"), true, globs))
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
pub fn search_workspace(
    root: &Path,
    rules: &[IgnoreRule],
    query: &Query,
    compiled: &Compiled,
    cancelled: &AtomicBool,
    max_matches: usize,
    mut on_file: impl FnMut(&str, Vec<Value>, usize),
) -> Result<Stats, String> {
    let include = compile_globs(&query.include)?;
    let exclude = compile_globs(&query.exclude)?;
    let (files, _) = list_workspace_files(root, rules, SEARCH_FILE_LIMIT);
    let mut stats = Stats { files: 0, matches: 0, limit_hit: false, cancelled: false };
    for file in files {
        if cancelled.load(Ordering::Relaxed) {
            stats.cancelled = true;
            return Ok(stats);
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
            return Ok(stats);
        }
    }
    stats.cancelled = cancelled.load(Ordering::Relaxed);
    Ok(stats)
}

/// Expands `$$`, `$&`, `$1`..`$99` and `$<name>` for one match, as expandReplacement does with the
/// arguments String.replace hands its callback; all in UTF-16 units, like the JavaScript strings.
pub fn expand_replacement(replacement: &[u16], line: &[u16], found: &JsMatch, regex: &JsRegex) -> Vec<u16> {
    let slice = |range: Option<(usize, usize)>| range.map_or(&[][..], |(start, end)| &line[start..end]);
    let group_count = found.groups.len();
    let is = |index: usize, c: char| replacement.get(index) == Some(&(c as u16));
    let digit = |index: usize| replacement.get(index).filter(|unit| (0x30..=0x39).contains(*unit)).map(|unit| (unit - 0x30) as usize);
    let mut out = Vec::with_capacity(replacement.len());
    let mut i = 0;
    while i < replacement.len() {
        if !is(i, '$') || i + 1 >= replacement.len() {
            out.push(replacement[i]);
            i += 1;
        } else if is(i + 1, '$') {
            out.push('$' as u16);
            i += 2;
        } else if is(i + 1, '&') {
            out.extend_from_slice(slice(Some((found.start, found.end))));
            i += 2;
        } else if is(i + 1, '<') {
            match replacement[i + 2..].iter().position(|unit| *unit == '>' as u16) {
                Some(close) => {
                    let token = &replacement[i..i + 3 + close];
                    if regex.has_named_groups() {
                        let name = String::from_utf16_lossy(&replacement[i + 2..i + 2 + close]);
                        out.extend_from_slice(slice(regex.named_group(found, &name)));
                    } else {
                        out.extend_from_slice(token);
                    }
                    i += 3 + close;
                }
                None => {
                    out.push('$' as u16);
                    i += 1;
                }
            }
        } else if let Some(first) = digit(i + 1) {
            let second = digit(i + 2);
            let two = second.map_or(first, |second| first * 10 + second);
            let length = if second.is_some() { 2 } else { 1 };
            if (1..=group_count).contains(&two) {
                out.extend_from_slice(slice(found.groups[two - 1]));
            } else if second.is_some() && (1..=group_count).contains(&first) {
                out.extend_from_slice(slice(found.groups[first - 1]));
                out.push(replacement[i + 2]);
            } else {
                out.extend_from_slice(&replacement[i..i + 1 + length]);
            }
            i += 1 + length;
        } else {
            out.push('$' as u16);
            i += 1;
        }
    }
    out
}

/// Replaces every non-empty match, line by line, keeping line endings (replaceInText).
pub fn replace_in_text(text: &str, compiled: &Compiled, replacement: &str) -> (String, usize) {
    let mut count = 0;
    let replacement_units: Vec<u16> = replacement.encode_utf16().collect();
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| {
            let (body, carriage) = match line.strip_suffix('\r') {
                Some(body) => (body, true),
                None => (line, false),
            };
            let replaced = match &compiled.engine {
                Engine::Literal { regex, .. } => regex
                    .replace_all(body, |_: &regex::Captures| {
                        count += 1;
                        replacement.to_string()
                    })
                    .into_owned(),
                Engine::Js(regex) => {
                    let units: Vec<u16> = body.encode_utf16().collect();
                    let subject = regex.subject(&units);
                    let mut out: Vec<u16> = Vec::with_capacity(units.len());
                    let (mut last_index, mut copied) = (0, 0);
                    while let Some(found) = regex.find_at(&subject, last_index) {
                        if found.end == found.start {
                            // Empty matches are not listed, so they are not replaced either.
                            last_index = found.end + 1;
                            continue;
                        }
                        count += 1;
                        out.extend_from_slice(&units[copied..found.start]);
                        if compiled.is_regex {
                            out.extend(expand_replacement(&replacement_units, &units, &found, regex));
                        } else {
                            out.extend_from_slice(&replacement_units);
                        }
                        copied = found.end;
                        last_index = found.end;
                    }
                    out.extend_from_slice(&units[copied..]);
                    // A lone surrogate (a match may split a pair without the `u` flag) is written as
                    // U+FFFD, as Node encodes such a string to UTF-8.
                    String::from_utf16_lossy(&out)
                }
            };
            if carriage {
                format!("{replaced}\r")
            } else {
                replaced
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
    let paths =
        paths.as_array().filter(|list| list.len() <= MAX_REPLACE_PATHS && list.iter().all(Value::is_string)).ok_or("Invalid list of files to replace in.")?;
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

    /// Whether a search of `window` is running (not cancelled nor done).
    #[cfg(test)]
    pub fn is_running(&self, window: &str) -> bool {
        self.running.lock().unwrap().contains_key(window)
    }

    /// Starts a search in the background; `send` delivers an event to the window.
    pub fn start(self: &Arc<Self>, window: &str, workspace: Arc<Workspace>, search_id: &Value, query: &Value, send: impl Fn(&str, Value) + Send + 'static) {
        // A malformed id or query starts nothing and answers nothing.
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
            let result = search_workspace(&workspace.real_root, &workspace.rules, &query, &compiled, &flag, SEARCH_MAX_MATCHES, |path, matches, total| {
                if flag.load(Ordering::Relaxed) {
                    return;
                }
                pending.push(json!({ "searchId": search_id, "path": path, "matches": matches, "total": total }));
                if pending.len() >= FLUSH_FILES || last_flush.elapsed() >= FLUSH_EVERY {
                    flush(&mut pending, &mut last_flush);
                }
            });
            match result {
                Ok(stats) => {
                    let aborted = flag.load(Ordering::Relaxed);
                    if !aborted {
                        flush(&mut pending, &mut last_flush);
                    }
                    send(
                        SEARCH_DONE_EVENT,
                        json!({ "searchId": search_id, "files": stats.files, "matches": stats.matches, "limitHit": stats.limit_hit, "cancelled": aborted || stats.cancelled }),
                    );
                }
                // A malformed include or exclude glob, as startSearch's catch reports it.
                Err(error) => {
                    send(SEARCH_DONE_EVENT, json!({ "searchId": search_id, "files": 0, "matches": 0, "limitHit": false, "cancelled": false, "error": error }))
                }
            }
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
        assert_eq!(
            compile(&query("(", true, false, false)).err().unwrap(),
            "Invalid regular expression: Invalid regular expression: /(/gi: Unbalanced parenthesis"
        );
        // Look-around and backreferences are JavaScript syntax, so they work (#496).
        assert_eq!(columns("ab ac", &query("a(?=b)", true, true, false)), vec![(1, 1, 1)]);
        assert_eq!(columns("xx xy", &query(r"(\w)\1", true, true, false)), vec![(1, 1, 2)]);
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
        let globs = compile_globs("src, *.md").unwrap().unwrap();
        assert!(path_matches("src/a/b.ts", &globs));
        assert!(path_matches("docs/x.md", &globs));
        assert!(!path_matches("lib/src.ts", &globs));
        assert!(compile_globs(" , ").unwrap().is_none());
        assert!(compile_globs("[z-a]").unwrap_err().starts_with("SyntaxError: Invalid regular expression: /^(?:.*/)?[z-a]$/: "));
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
            let stats = search_workspace(&ws.real_root, &ws.rules, q, &compile(q).unwrap(), &AtomicBool::new(false), max, |path, matches, total| {
                seen.push((path.to_string(), matches.len(), total))
            })
            .unwrap();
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
        let cancelled =
            search_workspace(&ws.real_root, &ws.rules, &q, &compile(&q).unwrap(), &AtomicBool::new(true), 10, |_, _, _| panic!("no file after a cancel"))
                .unwrap();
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
        assert!(parse_query(&json!({ "pattern": "a".repeat(2001), "isRegex": false, "matchCase": false, "wholeWord": false, "include": "", "exclude": "" }))
            .is_err());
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
