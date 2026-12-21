import { followSystemTheme, monaco } from './monaco.ts';
import { EDITOR_FONT_FAMILY, EDITOR_FONT_SIZE } from './editorFont.ts';
import { startupMark } from '../startup/startupMarks.ts';

/**
 * O30 (#533): a throwaway editor, created offscreen at idle once Monaco is loaded, drawn for one
 * frame and disposed with its model. JavaScriptCore (macOS) compiles each function the first
 * time it runs and keeps no code cache across launches: the audit measured ~250 ms creating the
 * first editor widget and ~400 ms more to its first drawn line. Paid here, while nobody waits,
 * the first file the person opens no longer pays it. Whether it runs is startup/editorWarmUpPolicy.ts.
 *
 * Starts no worker: the model is plain text in memory, and every feature that would ask the
 * editor worker for something (links, word-based suggestions, Unicode highlights, occurrences)
 * is off here; the editor is gone before any of their timers would fire anyway. It shows nothing
 * and takes no focus: fixed far left of the window, hidden from assistive technology and inert.
 */
export interface EditorWarmUp {
    /** Disposes at once (an editor was asked for): called before the real editor group is made. */
    cancel(): void;
    /** Settles once the throwaway editor is gone. */
    readonly done: Promise<void>;
}

/** Big enough for Monaco to lay out and draw a couple of lines, the gutter and the minimap. */
const WARM_UP_SIZE = { width: 320, height: 64 };
/** The most a warm-up lasts when the page gets no animation frames. */
const WARM_UP_TIMEOUT_MS = 1000;
const WARM_UP_TEXT = 'Code-XR\n\twarms the editor up\n';

export function warmUpEditor(): EditorWarmUp {
    startupMark('editor-warm-up-start');
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    Object.assign(host.style, {
        position: 'fixed', left: '-10000px', top: '0', width: `${WARM_UP_SIZE.width}px`, height: `${WARM_UP_SIZE.height}px`,
        overflow: 'hidden', pointerEvents: 'none', contain: 'strict',
    });
    document.body.append(host);
    // The same theme and font as the real editors, so the font measurement Monaco keeps is theirs.
    followSystemTheme();
    const model = monaco.editor.createModel(WARM_UP_TEXT, 'plaintext', monaco.Uri.from({ scheme: 'inmemory', path: '/codexr-editor-warm-up.txt' }));
    const editor = monaco.editor.create(host, {
        model,
        fontFamily: EDITOR_FONT_FAMILY,
        fontSize: EDITOR_FONT_SIZE,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        automaticLayout: false,
        readOnly: true,
        links: false,
        quickSuggestions: false,
        wordBasedSuggestions: 'off',
        occurrencesHighlight: 'off',
        selectionHighlight: false,
        codeLens: false,
        colorDecorators: false,
        unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
    });
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    let finished = false;
    const finish = (mark: string): void => {
        if (finished) {
            return;
        }
        finished = true;
        try {
            editor.dispose();
            model.dispose();
        } finally {
            host.remove();
            startupMark(mark);
            resolveDone();
        }
    };
    // Monaco draws in the next animation frame; the one after it has been painted. A page that
    // gets no frames (a hidden window) still lets the editor go.
    const drawn = (): string => (host.querySelector('.view-line') ? 'editor-warm-up-done' : 'editor-warm-up-undrawn');
    requestAnimationFrame(() => requestAnimationFrame(() => finish(drawn())));
    window.setTimeout(() => finish(drawn()), WARM_UP_TIMEOUT_MS);
    return { cancel: () => finish('editor-warm-up-cancelled'), done };
}
