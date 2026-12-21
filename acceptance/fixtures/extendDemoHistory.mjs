#!/usr/bin/env node
// Gives a demo lab a long Git history (#631): a few hundred deterministic
// commits on top of createDemoLab.mjs, so the analyses that learn from or
// replay history have something to work on:
//
// - Code forecast (#618) needs at least 75 commits; the hot files
//   (backend/services/loans.py, backend/services/billing.py) take most of the
//   changes and nearly all the bug fixes, so the model has a signal to find.
// - Project evolution anomalies (#622): the hot files grow in bursts against
//   a quiet start, and a 900-line bulk import lands in one tagged commit
//   (`v2.0`) and is removed again later (`v2.1`); which of these become
//   anomalies depends on the frames the movie's sampler picks.
// - Architecture smells (#624): billing.py and loans.py import each other (a
//   cycle) on top of the demo lab's hub module (backend/utils/validation.py).
//
//   node acceptance/fixtures/extendDemoHistory.mjs <demo lab folder> [--commits 300]
//
// Deterministic like the demo lab: fixed authors, dates, contents and a
// seeded generator, so two runs give the same commit ids.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const AUTHORS = [
    { name: 'Code-XR Demo', email: 'demo@code-xr.invalid' },
    { name: 'Ada Demo', email: 'ada@code-xr.invalid' },
    { name: 'Linus Demo', email: 'linus@code-xr.invalid' },
];

/** The files that change, with a weight (how often) and a fix share (how often the change is a bug fix). */
const CHURN = [
    { file: 'backend/services/loans.py', weight: 9, fix: 0.45 },
    { file: 'backend/services/billing.py', weight: 8, fix: 0.5 },
    { file: 'backend/api/routes.py', weight: 5, fix: 0.15 },
    { file: 'backend/services/catalog.py', weight: 3, fix: 0.1 },
    { file: 'backend/services/reports.py', weight: 2, fix: 0.05 },
    { file: 'backend/utils/dates.py', weight: 2, fix: 0.05 },
    { file: 'backend/models/member.py', weight: 1, fix: 0 },
    { file: 'web/src/board.ts', weight: 2, fix: 0.1 },
    { file: 'tools/count-lines.js', weight: 1, fix: 0 },
];

const BULK_DIR = 'backend/legacy_import';

/** Mulberry32: a tiny seeded generator, the same sequence on every platform. */
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function pick(random, entries) {
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
    let roll = random() * total;
    for (const entry of entries) {
        roll -= entry.weight;
        if (roll < 0) { return entry; }
    }
    return entries[entries.length - 1];
}

function pyFunction(name, branches) {
    const lines = [`def ${name}(value, options=None):`, `    """Step ${name}."""`, '    total = 0'];
    for (let i = 0; i < branches; i += 1) {
        lines.push(`    if value and len(str(value)) > ${i}:`, `        total += ${i + 1}`);
    }
    lines.push('    return total', '');
    return lines.join('\n');
}

function tsFunction(name, branches) {
    const lines = [`export function ${name}(value: number): number {`, '    let total = 0;'];
    for (let i = 0; i < branches; i += 1) {
        lines.push(`    if (value > ${i}) {`, `        total += ${i + 1};`, '    }');
    }
    lines.push('    return total;', '}', '');
    return lines.join('\n');
}

function jsFunction(name, branches) {
    return tsFunction(name, branches).replace(/^export /, '').replace(/: number/g, '');
}

function functionFor(file, name, branches) {
    if (file.endsWith('.ts')) { return tsFunction(name, branches); }
    if (file.endsWith('.js')) { return jsFunction(name, branches); }
    return pyFunction(name, branches);
}

function bulkModule(index) {
    const parts = [`"""Bulk loader ${index}: records imported from the old system."""`, ''];
    for (let i = 0; i < 18; i += 1) {
        parts.push(pyFunction(`load_batch_${index}_${i}`, 2 + (i % 4)));
    }
    return parts.join('\n') + '\n';
}

function git(root, args, env = {}) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

/**
 * Appends `commits` commits to the demo lab at `root` and returns the new head.
 * @param {string} root a folder written by createDemoLab
 * @param {{ commits?: number, start?: string, stepMinutes?: number, authors?: Array<{ name: string, email: string }> }} options
 *   `authors` replaces the three fixed authors (a scenario that needs, say, an accented name).
 */
export function extendDemoHistory(root, { commits = 300, start = '2026-12-01T12:00:00Z', stepMinutes = 38, authors = AUTHORS } = {}) {
    const random = seeded(631);
    const startMs = Date.parse(start);
    const abs = (rel) => path.join(root, ...rel.split('/'));
    const write = (rel, text) => { fs.mkdirSync(path.dirname(abs(rel)), { recursive: true }); fs.writeFileSync(abs(rel), text, 'utf8'); };
    const append = (rel, text) => write(rel, (fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf8') : '') + text);
    const bulkAt = Math.round(commits * 0.82);
    const deleteAt = Math.round(commits * 0.9);
    const counters = new Map();

    for (let n = 0; n < commits; n += 1) {
        const date = new Date(startMs + n * stepMinutes * 60_000).toISOString();
        const author = authors[n % authors.length];
        const env = {
            GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
            GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
            GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_CONFIG_NOSYSTEM: '1',
        };
        let message;
        let tag = null;
        if (n === 0) {
            write('backend/services/billing.py', '"""Billing: late fees for loans."""\nfrom backend.utils.validation import require_positive\nfrom backend.services.loans import overdue_loans\n\n\n' + pyFunction('fee_for', 3));
            append('backend/services/loans.py', '\nfrom backend.services.billing import fee_for  # noqa: E402\n');
            message = 'Add billing: late fees computed from overdue loans';
        } else if (n === bulkAt - 1) {
            append('README.md', '\nPreparing the bulk import from the old system.\n');
            message = 'Document the bulk import';
            tag = 'v1.9';
        } else if (n === bulkAt) {
            for (let i = 0; i < 6; i += 1) { write(`${BULK_DIR}/loader_${i}.py`, bulkModule(i)); }
            write(`${BULK_DIR}/__init__.py`, '');
            message = 'Import the legacy loaders in one go';
            tag = 'v2.0';
        } else if (n === deleteAt) {
            fs.rmSync(abs(BULK_DIR), { recursive: true, force: true });
            message = 'Remove the legacy loaders again';
            tag = 'v2.1';
        } else {
            const entry = pick(random, CHURN);
            const isFix = random() < entry.fix;
            const count = (counters.get(entry.file) ?? 0) + 1;
            counters.set(entry.file, count);
            const stem = path.basename(entry.file).replace(/[^a-z]/gi, '_').toLowerCase();
            append(entry.file, '\n' + functionFor(entry.file, `${stem}_${isFix ? 'guard' : 'step'}_${count}`, 1 + Math.floor(random() * 4)));
            message = isFix
                ? `Fix ${['an off-by-one', 'a crash', 'a wrong total', 'a regression'][count % 4]} in ${path.basename(entry.file)}`
                : `Extend ${path.basename(entry.file)} with step ${count}`;
        }
        git(root, ['add', '-A']);
        git(root, ['commit', '-q', '-m', message], env);
        if (tag) { git(root, ['tag', tag], env); }
    }
    return git(root, ['rev-parse', 'HEAD']);
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const target = process.argv[2];
    if (!target) {
        console.error('usage: node acceptance/fixtures/extendDemoHistory.mjs <demo lab folder> [--commits N]');
        process.exit(2);
    }
    const at = process.argv.indexOf('--commits');
    const commits = at > 0 ? Number(process.argv[at + 1]) : 300;
    console.log(extendDemoHistory(path.resolve(target), { commits }));
}
