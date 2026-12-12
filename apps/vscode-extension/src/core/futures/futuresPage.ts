import type { FuturesComparison } from './futuresCompare';
import { FUTURES_MAX, FUTURES_MIN, type FutureStrategy, type FuturesSession } from './futuresModels';

/**
 * The Alternative futures panel page (#997), shared like the briefing page:
 * one self-contained document (a nonce'd style and script, no remote
 * resource) that the VS Code extension shows in a webview. The host posts
 * `{ type: 'state', state }` whenever the session changes and the page
 * renders it; the page posts `FuturesPageAction`s back through
 * `acquireVsCodeApi()` (or to its parent window when framed).
 *
 * Two views: a start form (task, 2-4 editable strategies, an optional test
 * command) while no session is open, and the session board (a card per
 * future with its live activity and numbers, the comparison table, the best
 * future per criterion, the trade-offs and the balanced suggestion, and the
 * actions). Theme colours come from VS Code's variables, with fallbacks.
 */

export interface FuturesPageState {
    /** The folder the futures run in, as shown ("my-project"). */
    readonly folderName: string;
    readonly session: FuturesSession | null;
    readonly comparison: FuturesComparison | null;
    /** The strategies the form starts with. */
    readonly defaults: readonly FutureStrategy[];
    /** False when the agent (Claude Code) cannot run here; the form says why and cannot start. */
    readonly agentAvailable: boolean;
    readonly agentMissingMessage: string | null;
    /** A long operation in progress ("Merging future B…"); disables the actions. */
    readonly busy: string | null;
    /** The last error, shown above the board. */
    readonly error: string | null;
    /** Whether an XR scene runs for this folder (the "Open in XR" button changes its label). */
    readonly sceneRunning: boolean;
}

export type FuturesPageAction =
    | { readonly type: 'ready' }
    | { readonly type: 'start'; readonly task: string; readonly strategies: readonly { readonly label: string; readonly brief: string }[]; readonly testCommand: string }
    | { readonly type: 'cancel' }
    | { readonly type: 'adopt'; readonly futureId: string }
    | { readonly type: 'discard' }
    | { readonly type: 'diff'; readonly futureId: string }
    | { readonly type: 'session'; readonly futureId: string }
    | { readonly type: 'xr' }
    | { readonly type: 'report' }
    | { readonly type: 'new' };

const FUTURE_ID = /^[A-D]$/;
type SimpleAction = 'ready' | 'cancel' | 'discard' | 'xr' | 'report' | 'new';
const SIMPLE_ACTIONS: readonly SimpleAction[] = ['ready', 'cancel', 'discard', 'xr', 'report', 'new'];

function text(value: unknown, max: number): string {
    return typeof value === 'string' ? value.slice(0, max) : '';
}

function strategiesOf(value: unknown): { label: string; brief: string }[] | null {
    if (!Array.isArray(value) || value.length < FUTURES_MIN || value.length > FUTURES_MAX) {
        return null;
    }
    return value.map((entry: unknown) => {
        const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        return { label: text(record['label'], 100), brief: text(record['brief'], 2000) };
    });
}

function futureAction(type: 'adopt' | 'diff' | 'session', futureId: unknown): FuturesPageAction | null {
    return typeof futureId === 'string' && FUTURE_ID.test(futureId) ? { type, futureId } : null;
}

/** A message from the page, checked: anything else is ignored by the host. */
export function parseFuturesAction(message: unknown): FuturesPageAction | null {
    if (!message || typeof message !== 'object') {
        return null;
    }
    const record = message as Record<string, unknown>;
    const type = record['type'];
    if (type === 'start') {
        const strategies = strategiesOf(record['strategies']);
        return strategies ? { type, task: text(record['task'], 10_000), strategies, testCommand: text(record['testCommand'], 500) } : null;
    }
    if (type === 'adopt' || type === 'diff' || type === 'session') {
        return futureAction(type, record['futureId']);
    }
    return SIMPLE_ACTIONS.find((simple) => simple === type) ? { type: type as SimpleAction } : null;
}

const STYLE = `
:root { color-scheme: light dark; }
body { margin: 0; font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: var(--vscode-font-size, 13px); color: var(--vscode-foreground, #ccc); background: var(--vscode-editor-background, #1e1e1e); }
.page { max-width: 1100px; margin: 0 auto; padding: 20px 24px 40px; }
.eyebrow { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--vscode-descriptionForeground, #999); display: flex; gap: 6px; }
h1 { font-size: 20px; font-weight: 600; margin: 6px 0 4px; }
h2 { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: var(--vscode-descriptionForeground, #999); margin: 24px 0 8px; }
p.lead { color: var(--vscode-descriptionForeground, #aaa); margin: 0 0 14px; max-width: 72ch; line-height: 1.5; }
label { display: block; font-weight: 600; margin: 12px 0 4px; }
textarea, input[type=text] { width: 100%; box-sizing: border-box; font: inherit; color: var(--vscode-input-foreground, #ddd); background: var(--vscode-input-background, #2a2a2a); border: 1px solid var(--vscode-input-border, #444); border-radius: 4px; padding: 6px 8px; }
textarea { resize: vertical; min-height: 64px; }
.strategy { display: grid; grid-template-columns: 28px 1fr; gap: 6px 10px; align-items: start; padding: 10px 0; border-top: 1px solid var(--vscode-panel-border, #333); }
.strategy .letter { font-weight: 700; font-size: 16px; padding-top: 4px; }
.strategy textarea { min-height: 44px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
button { font: inherit; cursor: pointer; border-radius: 4px; padding: 6px 12px; border: 1px solid transparent; color: var(--vscode-button-foreground, #fff); background: var(--vscode-button-background, #0e639c); min-height: 28px; }
button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
button.secondary { color: var(--vscode-button-secondaryForeground, #ddd); background: var(--vscode-button-secondaryBackground, #3a3d41); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
button.link { background: none; color: var(--vscode-textLink-foreground, #3794ff); padding: 4px 6px; }
button.danger { background: var(--vscode-inputValidation-errorBackground, #5a1d1d); color: var(--vscode-foreground, #fff); border-color: var(--vscode-inputValidation-errorBorder, #be1100); }
button:disabled { opacity: .5; cursor: default; }
.note { padding: 8px 12px; border-radius: 4px; margin: 10px 0; border-left: 3px solid var(--vscode-textLink-foreground, #3794ff); background: var(--vscode-textBlockQuote-background, rgba(127,127,127,.1)); line-height: 1.5; }
.note.error { border-left-color: var(--vscode-errorForeground, #f48771); }
.note.suggest { border-left-color: var(--vscode-testing-iconPassed, #73c991); }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.card { border: 1px solid var(--vscode-panel-border, #3c3c3c); border-radius: 6px; padding: 12px; background: var(--vscode-sideBar-background, rgba(127,127,127,.04)); display: flex; flex-direction: column; gap: 6px; }
.card.suggested { border-color: var(--vscode-testing-iconPassed, #73c991); }
.card.adopted { border-color: var(--vscode-textLink-foreground, #3794ff); border-width: 2px; }
.card h3 { margin: 0; font-size: 14px; display: flex; gap: 8px; align-items: baseline; }
.card h3 .letter { font-size: 18px; }
.chip { font-size: 11px; padding: 1px 7px; border-radius: 9px; border: 1px solid currentColor; white-space: nowrap; }
.s-running, .s-preparing, .s-measuring, .s-pending { color: var(--vscode-charts-blue, #3794ff); }
.s-ready { color: var(--vscode-testing-iconPassed, #73c991); }
.s-failed, .s-cancelled { color: var(--vscode-errorForeground, #f48771); }
.s-adopted { color: var(--vscode-textLink-foreground, #3794ff); }
.s-discarded { color: var(--vscode-descriptionForeground, #999); }
.activity { color: var(--vscode-descriptionForeground, #aaa); font-size: 12px; min-height: 1.2em; }
.brief { color: var(--vscode-descriptionForeground, #aaa); font-size: 12px; line-height: 1.4; }
.nums { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; font-variant-numeric: tabular-nums; font-size: 12px; }
.nums dt { color: var(--vscode-descriptionForeground, #aaa); }
.nums dd { margin: 0; text-align: right; }
.worse { color: var(--vscode-charts-orange, #d18616); }
.better { color: var(--vscode-charts-green, #89d185); }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border, #333); text-align: right; white-space: nowrap; }
th:first-child, td:first-child, th:nth-child(2), td:nth-child(2) { text-align: left; }
th { font-weight: 600; color: var(--vscode-descriptionForeground, #aaa); font-size: 12px; }
td.win { font-weight: 700; }
.wrap { overflow-x: auto; }
ul.plain { margin: 0; padding-left: 18px; line-height: 1.6; }
.summary { white-space: pre-wrap; font-size: 12px; line-height: 1.45; max-height: 9em; overflow: auto; border-top: 1px dashed var(--vscode-panel-border, #333); padding-top: 6px; }
.toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
.spinner { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: spin 1s linear infinite; vertical-align: -1px; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
`;

const SCRIPT = `
(function () {
  var api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  function post(message) { if (api) { api.postMessage(message); } else if (window.parent && window.parent !== window) { window.parent.postMessage(message, '*'); } }
  var root = document.getElementById('root');
  var state = null;
  var armed = null;
  var LETTERS = ['A', 'B', 'C', 'D'];
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function signed(n) { return n > 0 ? '+' + n : String(n); }
  function tone(n) { return n > 0 ? 'worse' : n < 0 ? 'better' : ''; }
  var STATUS = { pending: 'waiting', preparing: 'creating worktree', running: 'agent working', measuring: 'measuring', ready: 'ready', failed: 'failed', cancelled: 'cancelled', adopted: 'adopted', discarded: 'discarded' };
  var ACTIVE = { pending: 1, preparing: 1, running: 1, measuring: 1 };
  function button(action, label, cls, extra) { return '<button type="button" class="' + (cls || '') + '" data-action="' + action + '"' + (extra || '') + (state && state.busy ? ' disabled' : '') + '>' + esc(label) + '</button>'; }

  function formHtml() {
    var rows = (state.draft || state.defaults).map(function (s, i) {
      return '<div class="strategy"><div class="letter">' + LETTERS[i] + '</div><div><input type="text" data-field="label" data-index="' + i + '" value="' + esc(s.label) + '" aria-label="Future ' + LETTERS[i] + ' name">'
        + '<textarea data-field="brief" data-index="' + i + '" aria-label="Future ' + LETTERS[i] + ' approach">' + esc(s.brief) + '</textarea></div></div>';
    }).join('');
    var count = (state.draft || state.defaults).length;
    return '<h1>Explore alternative futures</h1>'
      + '<p class="lead">Describe a change. Claude Code implements it in ' + count + ' different ways at once, each in its own disposable git worktree, and Code-XR measures every result against the same commit so you can compare them side by side, here and as cities in XR, and adopt one.</p>'
      + (state.agentAvailable ? '' : '<div class="note error">' + esc(state.agentMissingMessage || 'Claude Code is not available.') + '</div>')
      + (state.error ? '<div class="note error">' + esc(state.error) + '</div>' : '')
      + '<label for="task">The change</label><textarea id="task" rows="5" placeholder="e.g. Add a discount code to the checkout, validated against the coupons list">' + esc(state.draftTask || '') + '</textarea>'
      + '<h2>Strategies</h2>' + rows
      + '<div class="row">' + (count < 4 ? button('add', 'Add a strategy', 'secondary') : '') + (count > 2 ? button('remove', 'Remove the last', 'secondary') : '') + '</div>'
      + '<label for="tests">Test command (optional, run in each future)</label><input type="text" id="tests" placeholder="e.g. npm test" value="' + esc(state.draftTests || '') + '">'
      + '<div class="row">' + button('start', 'Start ' + count + ' futures', '', state.agentAvailable ? '' : ' disabled') + '</div>'
      + '<p class="lead">Your uncommitted changes are not copied into the futures: they start from the last commit. Agents may edit files in their worktree without asking; shell commands still need permission and are refused in headless runs.</p>';
  }

  function winnersOf(id) {
    var c = state.comparison; if (!c) { return []; }
    return c.criteria.filter(function (k) { return k.winners.indexOf(id) >= 0; }).map(function (k) { return k.label; });
  }

  function cardHtml(f, row) {
    var suggested = state.comparison && state.comparison.suggestion && state.comparison.suggestion.futureId === f.id;
    var active = ACTIVE[f.status];
    var nums = row && row.measured ? '<dl class="nums">'
      + '<dt>Δ complexity</dt><dd class="' + tone(row.complexityDelta) + '">' + signed(row.complexityDelta) + '</dd>'
      + '<dt>Δ test complexity</dt><dd>' + signed(row.testComplexityDelta) + '</dd>'
      + '<dt>Δ lines of code</dt><dd>' + signed(row.codeLinesDelta) + '</dd>'
      + '<dt>Δ functions</dt><dd>' + signed(row.functionsDelta) + '</dd>'
      + '<dt>Files</dt><dd>' + row.filesChanged + (row.filesAdded ? ' (' + row.filesAdded + ' new)' : '') + '</dd>'
      + '<dt>Lines</dt><dd>+' + row.additions + ' / -' + row.deletions + '</dd>'
      + '<dt>Tests</dt><dd>' + (row.tests === 'passed' ? 'pass' : row.tests === 'failed' ? 'FAIL' : '—') + '</dd>'
      + '</dl>' : '';
    var wins = winnersOf(f.id);
    var closed = state.session.status === 'adopted' || state.session.status === 'discarded';
    var actions = [];
    if (f.commit && !closed) { actions.push(button('diff', 'Diff', 'secondary', ' data-future="' + f.id + '"')); }
    if (f.agentSessionId) { actions.push(button('session', 'Claude Code session', 'secondary', ' data-future="' + f.id + '"')); }
    if (f.status === 'ready' && !closed && !state.session.futures.some(function (o) { return ACTIVE[o.status]; })) {
      actions.push(button('adopt', armed === f.id ? 'Click again to adopt ' + f.id : 'Adopt ' + f.id, armed === f.id ? 'danger' : '', ' data-future="' + f.id + '"'));
    }
    return '<article class="card' + (suggested ? ' suggested' : '') + (f.status === 'adopted' ? ' adopted' : '') + '">'
      + '<h3><span class="letter">' + esc(f.id) + '</span><span>' + esc(f.strategy.label) + '</span></h3>'
      + '<div><span class="chip s-' + esc(f.status) + '">' + (active ? '<span class="spinner" aria-hidden="true"></span> ' : '') + esc(STATUS[f.status] || f.status) + '</span>' + (suggested ? ' <span class="chip s-ready">suggested</span>' : '') + '</div>'
      + '<div class="activity" aria-live="polite">' + esc(f.error || f.activity || '') + '</div>'
      + nums
      + (wins.length ? '<div class="brief">Best on: ' + esc(wins.join(', ').toLowerCase()) + '</div>' : '')
      + (f.summary ? '<div class="summary">' + esc(f.summary) + '</div>' : '<div class="brief">' + esc(f.strategy.brief) + '</div>')
      + (actions.length ? '<div class="row">' + actions.join('') + '</div>' : '')
      + '</article>';
  }

  function tableHtml() {
    var c = state.comparison; if (!c) { return ''; }
    var measured = c.rows.filter(function (r) { return r.measured; });
    if (measured.length === 0) { return ''; }
    function best(field) { var v = measured.map(function (r) { return r[field]; }); return Math.min.apply(null, v); }
    var minC = best('complexityDelta'), minFiles = best('filesChanged');
    var body = measured.map(function (r) {
      return '<tr><td>' + esc(r.id) + '</td><td>' + esc(r.label) + '</td>'
        + '<td class="' + tone(r.complexityDelta) + (r.complexityDelta === minC ? ' win' : '') + '">' + signed(r.complexityDelta) + '</td>'
        + '<td>' + signed(r.testComplexityDelta) + '</td><td>' + signed(r.codeLinesDelta) + '</td><td>' + signed(r.functionsDelta) + '</td>'
        + '<td class="' + (r.filesChanged === minFiles ? 'win' : '') + '">' + r.filesChanged + '</td><td>+' + r.additions + ' / -' + r.deletions + '</td>'
        + '<td>' + esc(r.hotspot ? r.hotspot.path + ' ' + signed(r.hotspot.complexityDelta) : '—') + '</td>'
        + '<td>' + (r.tests === 'passed' ? 'pass' : r.tests === 'failed' ? 'FAIL' : '—') + '</td></tr>';
    }).join('');
    return '<h2>Side by side</h2><div class="wrap"><table><thead><tr><th>Future</th><th>Strategy</th><th>Δ complexity</th><th>Δ test cx</th><th>Δ LOC</th><th>Δ functions</th><th>Files</th><th>Lines</th><th>Biggest growth</th><th>Tests</th></tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  function sessionHtml() {
    var s = state.session; var c = state.comparison;
    var rows = {}; (c ? c.rows : []).forEach(function (r) { rows[r.id] = r; });
    var running = s.futures.some(function (f) { return ACTIVE[f.status]; });
    var closed = s.status === 'adopted' || s.status === 'discarded';
    var tools = [];
    if (running) { tools.push(button('cancel', 'Cancel all', 'secondary')); }
    if (!closed) { tools.push(button('discard', 'Discard all', 'secondary')); }
    tools.push(button('xr', state.sceneRunning ? 'Show in the XR scene' : 'Open in XR', 'secondary'));
    tools.push(button('report', 'Markdown report', 'secondary'));
    if (closed) { tools.push(button('new', 'New futures')); }
    var outcome = s.status === 'adopted' ? '<div class="note suggest">Future ' + esc(s.adoptedFutureId) + ' was merged into ' + esc(s.baseBranch || 'your branch') + '. Every worktree and branch of this session was removed.</div>'
      : s.status === 'discarded' ? '<div class="note">Every future was discarded; nothing was merged.</div>' : '';
    return '<div class="eyebrow"><span>Code-XR</span><span>/</span><span>Alternative futures</span><span>/</span><span>' + esc(state.folderName) + '</span></div>'
      + '<h1>' + esc(s.task.split(/\\r?\\n/)[0]) + '</h1>'
      + '<p class="lead">From <code>' + esc(s.baseCommit.slice(0, 10)) + '</code>' + (s.baseBranch ? ' on ' + esc(s.baseBranch) : '') + (s.testCommand ? ' · tests: <code>' + esc(s.testCommand) + '</code>' : '') + (s.baseDirty ? ' · your uncommitted changes are not in the futures' : '') + '</p>'
      + (state.busy ? '<div class="note"><span class="spinner" aria-hidden="true"></span> ' + esc(state.busy) + '</div>' : '')
      + (state.error ? '<div class="note error">' + esc(state.error) + '</div>' : '')
      + outcome
      + '<div class="toolbar">' + tools.join('') + '</div>'
      + '<section class="cards">' + s.futures.map(function (f) { return cardHtml(f, rows[f.id]); }).join('') + '</section>'
      + tableHtml()
      + (c && c.suggestion && !closed ? '<div class="note suggest">' + esc(c.suggestion.reason) + '</div>' : '')
      + (c && c.tradeoffs.length ? '<h2>Trade-offs</h2><ul class="plain">' + c.tradeoffs.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' : '');
  }

  function readDraft() {
    var task = document.getElementById('task'); var tests = document.getElementById('tests');
    if (!task) { return; }
    state.draftTask = task.value; state.draftTests = tests ? tests.value : '';
    var draft = (state.draft || state.defaults).map(function (s) { return { label: s.label, brief: s.brief }; });
    document.querySelectorAll('[data-field]').forEach(function (el) { var i = Number(el.getAttribute('data-index')); if (draft[i]) { draft[i][el.getAttribute('data-field')] = el.value; } });
    state.draft = draft;
  }

  function render() {
    if (!state) { root.innerHTML = '<p class="lead">Loading…</p>'; return; }
    root.innerHTML = state.session ? sessionHtml() : formHtml();
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.type !== 'state') { return; }
    var keep = state && !state.session ? { draft: state.draft, draftTask: state.draftTask, draftTests: state.draftTests } : {};
    if (state && !state.session) { readDraft(); keep = { draft: state.draft, draftTask: state.draftTask, draftTests: state.draftTests }; }
    state = Object.assign({}, data.state, keep);
    render();
  });

  root.addEventListener('click', function (event) {
    var target = event.target.closest ? event.target.closest('button[data-action]') : null;
    if (!target || target.disabled) { return; }
    var action = target.getAttribute('data-action');
    var future = target.getAttribute('data-future');
    if (action === 'add' || action === 'remove') {
      readDraft();
      if (action === 'add' && state.draft.length < 4) { state.draft.push({ label: '', brief: '' }); }
      if (action === 'remove' && state.draft.length > 2) { state.draft.pop(); }
      render(); return;
    }
    if (action === 'start') {
      readDraft();
      post({ type: 'start', task: state.draftTask, strategies: state.draft, testCommand: state.draftTests }); return;
    }
    if (action === 'adopt') {
      if (armed !== future) { armed = future; render(); setTimeout(function () { if (armed === future) { armed = null; render(); } }, 5000); return; }
      armed = null; post({ type: 'adopt', futureId: future }); return;
    }
    if (action === 'new') { state.draft = null; }
    post(future ? { type: action, futureId: future } : { type: action });
  });
  render();
  post({ type: 'ready' });
})();
`;

/** The panel page; its content arrives with the first `state` message. */
export function futuresPageHtml(options: { readonly nonce: string }): string {
    const nonce = options.nonce.replace(/[^A-Za-z0-9+/=_-]/g, '');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Alternative futures</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main class="page" id="root"></main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
