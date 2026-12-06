#!/usr/bin/env node
// Writes the Code-XR demo project ("demo lab") and its Git history into a folder.
//
//   node acceptance/fixtures/createDemoLab.mjs <target folder> [--force]
//
// The project is a small library / task board app in five languages (Python
// backend, TypeScript web client, JavaScript tools, Java + C legacy code) with
// the shapes the manual tests relied on: a hub module every service imports
// (backend/utils/validation.py), a large file with many functions
// (backend/services/reports.py), a test that fails on purpose (the Agent Flow
// test tower), and a history with a split, a rename and a delete.
//
// Everything is deterministic: fixed author, fixed dates, fixed contents, so
// two runs produce the same commit ids on every OS. Node only, plus `git`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEMO_AUTHOR = { name: 'Code-XR Demo', email: 'demo@code-xr.invalid' };

/** A Python function with a little branching, so metrics differ per function. */
function pyFn(name, args, branches, doc) {
    const lines = [`def ${name}(${args.join(', ')}):`, `    """${doc}"""`, '    result = []'];
    for (let i = 0; i < branches; i += 1) {
        lines.push(`    if ${args[0] || 'True'} and len(str(${args[0] || '0'})) > ${i}:`);
        lines.push(`        result.append(${i})`);
    }
    lines.push('    return result', '');
    return lines.join('\n');
}

function pyModule(header, fns) {
    return [header, '', ...fns].join('\n') + '\n';
}

const VALIDATION = pyModule('"""Shared validation helpers: every service imports this hub."""\nimport re\n', [
    pyFn('require_text', ['value', 'field'], 2, 'Reject empty or non-string values.'),
    pyFn('require_positive', ['value', 'field'], 2, 'Reject zero and negative numbers.'),
    pyFn('normalize_isbn', ['raw'], 3, 'Strip separators from an ISBN.'),
    pyFn('is_valid_email', ['address'], 2, 'A deliberately small email check.'),
]);

function service(name, imports, fns) {
    return pyModule(`"""${name}."""\nfrom backend.utils.validation import ${imports.join(', ')}\nfrom backend.models.book import Book\n`, fns);
}

const REPORT_FNS = [];
for (let i = 1; i <= 12; i += 1) {
    REPORT_FNS.push(pyFn(`report_section_${i}`, ['rows', 'options'], (i % 5) + 1, `Section ${i} of the monthly report.`));
}

/** Files of the first commit. Later commits patch this map. */
function initialFiles() {
    return {
        'README.md': '# Demo lab\n\nA small library and task board app used to test Code-XR.\n\nRun the tests with `python tools/run_tests.py`.\n',
        '.gitignore': '__pycache__/\n*.pyc\nnode_modules/\n',
        'backend/__init__.py': '',
        'backend/models/__init__.py': '',
        'backend/models/book.py': pyModule('"""Book model."""\nfrom dataclasses import dataclass\n', [
            '@dataclass\nclass Book:\n    isbn: str\n    title: str\n    copies: int = 1\n',
            pyFn('book_label', ['book'], 1, 'Human readable label.'),
        ]),
        'backend/models/member.py': pyModule('"""Member model."""\nfrom dataclasses import dataclass\n', [
            '@dataclass\nclass Member:\n    email: str\n    name: str\n',
            pyFn('member_label', ['member'], 1, 'Human readable label.'),
        ]),
        'backend/utils/__init__.py': '',
        'backend/utils/validation.py': VALIDATION,
        'backend/utils/dates.py': pyModule('"""Date helpers."""\n', [
            pyFn('days_between', ['start', 'end'], 2, 'Whole days between two dates.'),
            pyFn('is_overdue', ['due', 'today'], 1, 'True when a loan is late.'),
        ]),
        'backend/library.py': service('Everything in one module (split later)', ['require_text', 'normalize_isbn'], [
            pyFn('add_book', ['isbn', 'title'], 3, 'Add a book to the catalog.'),
            pyFn('find_book', ['isbn'], 2, 'Look a book up.'),
            pyFn('lend_book', ['isbn', 'member'], 4, 'Lend a copy.'),
            pyFn('return_book', ['isbn', 'member'], 3, 'Return a copy.'),
        ]),
        'backend/storage/__init__.py': '',
        'backend/storage/memory_store.py': pyModule('"""In-memory storage."""\n', [
            pyFn('save', ['key', 'value'], 1, 'Store a value.'),
            pyFn('load', ['key'], 1, 'Read a value.'),
        ]),
        'backend/api/__init__.py': '',
        'backend/api/routes.py': pyModule('"""HTTP routes."""\nfrom backend.utils.validation import require_text\n', [
            pyFn('get_books', ['request'], 2, 'GET /books.'),
            pyFn('post_loan', ['request'], 4, 'POST /loans.'),
        ]),
        'web/src/api.ts': 'export async function fetchBooks(base: string): Promise<unknown[]> {\n    const response = await fetch(`${base}/books`);\n    if (!response.ok) {\n        throw new Error(`HTTP ${response.status}`);\n    }\n    return response.json();\n}\n',
        'web/src/board.ts': 'export interface Card { id: string; title: string; done: boolean }\n\nexport function progress(cards: Card[]): number {\n    if (cards.length === 0) {\n        return 0;\n    }\n    return cards.filter((card) => card.done).length / cards.length;\n}\n\nexport function sortCards(cards: Card[]): Card[] {\n    return [...cards].sort((a, b) => (a.done === b.done ? a.title.localeCompare(b.title) : a.done ? 1 : -1));\n}\n',
        'tools/count_lines.js': "'use strict';\nconst fs = require('fs');\n\nfunction countLines(file) {\n    const text = fs.readFileSync(file, 'utf8');\n    return text === '' ? 0 : text.split('\\n').length;\n}\n\nmodule.exports = { countLines };\n",
        'tools/run_tests.py': '"""Runs tests/ with unittest (pytest is not required)."""\nimport sys\nimport unittest\n\nif __name__ == "__main__":\n    suite = unittest.defaultTestLoader.discover("tests", top_level_dir=".")\n    result = unittest.TextTestRunner(verbosity=2).run(suite)\n    sys.exit(0 if result.wasSuccessful() else 1)\n',
        'legacy/Isbn.java': 'public final class Isbn {\n    private Isbn() {}\n\n    public static boolean isValid(String raw) {\n        if (raw == null) {\n            return false;\n        }\n        String digits = raw.replace("-", "");\n        return digits.length() == 10 || digits.length() == 13;\n    }\n}\n',
        'legacy/isbn.c': '#include <string.h>\n\nint isbn_length(const char *raw) {\n    int n = 0;\n    for (size_t i = 0; i < strlen(raw); i++) {\n        if (raw[i] != \'-\') {\n            n++;\n        }\n    }\n    return n;\n}\n',
        'legacy/old_report.c': 'int legacy_total(int a, int b) {\n    return a + b;\n}\n',
        'tests/__init__.py': '',
        'tests/test_validation.py': 'import unittest\n\nfrom backend.utils.validation import normalize_isbn\n\n\nclass ValidationTest(unittest.TestCase):\n    def test_normalize(self):\n        self.assertIsInstance(normalize_isbn("978-3"), list)\n\n\nif __name__ == "__main__":\n    unittest.main()\n',
    };
}

/** The history: each step patches the file map and commits. */
const HISTORY = [
    { date: '2026-11-03T09:00:00Z', message: 'Scaffold the library app', apply: (files) => Object.assign(files, initialFiles()) },
    { date: '2026-11-08T10:30:00Z', message: 'Add the monthly reports service', apply: (files) => {
        files['backend/services/__init__.py'] = '';
        files['backend/services/reports.py'] = service('Monthly reports (the biggest module)', ['require_positive'], REPORT_FNS);
    } },
    { date: '2026-11-14T16:00:00Z', message: 'Split library.py into catalog and loans services', apply: (files) => {
        delete files['backend/library.py'];
        files['backend/services/catalog.py'] = service('Catalog service', ['require_text', 'normalize_isbn'], [
            pyFn('add_book', ['isbn', 'title'], 3, 'Add a book to the catalog.'),
            pyFn('find_book', ['isbn'], 2, 'Look a book up.'),
            pyFn('search_titles', ['query'], 3, 'Search titles by text.'),
        ]);
        files['backend/services/loans.py'] = service('Loans service', ['require_text', 'require_positive'], [
            pyFn('lend_book', ['isbn', 'member'], 4, 'Lend a copy.'),
            pyFn('return_book', ['isbn', 'member'], 3, 'Return a copy.'),
            pyFn('overdue_loans', ['loans', 'today'], 5, 'Loans past their due date.'),
        ]);
    } },
    { date: '2026-11-20T11:15:00Z', message: 'Rename tools/count_lines.js to tools/count-lines.js', apply: (files) => {
        files['tools/count-lines.js'] = files['tools/count_lines.js'];
        delete files['tools/count_lines.js'];
    } },
    { date: '2026-11-25T18:45:00Z', message: 'Remove the unused legacy report', apply: (files) => {
        delete files['legacy/old_report.c'];
    } },
    { date: '2026-12-01T08:20:00Z', message: 'Add a test that fails on purpose (Agent Flow test tower demo)', apply: (files) => {
        files['tests/test_demo_failure.py'] = 'import unittest\n\n\nclass DemoFailure(unittest.TestCase):\n    def test_fails_on_purpose(self):\n        self.assertEqual(1 + 1, 3, "fails on purpose: the Agent Flow test tower turns red")\n\n\nif __name__ == "__main__":\n    unittest.main()\n';
    } },
];

function git(cwd, args, env = {}) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function writeTree(root, files) {
    for (const entry of fs.readdirSync(root)) {
        if (entry !== '.git') {
            fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        }
    }
    for (const [rel, content] of Object.entries(files)) {
        const target = path.join(root, ...rel.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
    }
}

/** Creates the demo lab in `target` and returns its HEAD commit id. */
export function createDemoLab(target, { force = false } = {}) {
    const root = path.resolve(target);
    if (fs.existsSync(root) && fs.readdirSync(root).length > 0) {
        if (!force) {
            throw new Error(`${root} is not empty (pass --force to replace it)`);
        }
        fs.rmSync(root, { recursive: true, force: true });
    }
    fs.mkdirSync(root, { recursive: true });
    const identity = {
        GIT_AUTHOR_NAME: DEMO_AUTHOR.name, GIT_AUTHOR_EMAIL: DEMO_AUTHOR.email,
        GIT_COMMITTER_NAME: DEMO_AUTHOR.name, GIT_COMMITTER_EMAIL: DEMO_AUTHOR.email,
        GIT_CONFIG_NOSYSTEM: '1',
    };
    git(root, ['init', '-q', '-b', 'main'], identity);
    git(root, ['config', 'core.autocrlf', 'false']);
    git(root, ['config', 'commit.gpgsign', 'false']);
    const files = {};
    for (const step of HISTORY) {
        step.apply(files);
        writeTree(root, files);
        git(root, ['add', '-A']);
        git(root, ['commit', '-q', '-m', step.message], { ...identity, GIT_AUTHOR_DATE: step.date, GIT_COMMITTER_DATE: step.date });
    }
    return git(root, ['rev-parse', 'HEAD']);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
    const target = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
    if (!target) {
        console.error('usage: node acceptance/fixtures/createDemoLab.mjs <target folder> [--force]');
        process.exit(2);
    }
    const head = createDemoLab(target, { force: process.argv.includes('--force') });
    console.log(`[demo-lab] ${path.resolve(target)} at ${head}`);
}
