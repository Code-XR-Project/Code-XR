// #499: evaluated just before Monaco, so the timeline splits Monaco's download and parse from its evaluation.
import './monacoEvalStart.ts';
import * as monaco from 'monaco-editor';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { startupMark, startupMarkOnce } from '../startup/startupMarks.ts';
import { editorWorkerSlot } from './editorWorkerSlot.ts';

startupMark('monaco-evaluated');

/** #499: a worker's creation and its first message, the first time each kind starts. */
function timedWorker(label: string, worker: Worker): Worker {
    startupMarkOnce(`worker-created:${label}`);
    worker.addEventListener('message', () => startupMarkOnce(`worker-first-message:${label}`), { once: true });
    return worker;
}

/**
 * Monaco for the IDE (#14). The workers are bundled by Vite and served from
 * the app's own origin, so the CSP's `worker-src 'self'` holds; nothing is
 * fetched from a CDN. Syntax highlighting covers Monaco's built-in languages;
 * JSON, CSS, HTML and TypeScript/JavaScript also get their language services.
 */
globalThis.MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
        switch (label) {
            case 'json': return timedWorker('json', new JsonWorker());
            case 'css': case 'scss': case 'less': return timedWorker('css', new CssWorker());
            case 'html': case 'handlebars': case 'razor': return timedWorker('html', new HtmlWorker());
            case 'typescript': case 'javascript': return timedWorker('ts', new TsWorker());
            // O36 (#539): the one started ahead when there is one (editor/editorWorkerSlot.ts).
            default:
                startupMarkOnce('worker-requested:editor');
                return editorWorkerSlot.take();
        }
    },
};

// Each file is opened on its own, without the project's tsconfig or
// node_modules, so semantic checks would flag every import as unresolved.
// Syntax errors are still reported; project-aware checking is later work.
for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
    defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
}

/** #257: a colour theme of an extension, defined by extensions/themeController.ts; it wins over the OS scheme. */
let themeOverride: string | null = null;
const systemQuery = window.matchMedia('(prefers-color-scheme: dark)');
/**
 * #705: the built-in editor themes take the workbench's surfaces, lines and
 * accent from the design tokens (styles.css), so the editor sits on the same
 * graphite as the rest of the window and follows the accent preference.
 * Read at apply time: the tokens change with the OS theme and the settings.
 */
function token(name: string, fallback: string): string {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function defineWorkbenchTheme(dark: boolean): string {
    const name = dark ? 'codexr-dark' : 'codexr-light';
    const editor = token('--editor', dark ? '#17181b' : '#ffffff');
    const line = token('--line', dark ? '#232428' : '#e6e6e9');
    const hover = token('--hover', dark ? '#1f2024' : '#ededef');
    const active = token('--active', dark ? '#26272c' : '#e4e6eb');
    const accent = token('--accent', dark ? '#6aa5ff' : '#1b58c9');
    const muted = token('--muted', dark ? '#a0a1a8' : '#55565e');
    const subtle = token('--fg-subtle', dark ? '#6c6d75' : '#8a8a93');
    const overlay = token('--overlay', dark ? '#1f2024' : '#ffffff');
    const fg = token('--fg', dark ? '#ececee' : '#18181b');
    monaco.editor.defineTheme(name, {
        base: dark ? 'vs-dark' : 'vs',
        inherit: true,
        rules: [],
        colors: {
            'editor.background': editor,
            'editor.foreground': fg,
            'editorLineNumber.foreground': subtle,
            'editorLineNumber.activeForeground': muted,
            'editor.lineHighlightBackground': hover,
            'editor.lineHighlightBorder': editor,
            'editor.selectionBackground': `${accent}40`,
            'editor.inactiveSelectionBackground': `${accent}24`,
            'editorCursor.foreground': accent,
            'editorIndentGuide.background1': line,
            'editorIndentGuide.activeBackground1': active,
            'editorWhitespace.foreground': line,
            'editorGutter.background': editor,
            'editorWidget.background': overlay,
            'editorWidget.border': line,
            'editorSuggestWidget.background': overlay,
            'editorSuggestWidget.border': line,
            'editorSuggestWidget.selectedBackground': active,
            'editorHoverWidget.background': overlay,
            'editorHoverWidget.border': line,
            'minimap.background': editor,
            'scrollbarSlider.background': `${muted}33`,
            'scrollbarSlider.hoverBackground': `${muted}55`,
            'scrollbarSlider.activeBackground': `${muted}77`,
            'editorOverviewRuler.border': editor,
            'focusBorder': accent,
        },
    });
    return name;
}

const applyTheme = (): void => monaco.editor.setTheme(themeOverride ?? defineWorkbenchTheme(systemQuery.matches));
let following = false;

/** Light or dark, following the operating system like the rest of the workbench (or an extension's theme, #257). */
export function followSystemTheme(): void {
    applyTheme();
    if (!following) {
        following = true;
        systemQuery.addEventListener('change', applyTheme);
        // #705: the accent preference is an attribute on <html>; the editor follows it.
        new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-accent'] });
    }
}

/** #257: uses a theme defined with `monaco.editor.defineTheme`, or null to follow the OS again. */
export function setThemeOverride(name: string | null): void {
    themeOverride = name;
    applyTheme();
}

export { monaco };
