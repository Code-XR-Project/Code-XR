import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { analysedFolderOf } from '@codexr/core/agent-context/analysisFiles';
import { readRiskSources } from '@codexr/core/agent-context/riskLens';
import type { ProjectBriefing } from '@codexr/core/briefing/briefingModels';
import { BRIEFING_PAGE_SCRIPT, briefingPageHtml, isBriefingAction } from '@codexr/core/briefing/briefingPage';
import { buildProjectBriefing } from '@codexr/core/briefing/projectBriefing';
import { briefingAgentPrompt, briefingGoThrough, briefingText } from '@codexr/core/briefing/briefingText';
import { briefingLocaleOf, briefingStrings, type BriefingLocale } from '@codexr/core/briefing/briefingLocale';
import { briefingWorkspacePath, type BriefingCommand, type BriefingTheme, type ProjectBriefingResult } from '../../shared/briefing.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #646: the Project Briefing of a window's analysis, for the IDE. The same
 * readers as the risk lens (`readRiskSources`: data.json, the dependency
 * graph, forecast/forecast.json, the evolution movie) and the shared builder
 * and page, so the IDE, VS Code and `get_project_briefing` rank the same
 * items. The briefing a window shows stays here, and every action its page
 * posts is checked against it before the renderer may act on it.
 *
 * #646 (N29): the page, its tab title, its messages and the agent drafts
 * follow the IDE's display language (`briefingLocaleOf`: Spanish for es,
 * else English). "Copy for an agent" stays English, byte for byte what
 * get_project_briefing returns by default, as in VS Code.
 */

export type BriefingBuild =
    | {
        readonly ok: true;
        readonly briefing: ProjectBriefing;
        /** The same briefing in English: "Copy for an agent". */
        readonly agentBriefing: ProjectBriefing;
        readonly folder: string | null;
    }
    | Extract<ProjectBriefingResult, { ok: false }>;

/**
 * The briefing of an analysis folder in `locale` (plus the English one agents
 * get), with the analysed folder as a workspace path of `workspaceRoot`.
 */
export async function projectBriefingOf(analysisDir: string | null, workspaceRoot: string | null, locale: BriefingLocale = 'en'): Promise<BriefingBuild> {
    if (!analysisDir || !fs.existsSync(path.join(analysisDir, 'data.json'))) {
        return { ok: false, reason: 'no-analysis' };
    }
    try {
        const sources = await readRiskSources(analysisDir);
        const analysed = analysedFolderOf(sources.records) ?? workspaceRoot;
        const named = (built: ProjectBriefing): ProjectBriefing => (built.projectName || !analysed ? built : { ...built, projectName: path.basename(analysed) });
        const briefing = named(buildProjectBriefing(sources, { locale }));
        const agentBriefing = locale === 'en' ? briefing : named(buildProjectBriefing(sources, { locale: 'en' }));
        return { ok: true, briefing, agentBriefing, folder: workspaceFolderOf(workspaceRoot, analysed) };
    } catch (error) {
        return { ok: false, reason: 'unreadable', message: errorText(error) };
    }
}

/** `folder` as a workspace path of `root` ('' for the root), or null when it is not inside it. */
export function workspaceFolderOf(root: string | null, folder: string | null): string | null {
    if (!root || !folder) {
        return null;
    }
    const relative = path.relative(path.resolve(root), path.resolve(folder));
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        return null;
    }
    return relative.split(path.sep).join('/');
}

/**
 * The command for a message of the page, or null for anything that is not a
 * well-formed action about this briefing (the frame is sandboxed, but its
 * messages are still data), or an item without a file of the open folder.
 * `agentBriefing` is the English briefing "Copy for an agent" copies (the
 * shown one when absent).
 */
export function briefingCommandOf(message: unknown, briefing: ProjectBriefing, folder: string | null, agentBriefing: ProjectBriefing = briefing): BriefingCommand | null {
    if (!isBriefingAction(message, briefing)) {
        return null;
    }
    const item = message.itemId === undefined ? undefined : briefing.items.find((candidate) => candidate.id === message.itemId);
    switch (message.action) {
        case 'refresh':
            return { kind: 'refresh' };
        case 'copy':
            return { kind: 'copy', text: briefingText(agentBriefing), message: briefingStrings(briefing.locale).panel.copied };
        case 'agent':
            return {
                kind: 'agent',
                text: item ? briefingAgentPrompt(item, briefing) : `${briefingText(briefing)}\n\n${briefingGoThrough(briefing)}`,
            };
        case 'tour': {
            // The Briefing tour of the whole list (docs/briefing/tour.md); the first item
            // with a file only picks the scene that is asked, as in VS Code.
            const anchor = briefing.items.find((candidate) => candidate.path);
            const target = briefingWorkspacePath(folder, anchor?.path ?? undefined);
            return target ? { kind: 'tour', path: target } : null;
        }
        case 'open':
        case 'xr': {
            const target = briefingWorkspacePath(folder, item?.path ?? undefined);
            if (!target) {
                return null;
            }
            return message.action === 'open' ? { kind: 'open', path: target } : { kind: 'xr', path: target, mode: item?.xrMode ?? null };
        }
        default:
            return null;
    }
}

/**
 * The CSP source of the briefing page's script. A `srcdoc` frame inherits the
 * workbench's policy (scripts `'self'` only), so the page's inline script runs
 * only if that policy allows it too: by this hash, which matches that one
 * constant script and nothing else (it only posts the page's actions to its parent).
 */
export function briefingScriptHash(): string {
    return `'sha256-${createHash('sha256').update(BRIEFING_PAGE_SCRIPT, 'utf8').digest('base64')}'`;
}

/** A CSS value that cannot close the style block or start another rule. */
const safeValue = (value: string): string => value.replace(/[<>{};\\]/g, '').trim();

/**
 * The shared page with the workbench's colours: the `--vscode-*` variables the
 * extensions' webviews get, set on the page's root in a style block carrying
 * the page's own nonce (its CSP refuses anything else). Without them the page
 * falls back to the system's light or dark palette.
 */
export function briefingSrcdoc(briefing: ProjectBriefing, options: { readonly nonce: string; readonly theme: BriefingTheme; readonly builtAt?: string }): string {
    const html = briefingPageHtml(briefing, options.builtAt === undefined ? { nonce: options.nonce } : { nonce: options.nonce, builtAt: options.builtAt });
    const nonce = options.nonce.replace(/[^A-Za-z0-9+/=_-]/g, '');
    const declarations = Object.entries(options.theme.vars)
        .filter(([name]) => /^--vscode-[A-Za-z0-9-]+$/.test(name))
        .map(([name, value]) => `${name}: ${safeValue(value)};`)
        .join(' ');
    const style = `<style nonce="${nonce}">:root { color-scheme: ${options.theme.dark ? 'dark' : 'light'}; ${declarations} }</style>`;
    return html.includes('</head>') ? html.replace('</head>', `${style}\n</head>`) : `${style}${html}`;
}

export interface BriefingPagesDeps {
    analysisDir(key: number): string | null;
    workspaceRoot(key: number): string | null;
    /** The IDE's display language (`getLocale()`); English when absent. */
    locale?(): string;
}

/** The briefing each window shows (by its key), so its page's actions are checked against it. */
export class BriefingPages {
    private readonly shown = new Map<number, { readonly briefing: ProjectBriefing; readonly agentBriefing: ProjectBriefing; readonly folder: string | null }>();

    private readonly deps: BriefingPagesDeps;

    constructor(deps: BriefingPagesDeps) {
        this.deps = deps;
    }

    async page(key: number, theme: BriefingTheme): Promise<ProjectBriefingResult> {
        const locale = briefingLocaleOf(this.deps.locale?.());
        const built = await projectBriefingOf(this.deps.analysisDir(key), this.deps.workspaceRoot(key), locale);
        if (!built.ok) {
            this.shown.delete(key);
            return built;
        }
        this.shown.set(key, { briefing: built.briefing, agentBriefing: built.agentBriefing, folder: built.folder });
        const builtAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
        return {
            ok: true,
            html: briefingSrcdoc(built.briefing, { nonce: randomBytes(16).toString('hex'), theme, builtAt }),
            items: built.briefing.items.length,
            title: briefingStrings(locale).panel.tabTitle,
            locale,
        };
    }

    action(key: number, message: unknown): BriefingCommand | null {
        const shown = this.shown.get(key);
        return shown ? briefingCommandOf(message, shown.briefing, shown.folder, shown.agentBriefing) : null;
    }

    forget(key: number): void {
        this.shown.delete(key);
    }
}
