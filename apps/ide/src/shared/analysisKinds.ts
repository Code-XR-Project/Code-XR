import { t, type MessageKey } from './i18n/i18n.ts';
import { getAllSupportedExtensions } from '@codexr/core/analysis/languages/supportedLanguages';

/**
 * #398: every analysis the IDE can start, in one table read by the context
 * menus (explorer, tabs, editor), the command palette, the Analysis view and
 * the main process's validation. They are the extension's "Code-XR: Analysis"
 * submenu: a file (XR, LivePanel), a folder and the whole project (XR, XR deep,
 * LivePanel, LivePanel deep), and the DOM of an HTML file. Each maps to one
 * call of the core's `AnalysisOrchestrator.orchestrateAnalysis`.
 */

export const ANALYSIS_KINDS = [
    'file-livepanel',
    'file-xr',
    'directory-livepanel',
    'directory-livepanel-deep',
    'directory-xr',
    'directory-xr-deep',
    'project-livepanel',
    'project-livepanel-deep',
    'project-xr',
    'project-xr-deep',
    'dom',
] as const;
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];

/**
 * The core's `AnalysisMode` and `TargetType` (core/analysis/session), restated
 * because the renderer may not import that module; the main process passes
 * them to `orchestrateAnalysis`, so a drift fails its type check.
 */
export type AnalysisMode = 'XR' | 'LivePanel' | 'VisualizeDOM';
export type TargetType = 'file' | 'directory';

/** What a kind analyses: one file, a folder of the open folder, or the open folder itself. */
export type AnalysisTarget = 'file' | 'directory' | 'project';

export interface AnalysisKindInfo {
    readonly id: AnalysisKind;
    /** The menu entry and, after "Code-XR: ", the palette title. */
    readonly label: string;
    /** The command palette's id; also what a keybinding names. */
    readonly commandId: string;
    readonly mode: AnalysisMode;
    readonly target: AnalysisTarget;
    readonly deep: boolean;
    /** The files a `file` kind applies to: the metric analyzer's languages, or HTML. */
    readonly files?: 'metric' | 'html';
}

const MODE_NAMES: Readonly<Record<AnalysisMode, string>> = { XR: 'XR', LivePanel: 'LivePanel', VisualizeDOM: 'DOM' };
const TARGET_NAMES: Readonly<Record<AnalysisTarget, MessageKey>> = { file: 'analysisKind.file', directory: 'analysisKind.folder', project: 'analysisKind.project' };

/** CI13 (#405): the label in the display language, read each time a menu or the palette draws it. */
function kindLabel(target: AnalysisTarget, mode: AnalysisMode, deep: boolean): string {
    if (mode === 'VisualizeDOM') {
        return t('analysisKind.visualizeDom');
    }
    return t(deep ? 'analysisKind.labelDeep' : 'analysisKind.label', { target: t(TARGET_NAMES[target]), mode: MODE_NAMES[mode] });
}

function info(id: AnalysisKind, target: AnalysisTarget, mode: AnalysisMode, deep: boolean, commandId: string): AnalysisKindInfo {
    const files = mode === 'VisualizeDOM' ? { files: 'html' as const } : target === 'file' ? { files: 'metric' as const } : {};
    return { id, get label() { return kindLabel(target, mode, deep); }, commandId, mode, target, deep, ...files };
}

/** In the extension's submenu order: file, folder, project, then the DOM. */
export const ANALYSIS_KIND_INFO: Readonly<Record<AnalysisKind, AnalysisKindInfo>> = {
    'file-livepanel': info('file-livepanel', 'file', 'LivePanel', false, 'codexr.analyseFileLivePanel'),
    'file-xr': info('file-xr', 'file', 'XR', false, 'codexr.analyseFileXr'),
    'directory-livepanel': info('directory-livepanel', 'directory', 'LivePanel', false, 'codexr.analyseFolderLivePanel'),
    'directory-livepanel-deep': info('directory-livepanel-deep', 'directory', 'LivePanel', true, 'codexr.analyseFolderLivePanelDeep'),
    'directory-xr': info('directory-xr', 'directory', 'XR', false, 'codexr.analyseFolderXr'),
    'directory-xr-deep': info('directory-xr-deep', 'directory', 'XR', true, 'codexr.analyseFolderXrDeep'),
    'project-livepanel': info('project-livepanel', 'project', 'LivePanel', false, 'codexr.analyseProjectLivePanel'),
    'project-livepanel-deep': info('project-livepanel-deep', 'project', 'LivePanel', true, 'codexr.analyseProjectLivePanelDeep'),
    'project-xr': info('project-xr', 'project', 'XR', false, 'codexr.analyseProjectXr'),
    'project-xr-deep': info('project-xr-deep', 'project', 'XR', true, 'codexr.analyseProjectXrDeep'),
    'dom': info('dom', 'file', 'VisualizeDOM', false, 'codexr.visualizeDom'),
};

/** What the extension's "Run Last" runs before any analysis was started (`analyzeProjectXRDeep`). */
export const DEFAULT_LAST_ANALYSIS_KIND: AnalysisKind = 'project-xr-deep';

export function isAnalysisKind(value: unknown): value is AnalysisKind {
    return (ANALYSIS_KINDS as readonly unknown[]).includes(value);
}

export function analysisKindInfo(kind: AnalysisKind): AnalysisKindInfo {
    return ANALYSIS_KIND_INFO[kind];
}

/** A file's lowercase extension with its dot (`.ts`), or `''`. */
function extensionOf(path: string): string {
    const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
    const dot = name.lastIndexOf('.');
    return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

const HTML_EXTENSIONS: ReadonlySet<string> = new Set(['.html', '.htm', '.xhtml']);
/**
 * The core's supported languages without HTML: the metric analyzer's own
 * contract (`isMetricAnalysisFile` in the core), which is what a file analysis
 * can measure.
 */
const METRIC_EXTENSIONS: ReadonlySet<string> = new Set(getAllSupportedExtensions().filter((extension) => !HTML_EXTENSIONS.has(extension)));

/** Whether a file analysis (XR or LivePanel) can measure this file. */
export function isMetricFile(path: string): boolean {
    return METRIC_EXTENSIONS.has(extensionOf(path));
}

/** Whether "Visualize DOM" applies to this file (the core's `LauncherVisualizeDOM.canVisualizeFile`). */
export function isDomFile(path: string): boolean {
    return HTML_EXTENSIONS.has(extensionOf(path));
}

/**
 * What a menu was opened on: a file or a folder (workspace paths, `/`
 * separated), or the open folder itself (the explorer's free space, the
 * palette's project entries).
 */
export type AnalysisSubject =
    | { readonly type: 'file'; readonly path: string }
    | { readonly type: 'directory'; readonly path: string }
    | { readonly type: 'project' };

/**
 * Whether a kind is offered on a subject, as the extension's `when` clauses
 * decide: file kinds on a file of a measured language, the DOM on an HTML
 * file, folder kinds on a folder, project kinds everywhere.
 */
export function kindAppliesTo(kind: AnalysisKind, subject: AnalysisSubject): boolean {
    const { target, files } = ANALYSIS_KIND_INFO[kind];
    switch (target) {
        case 'project': return true;
        case 'directory': return subject.type === 'directory';
        case 'file': return subject.type === 'file' && (files === 'html' ? isDomFile(subject.path) : isMetricFile(subject.path));
    }
}

/** The kinds a subject's menu offers, in catalogue order. */
export function applicableKinds(subject: AnalysisSubject): readonly AnalysisKindInfo[] {
    return ANALYSIS_KINDS.filter((kind) => kindAppliesTo(kind, subject)).map((kind) => ANALYSIS_KIND_INFO[kind]);
}

/** The arguments of `AnalysisOrchestrator.orchestrateAnalysis` for a kind, on its resolved absolute target. */
export interface OrchestratorArgs {
    readonly targetPath: string;
    readonly mode: AnalysisMode;
    readonly targetType: TargetType;
    readonly deep: boolean;
}

export function orchestratorArgs(kind: AnalysisKind, targetPath: string): OrchestratorArgs {
    const { mode, target, deep } = ANALYSIS_KIND_INFO[kind];
    // The project is the open folder: the core analyses it as a directory, as the extension does.
    return { targetPath, mode, targetType: target === 'file' ? 'file' : 'directory', deep };
}

/** The scene header's short name of what ran (#155): `XR · project, deep`, `LivePanel · file`, `DOM · file`. */
export function sceneKindLabel(kind: AnalysisKind): string {
    const { mode, target, deep } = ANALYSIS_KIND_INFO[kind];
    const what = target === 'directory' ? 'folder' : target;
    return `${MODE_NAMES[mode]} · ${what}${deep ? ', deep' : ''}`;
}

/** The view a kind opens, as the scene's title names it. */
export function sceneViewName(kind: AnalysisKind): string {
    return MODE_NAMES[ANALYSIS_KIND_INFO[kind].mode];
}
