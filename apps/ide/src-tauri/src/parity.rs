//! #496: the Rust core against the TypeScript code it replaces on Tauri. The
//! expected outputs in apps/ide/test/fixtures/rust-parity/ are written by the
//! TypeScript implementation itself (test/rustParity.test.ts, which also fails
//! when they go stale); these tests run the Rust implementation on the same
//! inputs and compare.

use std::cmp::Ordering;

use serde_json::{json, Value};

use crate::collation::{default_locale, natural_collator};
use crate::ignore_rules::{is_ignored, parse_gitignore};
use crate::jsregex::canonicalize;
use crate::search::{compile, compile_globs, find_in_text, path_matches, replace_in_text, Query, MAX_MATCHES_PER_FILE};
use crate::workspace::{list_workspace_files, Workspace};

fn fixture(text: &str) -> Value {
    serde_json::from_str(text).expect("a parity fixture is JSON")
}

fn query_of(value: &Value) -> Query {
    Query {
        pattern: value["pattern"].as_str().unwrap().to_string(),
        is_regex: value["isRegex"].as_bool().unwrap(),
        match_case: value["matchCase"].as_bool().unwrap(),
        whole_word: value["wholeWord"].as_bool().unwrap(),
        include: String::new(),
        exclude: String::new(),
    }
}

#[test]
fn search_matches_previews_replacements_and_errors_like_typescript() {
    let cases = fixture(include_str!("../../test/fixtures/rust-parity/search.json"));
    let mut failures = Vec::new();
    for case in cases["cases"].as_array().unwrap() {
        let query = query_of(&case["query"]);
        let text = case["text"].as_str().unwrap();
        let actual = match compile(&query) {
            Err(message) => match case["error"].as_str() {
                Some(prefix) if message.starts_with(prefix) => continue,
                _ => json!({ "error": message }),
            },
            Ok(compiled) => {
                let (matches, total) = find_in_text(text, &compiled, MAX_MATCHES_PER_FILE);
                let mut actual = json!({ "total": total, "matches": matches });
                if let Some(replacement) = case["replacement"].as_str() {
                    let (replaced, count) = replace_in_text(text, &compiled, replacement);
                    actual["replaced"] = json!({ "text": replaced, "count": count });
                }
                actual
            }
        };
        let expected = if case.get("error").is_some() {
            json!({ "error": case["error"] })
        } else {
            let mut expected = json!({ "total": case["total"], "matches": case["matches"] });
            if case.get("replaced").is_some() {
                expected["replaced"] = case["replaced"].clone();
            }
            expected
        };
        if actual != expected {
            failures.push(format!("{} on {:?}\n  TypeScript: {expected}\n  Rust:       {actual}", case["query"], text));
        }
    }
    assert!(failures.is_empty(), "{} of {} search cases differ:\n{}", failures.len(), cases["cases"].as_array().unwrap().len(), failures.join("\n"));
}

#[test]
fn case_canonicalization_matches_v8_for_every_bmp_unit() {
    let table = fixture(include_str!("../../test/fixtures/rust-parity/canonicalize.json"));
    let mut expected: Vec<u16> = (0..=u16::MAX).collect();
    for pair in table["table"].as_array().unwrap() {
        expected[pair[0].as_u64().unwrap() as usize] = pair[1].as_u64().unwrap() as u16;
    }
    let differing: Vec<String> = (0..=u16::MAX).filter(|unit| canonicalize(*unit) != expected[*unit as usize]).map(|unit| format!("U+{unit:04X}")).collect();
    assert!(differing.is_empty(), "canonical forms differ from V8 for {differing:?}");
}

#[test]
fn gitignore_rules_and_globs_match_typescript() {
    let data = fixture(include_str!("../../test/fixtures/rust-parity/ignore.json"));
    let paths: Vec<(String, bool)> =
        data["paths"].as_array().unwrap().iter().map(|pair| (pair[0].as_str().unwrap().to_string(), pair[1].as_bool().unwrap())).collect();
    for case in data["gitignore"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        match parse_gitignore(text) {
            Ok(rules) => {
                let actual: Vec<bool> = paths.iter().map(|(path, is_dir)| is_ignored(path, *is_dir, &rules)).collect();
                let expected: Vec<bool> =
                    serde_json::from_value(case["ignored"].clone()).unwrap_or_else(|_| panic!("TypeScript refused {text:?}: {}", case["error"]));
                for (index, (a, e)) in actual.iter().zip(&expected).enumerate() {
                    assert_eq!(a, e, ".gitignore {text:?}, path {:?}", paths[index]);
                }
            }
            Err(message) => {
                let expected = case["error"].as_str().unwrap_or_else(|| panic!("Rust refused {text:?}: {message}"));
                // TypeScript's String(error) is "SyntaxError: " + V8's message; the reason's wording may differ.
                let prefix = &expected["SyntaxError: ".len()..expected.rfind("/: ").unwrap() + 3];
                assert!(message.starts_with(prefix), "{message:?} does not start with {prefix:?}");
            }
        }
    }
    for case in data["globs"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        match compile_globs(text) {
            Ok(globs) => {
                let actual: Option<Vec<bool>> = globs.map(|globs| paths.iter().map(|(path, _)| path_matches(path, &globs)).collect());
                let expected: Option<Vec<bool>> =
                    serde_json::from_value(case["matches"].clone()).unwrap_or_else(|_| panic!("TypeScript refused glob {text:?}: {}", case["error"]));
                assert_eq!(actual, expected, "glob {text:?}");
            }
            Err(message) => {
                let expected = case["error"].as_str().unwrap_or_else(|| panic!("Rust refused glob {text:?}: {message}"));
                let prefix = &expected[..expected.rfind("/: ").unwrap() + 3];
                assert!(message.starts_with(prefix), "{message:?} does not start with {prefix:?}");
            }
        }
    }
}

#[test]
fn natural_sort_matches_intl_collator_in_every_locale() {
    let data = fixture(include_str!("../../test/fixtures/rust-parity/collation.json"));
    assert_eq!(data["options"][0], json!({ "numeric": true, "sensitivity": "base" }), "the explorer's collator options changed in workspace.ts");
    let names: Vec<&str> = data["names"].as_array().unwrap().iter().map(|name| name.as_str().unwrap()).collect();
    let mut failures = Vec::new();
    for (locale, rows) in data["locales"].as_array().unwrap().iter().zip(data["orders"].as_array().unwrap()) {
        let collator = natural_collator(locale.as_str().unwrap());
        for (a, row) in names.iter().zip(rows.as_array().unwrap()) {
            for (b, sign) in names.iter().zip(row.as_str().unwrap().chars()) {
                let actual = match collator.compare(a, b) {
                    Ordering::Less => '<',
                    Ordering::Equal => '=',
                    Ordering::Greater => '>',
                };
                if actual != sign {
                    failures.push(format!("{locale}: {a:?} vs {b:?}: Intl {sign}, Rust {actual}"));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} comparisons differ:\n{}", failures.len(), failures.join("\n"));
}

/// False on a case-insensitive disk, where the tree cannot hold README.md and readme.md (the TypeScript test skips too).
fn case_sensitive(base: &std::path::Path) -> bool {
    std::fs::write(base.join("probe"), "").unwrap();
    !base.join("PROBE").exists()
}

#[test]
fn a_folder_lists_opens_and_renames_like_typescript() {
    let data = fixture(include_str!("../../test/fixtures/rust-parity/tree.json"));
    let dir = crate::workspace::tests::Scratch::new("parity-tree");
    if !case_sensitive(&dir.0) {
        return;
    }
    std::fs::remove_file(dir.0.join("probe")).unwrap();
    for file in data["files"].as_array().unwrap() {
        let file = file.as_str().unwrap();
        dir.write(file, if file == "nested/.gitignore" { "*.ts\n" } else { "" });
    }
    let gitignore = data["gitignore"][0].as_str().unwrap();
    dir.write(".gitignore", gitignore);
    let workspace = Workspace::open(&dir.0).unwrap();
    // The listings' order depends on the locale; the fixture's is compared when the OS's sorts alike.
    let same_locale = default_locale() == data["locale"][0].as_str().unwrap();
    for listing in data["listings"].as_array().unwrap() {
        let folder = &listing["folder"];
        let actual: Vec<Value> =
            workspace.list_directory(folder).unwrap().as_array().unwrap().iter().map(|entry| json!([entry["name"], entry["kind"], entry["ignored"]])).collect();
        let mut expected: Vec<Value> = listing["entries"].as_array().unwrap().clone();
        if same_locale {
            assert_eq!(actual, expected, "listing of {folder}");
        } else {
            let mut actual = actual;
            let key = |entry: &Value| entry.to_string();
            actual.sort_by_key(key);
            expected.sort_by_key(key);
            assert_eq!(actual, expected, "listing of {folder}");
        }
    }
    let (mut files, truncated) = list_workspace_files(&workspace.real_root, &parse_gitignore(gitignore).unwrap(), usize::MAX);
    assert!(!truncated);
    // Breadth first: never a deeper file before a shallower one.
    assert!(files.windows(2).all(|pair| pair[0].matches('/').count() <= pair[1].matches('/').count()), "{files:?}");
    files.sort();
    let expected: Vec<String> = serde_json::from_value(data["quickOpen"].clone()).unwrap();
    assert_eq!(files, expected);

    std::fs::hard_link(dir.0.join("zeta"), dir.0.join("zeta-link")).unwrap();
    let root = workspace.root.to_string_lossy().into_owned();
    for step in data["renames"].as_array().unwrap() {
        let actual = match workspace.rename(&step["from"], &step["to"]) {
            Ok(path) => json!({ "from": step["from"], "to": step["to"], "path": path }),
            Err(message) => json!({ "from": step["from"], "to": step["to"], "error": message.replace(&root, "<root>") }),
        };
        assert_eq!(&actual, step);
    }
    let after: Vec<Value> = workspace.list_directory(&json!("")).unwrap().as_array().unwrap().iter().map(|entry| entry["name"].clone()).collect();
    if same_locale {
        assert_eq!(Value::Array(after), data["after"]);
    }
}
