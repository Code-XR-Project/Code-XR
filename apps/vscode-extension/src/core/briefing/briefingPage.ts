import type { BriefingAnalysisLine, BriefingItem, BriefingSource, ProjectBriefing } from './briefingModels';
import { isFeaturePaused } from '../analysis/launch/pausedFeatures';
import { briefingStrings, type BriefingStrings } from './briefingLocale';

/**
 * The Project briefing panel (#646): one self-contained HTML page, shared by
 * both hosts. The VS Code extension shows it in a webview
 * (features/ai-agents/services/briefingPanel.ts); the Code-XR IDE shows the
 * same string in a sandboxed iframe (`@codexr/core/briefing/briefingPage`).
 *
 * Theme: every colour is a VS Code theme variable (`--vscode-*`) with a
 * light fallback, and a dark one under `prefers-color-scheme: dark` or the
 * `vscode-dark` body class, so the page follows VS Code's theme and, in the
 * IDE, the system's (or whatever `--vscode-*` variables the IDE defines).
 *
 * CSP: nothing loads from anywhere; the style and the one script carry the
 * nonce. The page posts `BriefingAction`s: through `acquireVsCodeApi()` in a
 * webview, else to `window.parent` (the IDE's iframe host).
 */

export type BriefingActionKind = 'open' | 'xr' | 'agent' | 'refresh' | 'copy' | 'tour';

export interface BriefingAction {
    readonly type: 'briefing-action';
    readonly action: BriefingActionKind;
    /** The item the action is about; absent for refresh and copy. */
    readonly itemId?: string;
}

const ACTIONS: readonly BriefingActionKind[] = ['open', 'xr', 'agent', 'refresh', 'copy', 'tour'];
/** The actions that may come without an item (the whole briefing). */
const ITEMLESS_ACTIONS: readonly BriefingActionKind[] = ['refresh', 'copy', 'agent', 'tour'];

/** Whether a message from the page is a well-formed action (about an item of `briefing`, when it names one). */
export function isBriefingAction(value: unknown, briefing?: ProjectBriefing): value is BriefingAction {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (record['type'] !== 'briefing-action' || !ACTIONS.includes(record['action'] as BriefingActionKind)) {
        return false;
    }
    const itemId = record['itemId'];
    if (itemId === undefined) {
        return ITEMLESS_ACTIONS.includes(record['action'] as BriefingActionKind);
    }
    return typeof itemId === 'string' && (!briefing || briefing.items.some((item) => item.id === itemId));
}

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Small line icons (24px grid, stroke = currentColor). */
const ICONS: Readonly<Record<string, string>> = {
    forecast: '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z"/><path d="M12 13l-2 4h3l-2 4"/>',
    knowledge: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    smells: '<path d="M17 7a6 6 0 1 0 1.6 6"/><path d="M18 3v5h-5"/>',
    history: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
    metrics: '<path d="M5 20V11M12 20V5M19 20v-6"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
    xr: '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    tour: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6"/>',
    agent: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
};

function icon(name: string): string {
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] ?? ''}</svg>`;
}

/** #654: the health timeline's trend under the summary, red when worse, green when better. */
function trendLine(headline: ProjectBriefing['headline'], t: BriefingStrings): string {
    if (!headline.trend) { return ''; }
    // A briefing written before N29 has no direction: read it off the English sentence.
    const tone = headline.trendDirection ?? (/\(worse\)$/.test(headline.trend) ? 'worse' : /\(better\)$/.test(headline.trend) ? 'better' : 'same');
    return `<p class="trend trend-${tone}" data-trend="${tone}">${escapeHtml(t.page.trend)} ${escapeHtml(headline.trend)}</p>`;
}

function titleHtml(item: BriefingItem): string {
    if (item.kind !== 'file') {
        return `<span class="name">${escapeHtml(item.title)}</span>`;
    }
    const slash = item.title.lastIndexOf('/');
    const dir = slash >= 0 ? item.title.slice(0, slash + 1) : '';
    return `<span class="path"><span class="dir">${escapeHtml(dir)}</span><span class="base">${escapeHtml(item.title.slice(slash + 1))}</span></span>`;
}

function sourceChip(source: BriefingSource, t: BriefingStrings): string {
    return `<span class="chip src-${source}">${icon(source)}${escapeHtml(t.sources[source])}</span>`;
}

function button(action: BriefingActionKind, label: string, itemId?: string, title?: string): string {
    return `<button type="button" class="action" data-action="${action}"${itemId ? ` data-item="${escapeHtml(itemId)}"` : ''}${title ? ` title="${escapeHtml(title)}"` : ''}>${icon(action)}<span>${escapeHtml(label)}</span></button>`;
}

function cardHtml(item: BriefingItem, t: BriefingStrings): string {
    const reasons = item.reasons.map((reason) => `<li class="src-${reason.source}"><span class="tag">${escapeHtml(reason.label)}</span><span class="why">${escapeHtml(reason.text)}</span></li>`).join('');
    const related = item.kind !== 'file' && item.related.length > 0
        ? `<div class="related">${item.related.slice(0, 6).map((file) => `<code>${escapeHtml(file)}</code>`).join('')}${item.related.length > 6 ? `<span class="more">${escapeHtml(t.page.more(item.related.length - 6))}</span>` : ''}</div>`
        : '';
    const actions = [
        item.path ? button('open', item.kind === 'file' ? t.page.openFile : t.page.openFirstFile, item.id, item.path) : '',
        item.xrMode ? button('xr', t.page.showInXr, item.id, t.xrModes[item.xrMode]) : '',
        button('agent', t.page.askAgent, item.id, t.page.askAgentTitle),
    ].join('');
    return `<li class="card level-${item.level.toLowerCase()} kind-${item.kind}" data-rank="${item.rank}">
<div class="rank" aria-hidden="true">${item.rank}</div>
<div class="body">
<div class="top"><span class="pill">${escapeHtml(t.page.levels[item.level])}</span><span class="kind">${escapeHtml(t.page.kinds[item.kind])}</span><span class="score" title="${escapeHtml(t.page.scoreTitle)}">${escapeHtml(t.page.score(item.score))}</span><span class="sources">${item.sources.map((source) => sourceChip(source, t)).join('')}</span></div>
<h2>${titleHtml(item)}</h2>
<div class="bar" aria-hidden="true"><i></i></div>
<ul class="reasons">${reasons}</ul>
${related}
<p class="advice"><strong>${escapeHtml(t.page.today)}</strong> ${escapeHtml(item.advice)}</p>
<div class="actions">${actions}</div>
</div>
</li>`;
}

function analysisTile(line: BriefingAnalysisLine, t: BriefingStrings): string {
    return `<li class="tile src-${line.source}${line.available ? '' : ' is-missing'}">${icon(line.source)}<div><b>${escapeHtml(t.sources[line.source])}</b><span>${escapeHtml(line.text)}</span></div></li>`;
}

/** Each card's score bar width, as rules of the nonce'd style block: the CSP refuses style attributes. */
function barRules(items: readonly BriefingItem[]): string {
    const top = Math.max(1, ...items.map((item) => item.score));
    return items.map((item) => `.card[data-rank="${item.rank}"] .bar i { width: ${Math.max(6, Math.round((item.score / top) * 100))}%; }`).join('\n');
}

const STYLE = `
:root {
  --bf-bg: #ffffff; --bf-fg: #1f2328; --bf-muted: #59636e; --bf-card: #f6f8fa; --bf-border: #d1d9e0; --bf-hover: #eef1f4;
  --bf-accent: #0969da; --bf-accent-fg: #ffffff; --bf-red: #cf222e; --bf-orange: #bc4c00; --bf-yellow: #9a6700; --bf-blue: #0969da; --bf-purple: #8250df; --bf-green: #1a7f37;
}
@media (prefers-color-scheme: dark) {
  :root { --bf-bg: #1e1e1e; --bf-fg: #cccccc; --bf-muted: #9d9d9d; --bf-card: #252526; --bf-border: #3c3c3c; --bf-hover: #2a2d2e;
    --bf-accent: #0e639c; --bf-accent-fg: #ffffff; --bf-red: #f14c4c; --bf-orange: #f2994a; --bf-yellow: #cca700; --bf-blue: #3794ff; --bf-purple: #b180d7; --bf-green: #89d185; }
}
body.vscode-light { --bf-bg: #ffffff; --bf-fg: #1f2328; --bf-muted: #59636e; --bf-card: #f6f8fa; --bf-border: #d1d9e0; --bf-hover: #eef1f4; }
body.vscode-dark, body.vscode-high-contrast { --bf-bg: #1e1e1e; --bf-fg: #cccccc; --bf-muted: #9d9d9d; --bf-card: #252526; --bf-border: #3c3c3c; --bf-hover: #2a2d2e; }
body {
  --bg: var(--vscode-editor-background, var(--bf-bg)); --fg: var(--vscode-foreground, var(--bf-fg)); --muted: var(--vscode-descriptionForeground, var(--bf-muted));
  --card: var(--vscode-editorWidget-background, var(--bf-card)); --border: var(--vscode-widget-border, var(--vscode-panel-border, var(--bf-border)));
  --hover: var(--vscode-list-hoverBackground, var(--bf-hover)); --accent: var(--vscode-button-background, var(--bf-accent)); --accent-fg: var(--vscode-button-foreground, var(--bf-accent-fg));
  --red: var(--vscode-charts-red, var(--bf-red)); --orange: var(--vscode-charts-orange, var(--bf-orange)); --yellow: var(--vscode-charts-yellow, var(--bf-yellow));
  --blue: var(--vscode-charts-blue, var(--bf-blue)); --purple: var(--vscode-charts-purple, var(--bf-purple)); --green: var(--vscode-charts-green, var(--bf-green));
  margin: 0; background: var(--bg); color: var(--fg);
  font-family: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", sans-serif); font-size: var(--vscode-font-size, 13px); line-height: 1.45;
}
.page { max-width: 980px; margin: 0 auto; padding: 22px 26px 40px; }
.eyebrow { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; color: var(--muted); font-size: 0.86em; letter-spacing: 0.02em; text-transform: uppercase; }
.eyebrow code { text-transform: none; font-family: var(--vscode-editor-font-family, ui-monospace, monospace); }
.headline { display: flex; gap: 14px; align-items: flex-start; margin: 10px 0 4px; }
.health { flex: none; display: inline-flex; align-items: center; gap: 7px; padding: 4px 10px; border-radius: 999px; font-weight: 600; font-size: 0.86em; margin-top: 6px;
  border: 1px solid color-mix(in srgb, var(--h) 45%, transparent); background: color-mix(in srgb, var(--h) 12%, transparent); color: var(--h); }
.health::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--h); }
.health-act { --h: var(--red); } .health-watch { --h: var(--orange); } .health-calm { --h: var(--green); }
h1 { font-size: 1.75em; font-weight: 650; margin: 0; letter-spacing: -0.01em; }
.summary { color: var(--muted); margin: 4px 0 16px; max-width: 72ch; }
.trend { margin: -10px 0 16px; font-weight: 600; font-size: 0.92em; } .trend-worse { color: var(--red); } .trend-better { color: var(--green); } .trend-same { color: var(--muted); }
.tiles { list-style: none; margin: 0 0 14px; padding: 0; display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
.tile { display: flex; gap: 9px; align-items: flex-start; padding: 9px 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); border-top: 3px solid var(--c); }
.tile .icon { color: var(--c); width: 18px; height: 18px; margin-top: 1px; }
.tile b { display: block; font-size: 0.92em; } .tile span { display: block; color: var(--muted); font-size: 0.88em; }
.tile.is-missing { opacity: 0.6; border-top-style: dashed; }
.toolbar { display: flex; flex-wrap: wrap; gap: 6px; justify-content: space-between; align-items: center; margin: 18px 0 10px; }
.toolbar h3 { margin: 0; font-size: 0.92em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 600; }
.toolbar .group { display: flex; gap: 6px; flex-wrap: wrap; }
.cards { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.card { display: grid; grid-template-columns: 44px 1fr; border: 1px solid var(--border); border-left: 4px solid var(--l); border-radius: 8px; background: var(--card); overflow: hidden; }
.level-high { --l: var(--red); } .level-medium { --l: var(--orange); } .level-low { --l: var(--blue); }
.rank { display: grid; place-items: start center; padding-top: 13px; font-size: 1.5em; font-weight: 700; color: var(--l); background: color-mix(in srgb, var(--l) 8%, transparent); }
.body { padding: 11px 14px 12px; min-width: 0; }
.top { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; font-size: 0.86em; }
.pill { padding: 1px 8px; border-radius: 999px; font-weight: 600; color: var(--l); background: color-mix(in srgb, var(--l) 14%, transparent); }
.kind, .score { color: var(--muted); }
.sources { display: inline-flex; gap: 5px; flex-wrap: wrap; margin-left: auto; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px 1px 5px; border-radius: 5px; border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); color: var(--c); font-size: 0.95em; }
.chip .icon { width: 13px; height: 13px; }
h2 { margin: 6px 0 6px; font-size: 1.12em; font-weight: 600; overflow-wrap: anywhere; }
.path { font-family: var(--vscode-editor-font-family, ui-monospace, monospace); font-weight: 500; }
.path .dir { color: var(--muted); } .path .base { font-weight: 700; }
.bar { height: 3px; border-radius: 2px; background: color-mix(in srgb, var(--l) 14%, transparent); margin-bottom: 8px; }
.bar i { display: block; height: 100%; border-radius: 2px; background: var(--l); }
.reasons { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.reasons li { display: grid; grid-template-columns: 10.5em 1fr; gap: 8px; align-items: baseline; }
.tag { justify-self: start; font-size: 0.82em; font-weight: 600; color: var(--c); padding: 0 6px; border-radius: 4px; background: color-mix(in srgb, var(--c) 13%, transparent); white-space: nowrap; }
.why { overflow-wrap: anywhere; }
.related { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.related code { font-family: var(--vscode-editor-font-family, ui-monospace, monospace); font-size: 0.86em; padding: 1px 6px; border-radius: 4px; border: 1px solid var(--border); background: var(--bg); }
.related .more { color: var(--muted); font-size: 0.86em; align-self: center; }
.advice { margin: 9px 0 0; padding: 6px 9px; border-radius: 6px; background: var(--bg); border: 1px solid var(--border); }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.action { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; min-height: 26px; border-radius: 5px; cursor: pointer; font: inherit; font-size: 0.92em;
  color: var(--fg); background: transparent; border: 1px solid var(--border); }
.action:hover { background: var(--hover); }
.action:focus-visible { outline: 1px solid var(--vscode-focusBorder, var(--accent)); outline-offset: 2px; }
.action[data-action="agent"] { color: var(--accent-fg); background: var(--accent); border-color: var(--accent); }
.action[data-action="agent"]:hover { background: var(--vscode-button-hoverBackground, var(--accent)); }
.icon { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.src-forecast { --c: var(--blue); } .src-knowledge { --c: var(--purple); } .src-smells { --c: var(--orange); } .src-history { --c: var(--green); } .src-metrics { --c: var(--muted); }
.empty { padding: 28px; text-align: center; color: var(--muted); border: 1px dashed var(--border); border-radius: 8px; }
.missing { color: var(--muted); font-size: 0.9em; margin-top: 14px; }
.foot { color: var(--muted); font-size: 0.85em; margin-top: 18px; }
@media (max-width: 560px) { .page { padding: 14px; } .reasons li { grid-template-columns: 1fr; gap: 2px; } .sources { margin-left: 0; } }
`;

const SCRIPT = `
(function () {
  var api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  function post(message) {
    if (api) { api.postMessage(message); } else if (window.parent && window.parent !== window) { window.parent.postMessage(message, '*'); }
    document.dispatchEvent(new CustomEvent('codexr-briefing-action', { detail: message }));
  }
  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target) { return; }
    var message = { type: 'briefing-action', action: target.getAttribute('data-action') };
    var item = target.getAttribute('data-item');
    if (item) { message.itemId = item; }
    post(message);
  });
})();
`;

/**
 * The page's one inline script, verbatim. A host whose own CSP a `srcdoc`
 * frame inherits (the Code-XR IDE, #646) allows exactly this script by its hash.
 */
export const BRIEFING_PAGE_SCRIPT = SCRIPT;

export interface BriefingPageOptions {
    readonly nonce: string;
    /** When the briefing was built ("2026-12-10 08:14"); shown in the footer. */
    readonly builtAt?: string;
}

/** The panel page for `briefing`. */
export function briefingPageHtml(briefing: ProjectBriefing, options: BriefingPageOptions): string {
    const nonce = options.nonce.replace(/[^A-Za-z0-9+/=_-]/g, '');
    const t = briefingStrings(briefing.locale);
    const { headline } = briefing;
    const eyebrow = [
        `<span>Code-XR</span><span aria-hidden="true">/</span><span>${escapeHtml(t.page.title)}</span>`,
        briefing.projectName ? `<span aria-hidden="true">/</span><span>${escapeHtml(briefing.projectName)}</span>` : '',
        briefing.head ? `<span aria-hidden="true">/</span><code>${escapeHtml(briefing.head)}</code>` : '',
    ].join('');
    const cards = briefing.items.length > 0
        ? `<ol class="cards">${briefing.items.map((item) => cardHtml(item, t)).join('\n')}</ol>`
        : `<p class="empty">${escapeHtml(t.page.empty)}</p>`;
    const toolbar = [
        // #1113: the Briefing tour runs in the Code Forecast, paused for now.
        briefing.items.some((item) => item.path) && !isFeaturePaused('forecast') ? button('tour', t.page.tour, undefined, t.page.tourTitle) : '',
        button('refresh', t.page.refresh),
        button('copy', t.page.copy, undefined, t.page.copyTitle),
        button('agent', t.page.askBriefing),
    ].join('');
    return `<!DOCTYPE html>
<html lang="${t.locale}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(t.page.title)}</title>
<style nonce="${nonce}">${STYLE}
${barRules(briefing.items)}
</style>
</head>
<body>
<main class="page">
<div class="eyebrow">${eyebrow}</div>
<div class="headline"><div><h1>${escapeHtml(headline.title)}</h1></div><span class="health health-${headline.health}">${escapeHtml(t.page.health[headline.health])}</span></div>
<p class="summary">${escapeHtml(headline.summary)}</p>${trendLine(headline, t)}
<ul class="tiles">${briefing.analyses.map((line) => analysisTile(line, t)).join('')}</ul>
<div class="toolbar"><h3>${escapeHtml(t.page.lookAtToday)}</h3><div class="group">${toolbar}</div></div>
${cards}
${briefing.missing.length > 0 ? `<p class="missing">${escapeHtml(t.page.notAvailable(briefing.missing))}</p>` : ''}
<p class="foot">${t.page.footer(briefing.items.length, briefing.candidates)}${options.builtAt ? escapeHtml(t.page.built(options.builtAt)) : ''}</p>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
