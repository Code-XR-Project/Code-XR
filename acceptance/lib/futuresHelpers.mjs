// Helpers of the Alternative futures scenarios (#999, #1004, #1006): the real
// IDE on a demo lab, with the scripted futures agent (futuresAgent.mjs)
// standing in for Claude Code, and a person's steps on the Futures board.
// Nothing here changes the product: the agent is put where the IDE looks for
// the Claude Code adapter it installed itself, in a profile of the scenario's
// own.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAsClaudeCode } from './futuresAgent.mjs';
import { runBackend } from './project.mjs';
import { clickEl, closeToasts, fill, runCommand, sleep } from './agentchatHelpers.mjs';
import { dialogWindows, keyOnWindow, launchIsolated, raiseWindow, skipLaunchAnimation, waitAnalysisReady } from './overnightHelpers.mjs';

export const FUTURES_TASK = 'Make normalize_isbn in backend/utils/validation.py handle missing input safely.';
/** Runs tests/test_validation*.py: the base passes, future B breaks it, future C adds one. */
export const FUTURES_TEST_COMMAND = 'python3 -m unittest discover -s tests -p "test_validation*.py" -t .';
export const DEFAULT_LABELS = ['Minimal change', 'Clean structure', 'Defensive and tested'];

export function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * The IDE on a fresh demo lab, its `acp:claude` answered by the scripted
 * futures agent. Remote Control is off (its question would otherwise open on
 * the first Claude Code chat).
 */
export async function launchFuturesIde({ theme = 'dark' } = {}) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-profile-'));
    const agentLog = path.join(profile, 'futures-agent.jsonl');
    installAsClaudeCode(profile, agentLog);
    const session = await launchIsolated({
        profile,
        settings: {
            'workbench.welcomeTour': false,
            'workbench.startupAnimation': false,
            'workbench.colorTheme': theme,
            'agents.claude.remoteControl': 'never',
        },
    });
    const { ide } = session;
    await waitAnalysisReady(ide);
    await skipLaunchAnimation(ide);
    await ide.trustFolder();
    await closeToasts(ide);
    return { ...session, profile, agentLog, worktreeDir: path.join(profile, 'worktrees') };
}

/** The prompts the scripted agent received (JSON lines it appends). */
export function agentLogEntries(file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

/** The board state as main sends it (the same object the board renders). */
export function boardState(ide) {
    return ide.exec(() => window.codexr.futures.state());
}

/** The palette's "Alternative Futures: Explore a change...", then the start form, filled and sent as a person does. */
export async function startFuturesFromBoard(ide, { task = FUTURES_TASK, testCommand = FUTURES_TEST_COMMAND } = {}) {
    await runCommand(ide, 'Alternative Futures: Explore a change');
    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="fx-form"]')?.offsetParent), { timeout: 15000, what: 'the start form' });
    const form = await ide.exec(() => ({
        labels: [...document.querySelectorAll('[data-testid="fx-strategy-label"]')].map((input) => input.value),
        briefs: [...document.querySelectorAll('[data-testid="fx-strategy-brief"]')].map((input) => input.value),
        start: document.querySelector('[data-testid="fx-start"]')?.textContent.trim(),
    }));
    await fill(ide, '[data-testid="fx-task"]', task);
    await fill(ide, '[data-testid="fx-test-command"]', testCommand);
    await clickEl(ide, '[data-testid="fx-start"]', 'Start 3 futures');
    await ide.waitFor(() => document.querySelectorAll('[data-testid="fx-card"]').length >= 2, { timeout: 30000, what: 'the futures cards' });
    return form;
}

/** Waits until every future card is in one of `statuses` (default: ready). */
export function waitCardsSettled(ide, { statuses = ['ready'], timeout = 240000 } = {}) {
    return ide.waitFor((wanted) => {
        const cards = [...document.querySelectorAll('[data-testid="fx-card"]')];
        return cards.length > 0 && cards.every((card) => wanted.includes(card.dataset.status)) ? cards.map((card) => [card.dataset.future, card.dataset.status]) : null;
    }, { timeout, interval: 500, what: `every future ${statuses.join('/')}`, args: [statuses] });
}

/** What the board shows, read off its DOM as a person reads it. */
export function readBoard(ide) {
    return ide.exec(() => {
        const text = (node) => node?.textContent.replace(/\s+/g, ' ').trim() ?? null;
        return {
            sessionStatus: text(document.querySelector('[data-testid="fx-session-status"]')),
            cards: [...document.querySelectorAll('[data-testid="fx-card"]')].map((card) => ({
                id: card.dataset.future,
                status: card.dataset.status,
                suggested: card.dataset.suggested === 'true',
                label: text(card.querySelector('.fx-card-label')),
                statusText: text(card.querySelector('[data-testid="fx-status"]')),
                tests: text(card.querySelector('[data-testid="fx-tests"]')),
                files: [...card.querySelectorAll('.fx-file-list li')].map((li) => text(li)),
                filesCount: text(card.querySelector('.fx-files-count')),
                adopt: { disabled: card.querySelector('[data-testid="fx-adopt"]')?.disabled ?? null, hidden: card.querySelector('[data-testid="fx-adopt"]')?.hidden ?? null },
                openChat: !(card.querySelector('[data-testid="fx-open-chat"]')?.disabled ?? true),
                openDiff: !(card.querySelector('[data-testid="fx-open-diff"]')?.disabled ?? true),
            })),
            headers: [...document.querySelectorAll('[data-testid="fx-table"] thead th')].map((th) => text(th)),
            rows: [...document.querySelectorAll('[data-testid="fx-table"] tbody tr')].map((tr) => ({
                id: tr.dataset.future,
                suggested: tr.dataset.suggested === 'true',
                cells: [...tr.children].map((cell) => text(cell)),
                best: [...tr.children].map((cell, index) => (cell.classList.contains('is-best') ? index : -1)).filter((index) => index >= 0),
            })),
            criteria: [...document.querySelectorAll('[data-testid="fx-criteria"] li')].map((li) => [text(li.querySelector('.fx-criterion')), text(li.querySelector('.fx-winners'))]),
            tradeoffs: [...document.querySelectorAll('[data-testid="fx-tradeoffs"] li')].map((li) => text(li)),
            suggestion: text(document.querySelector('[data-testid="fx-suggestion"] .fx-suggestion-text')),
            caveat: text(document.querySelector('[data-testid="fx-suggestion"] .fx-suggestion-caveat')),
        };
    });
}

/**
 * Answers the IDE's native yes/no question (`app.confirm`: a GTK message
 * dialog on Linux whose buttons are OK, the default, and Cancel) with Return
 * on the dialog, as a person does. `beforeAnswer` runs while it is on screen
 * (a screenshot). Returns the dialog's title.
 */
export async function confirmNativeDialog(ide, { timeout = 10000, beforeAnswer } = {}) {
    const deadline = Date.now() + timeout;
    let dialog = null;
    while (Date.now() < deadline && !(dialog = dialogWindows(ide)[0])) { await sleep(200); }
    if (!dialog) { throw new Error('no confirmation dialog opened'); }
    raiseWindow(ide, dialog.id);
    await sleep(600);
    await beforeAnswer?.(dialog);
    keyOnWindow(ide, dialog.id, 'Return');
    for (let i = 0; i < 40 && dialogWindows(ide).some((window) => window.id === dialog.id); i += 1) { await sleep(150); }
    if (dialogWindows(ide).some((window) => window.id === dialog.id)) { throw new Error(`the dialog "${dialog.name}" is still open`); }
    return dialog.name;
}

/** Sets the colour theme as the person would in Settings, and waits for it to apply. */
export async function setTheme(ide, theme) {
    await ide.exec((value) => window.codexr.settings.update('user', 'workbench.colorTheme', value), theme);
    await sleep(900);
    await closeToasts(ide).catch(() => undefined);
}

/** Lines added and removed between two commits, from git itself (binary files count 0). */
export function numstat(cwd, from, to) {
    const out = git(cwd, 'diff', '--numstat', `${from}..${to}`);
    let additions = 0;
    let deletions = 0;
    const files = [];
    for (const line of out.split('\n').filter(Boolean)) {
        const [added, removed, file] = line.split('\t');
        additions += Number(added) || 0;
        deletions += Number(removed) || 0;
        files.push(file);
    }
    return { additions, deletions, files };
}

/** The worktrees git knows for a repository (porcelain), as { path, branch }. */
export function worktrees(cwd) {
    const out = git(cwd, 'worktree', 'list', '--porcelain');
    return out.split('\n\n').filter(Boolean).map((block) => ({
        path: /^worktree (.+)$/m.exec(block)?.[1] ?? null,
        branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null,
    }));
}

export function agentBranches(cwd) {
    const out = spawnSync('git', ['branch', '--list', 'codexr/agent/*', '--format=%(refname:short)'], { cwd, encoding: 'utf8' }).stdout || '';
    return out.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** The repository's stored futures sessions (`<git common dir>/codexr/futures/*.json`), newest first. */
export function storedSessions(cwd) {
    const common = path.resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir'));
    const dir = path.join(common, 'codexr', 'futures');
    if (!fs.existsSync(dir)) { return []; }
    return fs.readdirSync(dir).filter((name) => name.endsWith('.json'))
        .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')))
        .sort((a, b) => b.createdAt - a.createdAt);
}

/** The shared comparison's test-path rule (core futuresCompare.ts `isTestPath`): test code is counted apart. */
const TEST_PATH = /(^|\/)(tests?|__tests__|specs?|test-?utils?)\/|[._-](test|spec)s?\.[a-z0-9]+$/i;

/**
 * The change in cyclomatic complexity between two commits, per file and
 * summed apart for code and tests, measured here by running the Python
 * backend's functions mode on each file's two versions (`git show`): the
 * expectation a person would get by measuring the two versions themselves,
 * independent of the IDE's measuring path.
 */
export function complexityDelta(root, from, to, files) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-futures-measure-'));
    const sumAt = (commit, file) => {
        const shown = spawnSync('git', ['show', `${commit}:${file}`], { cwd: root, encoding: 'utf8' });
        if (shown.status !== 0) { return 0; }
        const target = path.join(scratch, commit.slice(0, 10), ...file.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, shown.stdout);
        const records = runBackend(['--mode', 'functions', '--type', 'file', '--target', target, '--project-root', path.join(scratch, commit.slice(0, 10))]);
        return records.flatMap((record) => record.functions ?? []).reduce((sum, fn) => sum + (fn.complexity ?? 0), 0);
    };
    const perFile = {};
    let code = 0;
    let tests = 0;
    for (const file of files) {
        const delta = sumAt(to, file) - sumAt(from, file);
        perFile[file] = delta;
        if (TEST_PATH.test(file)) { tests += delta; } else { code += delta; }
    }
    fs.rmSync(scratch, { recursive: true, force: true });
    return { code, tests, perFile };
}

/** "+3", "-2", "0", as the board writes a delta. */
export function signed(value) {
    return value > 0 ? `+${value}` : String(value);
}
