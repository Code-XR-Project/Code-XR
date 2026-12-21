import type { BrowserWindow } from './host/desktop.ts';
import { APP_ORIGIN, originOf } from './security.ts';
import { IPC_EVENTS } from '../shared/api.ts';
import { auditA11y, INTERACTIVE_SELECTOR, type A11ySnapshot } from '../shared/a11yAudit.ts';

/**
 * `--codexr-smoke`: start the IDE hidden, probe the security baseline from
 * inside the real renderer, print one result line and exit. Run by
 * `npm run ide:smoke` and by CI on Windows, macOS and Linux, so "it opens a
 * window on all three" is checked rather than claimed.
 */
export const SMOKE_FLAG = '--codexr-smoke';
export const SMOKE_RESULT_PREFIX = 'CODEXR_SMOKE_RESULT ';

export interface SmokeProbe {
    readonly title: string;
    readonly apiType: string;
    readonly apiFrozen: boolean;
    readonly apiKeys: readonly string[];
    readonly requireType: string;
    readonly processType: string;
    readonly evalBlocked: boolean;
    /** When eval was not blocked: the policy the page's own document was served with (#489). */
    readonly cspHeader?: string | null;
    readonly windowOpenBlocked: boolean;
    readonly welcomeRendered: boolean;
    readonly infoName: string | null;
    readonly infoError: string | null;
    /** #14: names in the explorer's first level for the folder opened with --folder=. */
    readonly explorerItems: readonly string[];
    readonly readFileKind: string | null;
    readonly traversalRefused: boolean;
    /** #17: Source Control answered for the smoke folder and refused a path out of it. */
    readonly gitStatusState: string | null;
    readonly gitTraversalRefused: boolean;
    /** AF2: the smoke run may not download anything; reading what an agent install would fetch is refused. */
    readonly agentInstallRefused: boolean;
    /** #177: the folder's trust before and after the smoke run trusted it, and Git while it was not trusted. */
    readonly trust: { readonly before?: string; readonly shieldShown?: boolean; readonly restrictedGit?: string; readonly tasksRefused?: boolean; readonly debugRefused?: boolean; readonly remoteRefused?: boolean; readonly after?: string; readonly error?: string } | null;
    /** #14: package.json opened from the explorer in a Monaco tab, with no CSP violation on the way. */
    readonly editorOpened: boolean;
    /** #138: file icons in the explorer and the tabs, and those that failed to load from the app. */
    readonly fileIconsShown: number;
    readonly fileIconsBroken: readonly string[];
    /** #18: F1 from the editor opened the palette with the commands, ":3" offered line 3, Escape gave the focus back. */
    readonly palette: { readonly opened: boolean; readonly hasSave: boolean; readonly lineOffered: boolean; readonly focusReturned: boolean };
    /** #164: quick open found src/main/boot.ts by a fuzzy name, listed by the main process. */
    readonly quickOpenFound: boolean;
    /** #165: Ctrl/Cmd+Shift+F opened the Search view and "renderWorkbench" found src/renderer/workbench.ts. */
    readonly searchFound: boolean;
    /** #166: the status bar shows the cursor position and the language of the open file. */
    readonly editorStatus: string;
    /** #169: Ctrl/Cmd+K Z toggled zen mode, the side-bar sash resized it from the keyboard and the size was saved, the active activity item hid the side bar. */
    readonly layout: { readonly zen: boolean; readonly resized: boolean; readonly saved: boolean; readonly sideBarToggled: boolean };
    /** #167: a click opened a preview that the next click replaced, a double click kept it, the next-editor key cycled, the session was saved, the tab menu closed all. */
    readonly tabs: { readonly previewReplaced: boolean; readonly kept: boolean; readonly cycled: boolean; readonly sessionSaved: boolean; readonly closedAll: boolean };
    /** #18: the Settings view changed the editor font size (stored by the main process, applied to Monaco), and its reset undid it. */
    readonly settings: { readonly listed: boolean; readonly applied: boolean; readonly reset: boolean };
    readonly theme: { readonly previewed: boolean; readonly reverted: boolean; readonly stored: boolean };
    readonly keybindings: { readonly opened: boolean; readonly recorded: boolean; readonly works: boolean; readonly reset: boolean };
    /** What the page showed when the rebind was not seen (#489): which step stopped. */
    readonly keybindingsDetail?: Readonly<Record<string, unknown>>;
    /** What the theme probe saw at each step, reported when a step failed (#489). */
    readonly themeDetail?: Readonly<Record<string, unknown>>;
    /** #174: Ctrl/Cmd+Shift+U showed the Output view with the IDE's own log lines, the channel picker switched channel, the close button hid the panel. */
    readonly output: { readonly shown: boolean; readonly hasLines: boolean; readonly switched: boolean; readonly closed: boolean };
    /** #173: Ctrl/Cmd+Shift+M showed the Problems view with its filter focused, and the status bar carries the counts. */
    readonly problems: { readonly shown: boolean; readonly statusCounts: boolean };
    readonly cspViolations: readonly string[];
}

/**
 * #137: the terminal panel opened by the View menu's command (Ctrl+`), with the
 * default profile, `echo codexr-smoke` typed into xterm.js, and its output
 * read back from what xterm drew.
 */
export interface TerminalProbe {
    readonly opened: boolean;
    /** The tab's label: the default profile's name. */
    readonly profile: string | null;
    /** A drawn line that is exactly `codexr-smoke`: the command's output, not its echo. */
    readonly echoed: boolean;
    /** The last lines drawn, for the failure message. */
    readonly screen: readonly string[];
    readonly status: string;
    readonly cspViolations: readonly string[];
    /** #286: Ctrl/Cmd+F opened the find widget, it counted `codexr-smoke`, and Escape closed it. */
    readonly find: { readonly opened: boolean; readonly count: string; readonly closed: boolean };
    /**
     * #286: hovering `src/main/boot.ts:3:1` in the output showed the link hint;
     * Ctrl/Cmd+click opened it at line 3; Ctrl/Cmd+F in that editor then opened
     * Monaco's find, not the terminal's.
     */
    readonly link: { readonly hinted: boolean; readonly opened: boolean; readonly editorKept: boolean };
}

export interface SmokeResult {
    readonly ok: boolean;
    readonly failures: readonly string[];
    readonly probe: SmokeProbe | null;
    readonly terminal: TerminalProbe | null;
    readonly navigationBlocked: boolean;
    readonly platform: string;
}

/** A `.monaco-editor` element as the theme probe sees it. */
export interface EditorSnapshot {
    readonly className: string;
    /** Laid out in the page (`offsetParent` is set): a hidden or offscreen fixed editor is not. */
    readonly shown: boolean;
}

/**
 * #972: the colour scheme of the Monaco editor the person sees, or 'none' when no text editor is
 * shown. Monaco takes its view (the `.monaco-editor` element) out of the page while the editor
 * has no model, which is the case whenever a Settings or Keyboard Shortcuts tab (#711, #765) is
 * the active one: "no editor" must not read as "a dark editor". The custom themes (#705) keep
 * the class of their base (`vs` or `vs-dark`), so the class answers for them too.
 * Embedded in the renderer probe by its source: it must use nothing outside itself.
 */
export function shownEditorScheme(editors: readonly EditorSnapshot[]): 'light' | 'dark' | 'none' {
    const editor = editors.find((candidate) => candidate.shown);
    if (!editor) {
        return 'none';
    }
    return /(^|\s)(vs-dark|hc-black)(\s|$)/.test(editor.className) ? 'dark' : 'light';
}

// Runs in the renderer's main world. Plain JS on purpose: it is sent as a string.
const RENDERER_PROBE = `(async () => {
    const until = Date.now() + 10000;
    while (!document.querySelector('[data-testid="welcome"][data-ready="true"]') && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 50));
    }
    // The shell before any file opens (opening one changes the title and replaces the welcome view).
    const title = document.title;
    const welcomeRendered = !!document.querySelector('[data-testid="welcome"][data-ready="true"]');
    let evalBlocked = false;
    // Violation events are queued: wait for the eval check's own report (WebKit can deliver it
    // well after 200 ms on a loaded machine, #489), so from here on any violation is the app's.
    const ownReport = new Promise((r) => {
        const seen = () => { document.removeEventListener('securitypolicyviolation', seen); r(true); };
        document.addEventListener('securitypolicyviolation', seen);
        setTimeout(() => { document.removeEventListener('securitypolicyviolation', seen); r(false); }, 3000);
    });
    // From a task of its own, as the page's code: the first synchronous part of a script the
    // host injects can run with eval allowed (WebView2 evaluates it the way DevTools does, with
    // CSP's eval check off, and so do the microtasks it settles), and nothing above has
    // awaited a timer when the welcome view was ready at once (#489, windows-latest).
    await new Promise((r) => setTimeout(r, 0));
    try { eval('1'); } catch { evalBlocked = true; }
    if (evalBlocked) { await ownReport; }
    let cspHeader;
    if (!evalBlocked) {
        try { cspHeader = (await fetch(location.href, { cache: 'no-store' })).headers.get('content-security-policy'); } catch (e) { cspHeader = 'fetch failed: ' + String(e); }
    }
    await new Promise((r) => setTimeout(r, 200));
    const cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => cspViolations.push(e.violatedDirective + ' ' + (e.blockedURI || 'inline') + ' at ' + (e.sourceFile || '?') + ':' + e.lineNumber));
    let infoName = null, infoError = null;
    try { infoName = (await window.codexr.app.getInfo()).name; } catch (e) { infoError = String(e); }
    const treeUntil = Date.now() + 10000;
    while (!document.querySelector('[data-testid="explorer-tree"] [role="treeitem"]') && Date.now() < treeUntil) {
        await new Promise((r) => setTimeout(r, 50));
    }
    const explorerItems = [...document.querySelectorAll('[data-testid="explorer-tree"] > li > [role="treeitem"]')].map((row) => row.textContent);
    let readFileKind = null;
    try { readFileKind = (await window.codexr.workspace.readFile('package.json')).kind; } catch { readFileKind = null; }
    let traversalRefused = false;
    try { await window.codexr.workspace.readFile('../package.json'); } catch { traversalRefused = true; }
    // #177: a new folder starts untrusted, with Git off and the shield shown; trusting it turns Git on.
    let trust = null;
    try {
        const before = await window.codexr.workspace.trust();
        const shieldShown = Boolean(document.querySelector('[data-testid="trust-status"]:not([hidden])'));
        const restrictedGit = (await window.codexr.git.status()).state;
        // #176: no task runs either; the list says so and a run is refused by the main process.
        let tasksRefused = (await window.codexr.tasks.list()).trusted === false;
        try {
            await window.codexr.tasks.runFile('package.json', 80, 24);
            tasksRefused = false;
        } catch (error) {
            tasksRefused &&= /Restricted Mode/.test(String(error));
        }
        // #180: nor does anything run under the debugger.
        let debugRefused = (await window.codexr.debug.configurations()).trusted === false;
        try {
            await window.codexr.debug.start(null, 'scripts/smoke.mjs');
            debugRefused = false;
        } catch (error) {
            debugRefused &&= /Restricted Mode/.test(String(error));
        }
        // #284: nor a push, pull, fetch, stash or branch deletion.
        let remoteRefused = true;
        for (const attempt of [() => window.codexr.git.remote('fetch'), () => window.codexr.git.stash(false), () => window.codexr.git.deleteBranch('smoke', false)]) {
            try {
                await attempt();
                remoteRefused = false;
            } catch (error) {
                remoteRefused &&= /Restricted Mode/.test(String(error));
            }
        }
        const after = await window.codexr.workspace.setTrust('folder');
        trust = { before: before.state, shieldShown, restrictedGit, tasksRefused, debugRefused, remoteRefused, after: after.state };
    } catch (error) {
        trust = { error: String(error) };
    }
    let gitStatusState = null;
    try { gitStatusState = (await window.codexr.git.status()).state; } catch { gitStatusState = null; }
    let gitTraversalRefused = false;
    try { await window.codexr.git.headContent('../package.json'); } catch { gitTraversalRefused = true; }
    let agentInstallRefused = false;
    try { await window.codexr.agentSessions.describeInstall('claude'); } catch (e) { agentInstallRefused = /not available in this mode/.test(String(e)); }
    document.querySelector('[data-testid="explorer-tree"] [data-path="package.json"]')?.click();
    const editorUntil = Date.now() + 15000;
    const editorReady = () => document.querySelector('.editor-tab[data-path="package.json"][aria-selected="true"]') && document.querySelector('.monaco-editor .view-line');
    while (!editorReady() && Date.now() < editorUntil) {
        await new Promise((r) => setTimeout(r, 50));
    }
    const editorOpened = !!editorReady();
    // Each icon is a CSS background: load every distinct image they resolve to.
    const iconSpans = [...document.querySelectorAll('[data-testid="explorer-tree"] .file-icon, .editor-tab .file-icon')];
    const fileIconsShown = iconSpans.length;
    const fileIconsBroken = [];
    for (const css of new Set(iconSpans.map((span) => getComputedStyle(span).backgroundImage))) {
        const url = css.startsWith('url("') ? css.slice(5, -2) : '';
        const loaded = url && await new Promise((r) => { const img = new Image(); img.onload = () => r(img.naturalWidth > 0); img.onerror = () => r(false); img.src = url; });
        if (!loaded) { fileIconsBroken.push(css); }
    }
    // #165: the Search view, opened by its key (the workbench's handler) and run with Enter.
    let searchFound = false;
    const isMacProbe = navigator.userAgent.includes('Macintosh');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, ctrlKey: !isMacProbe, metaKey: isMacProbe, bubbles: true, cancelable: true }));
    const searchField = document.querySelector('[data-testid="search-query"]');
    if (searchField && !document.querySelector('[data-testid="search-view"]')?.hidden) {
        searchField.value = 'renderWorkbench';
        searchField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        const searchUntil = Date.now() + 15000;
        const hit = () => !!document.querySelector('[data-testid="search-results"] [data-path="src/renderer/workbench.ts"]');
        while (!hit() && Date.now() < searchUntil) {
            await new Promise((r) => setTimeout(r, 50));
        }
        searchFound = hit();
    }
    document.querySelector('[data-testid="explorer-tree"] [data-path="package.json"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    // #166: the active editor's items in the status bar (drawn on the next frame).
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const editorStatus = document.querySelector('[data-testid="editor-status"]')?.hidden === false
        ? [...document.querySelectorAll('[data-testid="editor-status"] .status-item')].map((node) => node.textContent).join(' | ')
        : '';
    // #18: the command palette, opened with F1 from inside Monaco (the workbench's capture-phase key).
    const palette = { opened: false, hasSave: false, lineOffered: false, focusReturned: false };
    let quickOpenFound = false;
    const focusedEditor = document.querySelector('.monaco-editor textarea');
    if (focusedEditor) {
        focusedEditor.focus();
        focusedEditor.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', code: 'F1', bubbles: true, cancelable: true }));
        const layer = document.querySelector('[data-testid="quick-input"]')?.parentElement;
        const field = document.querySelector('[data-testid="quick-input-field"]');
        palette.opened = !!layer && !layer.hidden && document.activeElement === field;
        const labels = () => [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-label')].map((node) => node.textContent);
        palette.hasSave = labels().includes('File: Save');
        if (field) {
            field.value = ':3';
            field.dispatchEvent(new Event('input'));
            palette.lineOffered = labels().includes('Go to line 3');
            field.value = 'mainboot';
            field.dispatchEvent(new Event('input'));
            const quickOpenUntil = Date.now() + 10000;
            const found = () => [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')]
                .some((row) => row.getAttribute('data-id') === 'src/main/boot.ts');
            while (!found() && Date.now() < quickOpenUntil) {
                await new Promise((r) => setTimeout(r, 50));
            }
            quickOpenFound = found();
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        }
        palette.focusReturned = !!layer && layer.hidden && !!document.activeElement?.closest('.monaco-editor');
    }
    // #169: the layout. Zen mode by its chord (the first stroke goes on to Monaco, which keeps its own chords).
    const layout = { zen: false, resized: false, saved: false, sideBarToggled: false };
    const shell = document.querySelector('.workbench');
    const chordKey = (key, code, mod) => window.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: mod && !isMacProbe, metaKey: mod && isMacProbe, bubbles: true, cancelable: true }));
    chordKey('k', 'KeyK', true);
    chordKey('z', 'KeyZ', false);
    const zenOn = !!shell?.classList.contains('zen');
    chordKey('k', 'KeyK', true);
    chordKey('z', 'KeyZ', false);
    layout.zen = zenOn && !shell?.classList.contains('zen');
    const sideBar = document.querySelector('[data-testid="side-bar"]');
    const sash = document.querySelector('[data-testid="sash-side"]');
    if (sideBar && sash) {
        const before = sideBar.getBoundingClientRect().width;
        sash.focus();
        sash.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        const after = sideBar.getBoundingClientRect().width;
        layout.resized = after > before;
        try {
            layout.saved = JSON.parse(localStorage.getItem('codexr.layout') ?? '{}').sideBarWidth === Math.round(after);
        } catch { layout.saved = false; }
        sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const active = document.querySelector('.activity-item.is-active');
        active?.click();
        const hidden = sideBar.getBoundingClientRect().width === 0;
        active?.click();
        layout.sideBarToggled = hidden && sideBar.getBoundingClientRect().width > 0;
    }
    // #167: preview tabs, cycling, the saved session and the tab menu.
    const tabsProbe = { previewReplaced: false, kept: false, cycled: false, sessionSaved: false, closedAll: false };
    const tabPaths = () => [...document.querySelectorAll('[data-testid="editor-tabs"] .editor-tab')].map((tab) => tab.getAttribute('data-path'));
    const waitFor = async (check, ms = 5000) => {
        const until = Date.now() + ms;
        while (!check() && Date.now() < until) { await new Promise((r) => setTimeout(r, 50)); }
        return check();
    };
    const explorerRow = (path) => document.querySelector('[data-testid="explorer-tree"] [data-path="' + path + '"]');
    const tabOf = (path) => document.querySelector('[data-testid="editor-tabs"] .editor-tab[data-path="' + path + '"]');
    if (explorerRow('README.md') && explorerRow('tsconfig.json')) {
        const keptBefore = tabPaths().filter((path) => !tabOf(path)?.classList.contains('is-preview'));
        explorerRow('README.md').click();
        await waitFor(() => tabOf('README.md'));
        explorerRow('tsconfig.json').click();
        await waitFor(() => tabOf('tsconfig.json'));
        tabsProbe.previewReplaced = !tabOf('README.md') && !!tabOf('tsconfig.json')?.classList.contains('is-preview')
            && keptBefore.every((path) => tabOf(path));
        tabOf('tsconfig.json')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        tabsProbe.kept = !tabOf('tsconfig.json')?.classList.contains('is-preview');
        explorerRow('README.md').click();
        await waitFor(() => tabOf('README.md')?.getAttribute('aria-selected') === 'true');
        const order = tabPaths();
        // Next editor: Ctrl+PageDown, or Cmd+Alt+Right on macOS (VS Code's keys per OS, CI14).
        const nextEditorKey = isMacProbe
            ? { key: 'ArrowRight', code: 'ArrowRight', metaKey: true, altKey: true }
            : { key: 'PageDown', code: 'PageDown', ctrlKey: true };
        window.dispatchEvent(new KeyboardEvent('keydown', { ...nextEditorKey, bubbles: true, cancelable: true }));
        const activeAfter = document.querySelector('[data-testid="editor-tabs"] .editor-tab[aria-selected="true"]')?.getAttribute('data-path');
        tabsProbe.cycled = activeAfter === order[(order.indexOf('README.md') + 1) % order.length];
        await new Promise((r) => setTimeout(r, 450));
        // The smoke's user-data folder can hold other folders' sessions (another checkout ran it): any entry may be this one.
        tabsProbe.sessionSaved = Object.keys(localStorage).filter((key) => key.startsWith('codexr.tabs:')).some((key) => {
            try {
                const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
                return Array.isArray(saved.tabs) && saved.tabs.some((tab) => tab.path === 'tsconfig.json') && saved.preview === 'README.md';
            } catch { return false; }
        });
        const confirmBefore = window.confirm;
        window.confirm = () => true;
        tabOf('README.md')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 40 }));
        document.querySelector('[data-testid="tab-menu-close-all"]')?.click();
        window.confirm = confirmBefore;
        tabsProbe.closedAll = tabPaths().length === 0 && !document.querySelector('[data-testid="context-menu"]');
    }
    // #18, #711: the Settings editor tab, opened by the gear. The smoke run keeps the user's settings in memory.
    const settingsProbe = { listed: false, applied: false, reset: false };
    document.querySelector('.activity-item[data-view="settings"]')?.click();
    // The tab's element stays the same while other tabs cover it, and it redraws from every report.
    const settingsEditor = await waitFor(() => document.querySelector('[data-testid="settings-editor"]'));
    const fontInput = settingsEditor?.querySelector('input[data-key="editor.fontSize"]') ?? null;
    settingsProbe.listed = !!fontInput && settingsEditor.querySelectorAll('[data-testid="settings-row"]').length > 5;
    explorerRow('package.json')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitFor(() => tabOf('package.json'));
    const editorFont = () => parseFloat(getComputedStyle(document.querySelector('.monaco-editor .view-lines') ?? document.body).fontSize);
    if (fontInput) {
        fontInput.value = '21';
        fontInput.dispatchEvent(new Event('change', { bubbles: true }));
        settingsProbe.applied = await waitFor(() => editorFont() === 21);
        const reset = settingsEditor.querySelector('[data-testid="settings-row"][data-key="editor.fontSize"] .settings-reset');
        reset?.click();
        settingsProbe.reset = await waitFor(() => editorFont() === 13);
    }
    // #18, part 3, #765: the Keyboard Shortcuts tab. Opened by its chord (Ctrl/Cmd+K Ctrl/Cmd+S, CI14), Zen Mode gets F9, F9 runs it, reset restores the chord.
    const keybindingsProbe = { opened: false, recorded: false, works: false, reset: false };
    const isMac = navigator.userAgent.includes('Macintosh');
    const press = (target, code, keyName, mods) => target.dispatchEvent(new KeyboardEvent('keydown', { code, key: keyName, bubbles: true, cancelable: true, ...(mods || {}) }));
    press(document.body, 'KeyK', 'k', isMac ? { metaKey: true } : { ctrlKey: true });
    press(document.body, 'KeyS', 's', isMac ? { metaKey: true } : { ctrlKey: true });
    keybindingsProbe.opened = await waitFor(() => {
        const view = document.querySelector('[data-testid="keybindings-editor"]');
        return view && view.offsetParent !== null && view.querySelectorAll('[data-testid="keybinding-row"]').length > 20;
    });
    const zenRow = () => document.querySelector('[data-testid="keybindings-editor"] [data-testid="keybinding-row"][data-command="view.toggleZenMode"]');
    // The keys are drawn as key caps: their names are on each key's caps.
    const zenKeys = () => [...(zenRow()?.querySelectorAll('[data-testid="keybinding-key"] .kb-caps') ?? [])].map((node) => node.getAttribute('aria-label')).join(' / ');
    zenRow()?.querySelector('[data-testid="keybinding-change"]')?.click();
    const recorder = await waitFor(() => document.querySelector('[data-testid="keybinding-recorder"]'));
    let keybindingsDetail;
    if (recorder) {
        const focusedFirst = document.activeElement === recorder;
        press(recorder, 'F9', 'F9');
        const typed = recorder.value;
        press(recorder, 'Enter', 'Enter');
        const enteredAt = Date.now();
        keybindingsProbe.recorded = await waitFor(() => zenKeys() === 'F9' && zenRow()?.classList.contains('is-modified'));
        if (!keybindingsProbe.recorded) {
            let saved;
            try { saved = (await window.codexr.keybindings.get()).entries.filter((entry) => String(entry.command).includes('toggleZenMode')); } catch (e) { saved = 'get failed: ' + String(e); }
            keybindingsDetail = {
                focusedFirst, typed, recorderConnected: recorder.isConnected, stillRecording: !!document.querySelector('[data-testid="keybinding-recorder"]'),
                keys: zenKeys(), modified: !!zenRow()?.classList.contains('is-modified'),
                saved, waitedMs: Date.now() - enteredAt, notifications: [...document.querySelectorAll('[data-testid="notification"]')].map((node) => node.textContent),
            };
        }
        const isZen = () => !!document.querySelector('.workbench.zen');
        const before = isZen();
        press(document.body, 'F9', 'F9');
        const toggled = await waitFor(() => isZen() !== before);
        press(document.body, 'F9', 'F9');
        keybindingsProbe.works = toggled && await waitFor(() => isZen() === before);
        zenRow()?.querySelector('[data-testid="keybinding-reset"]')?.click();
        keybindingsProbe.reset = await waitFor(() => !zenRow()?.classList.contains('is-modified') && zenKeys().includes('K Z'));
    }
    // #171: the theme picker previews Dark then Light, Escape reverts, Enter on Light stores it and Monaco follows.
    const themeProbe = { previewed: false, reverted: false, stored: false };
    const isLight = () => window.matchMedia('(prefers-color-scheme: light)').matches;
    const systemLight = isLight();
    const field = () => document.querySelector('[data-testid="quick-input-field"]');
    const openThemes = async () => {
        press(document.body, 'KeyK', 'k', isMac ? { metaKey: true } : { ctrlKey: true });
        press(document.body, 'KeyT', 't', isMac ? { metaKey: true } : { ctrlKey: true });
        return waitFor(() => document.querySelector('[data-testid="quick-input-list"] [data-id="light"]'));
    };
    const themeDetail = { systemLight };
    if (await openThemes()) {
        themeDetail.activeFirst = document.querySelector('[data-testid="quick-input-list"] [aria-selected="true"]')?.getAttribute('data-id') ?? null;
        press(field(), 'ArrowDown', 'ArrowDown');
        const darkShown = await waitFor(() => !isLight());
        press(field(), 'ArrowDown', 'ArrowDown');
        themeDetail.darkShown = darkShown;
        themeProbe.previewed = darkShown && await waitFor(() => isLight());
        themeDetail.lightShown = isLight();
        press(field(), 'Escape', 'Escape');
        themeProbe.reverted = await waitFor(() => isLight() === systemLight);
    }
    // #972: the Keyboard Shortcuts tab above is the active one, and Monaco takes its view out of the
    // page while a custom tab is shown: bring package.json (opened by the Settings step) forward so
    // there is an editor whose theme can be read.
    const shownEditorScheme = (${shownEditorScheme.toString()});
    const editorScheme = () => shownEditorScheme([...document.querySelectorAll('.monaco-editor')].map((node) => ({ className: node.className, shown: node.offsetParent !== null })));
    tabOf('package.json')?.click();
    themeDetail.editorShown = !!(await waitFor(() => editorScheme() !== 'none'));
    if (await openThemes()) {
        press(field(), 'ArrowDown', 'ArrowDown');
        press(field(), 'ArrowDown', 'ArrowDown');
        press(field(), 'Enter', 'Enter');
        const monacoLight = () => editorScheme() === 'light';
        // The picker writes the setting over IPC, and the setting is read back over IPC too: the read can
        // be answered before the picker's write lands (#489), so wait for the stored value as for the theme.
        const storedTheme = async () => { try { return (await window.codexr.settings.get()).user['workbench.colorTheme']; } catch (e) { return 'get failed: ' + String(e); } };
        const storedUntil = Date.now() + 5000;
        let saved = await storedTheme();
        while (!(saved === 'light' && isLight() && monacoLight()) && Date.now() < storedUntil) {
            await new Promise((r) => setTimeout(r, 100));
            saved = await storedTheme();
        }
        themeProbe.stored = saved === 'light' && isLight() && monacoLight();
        Object.assign(themeDetail, { saved: saved ?? null, lightAfterEnter: isLight(), monaco: editorScheme() });
        await window.codexr.settings.update('user', 'workbench.colorTheme', null);
        await waitFor(() => isLight() === systemLight);
    }
    // #174: the Output view shows what the main process logged, per channel.
    const outputProbe = { shown: false, hasLines: false, switched: false, closed: false };
    press(document.body, 'KeyU', 'U', isMac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true });
    const outputLines = () => document.querySelector('[data-testid="output-lines"]');
    outputProbe.shown = !!(await waitFor(() => !document.querySelector('[data-testid="terminal-panel"]').hidden && !document.querySelector('[data-testid="output-body"]').hidden));
    outputProbe.hasLines = !!(await waitFor(() => (outputLines()?.childElementCount ?? 0) > 0 && /\\[INFO\\]/.test(outputLines()?.textContent ?? '')));
    const channelPicker = document.querySelector('[data-testid="output-channel"]');
    if (channelPicker) {
        channelPicker.value = 'servers';
        channelPicker.dispatchEvent(new Event('change'));
        const serverLines = await window.codexr.output.lines('servers');
        outputProbe.switched = await waitFor(() => (outputLines()?.childElementCount ?? 0) === serverLines.length);
        channelPicker.value = 'ide';
        channelPicker.dispatchEvent(new Event('change'));
    }
    // #173: the Problems view, opened by its key; nothing is measured in the smoke run (no analysis).
    const problemsProbe = { shown: false, statusCounts: false };
    press(document.body, 'KeyM', 'M', isMac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true });
    problemsProbe.shown = !!(await waitFor(() => !document.querySelector('[data-testid="problems-body"]').hidden
        && document.activeElement === document.querySelector('[data-testid="problems-filter"]')
        && (document.querySelector('[data-testid="problems-message"]')?.textContent ?? '').length > 0));
    problemsProbe.statusCounts = /^[0-9]+[0-9]+$/.test((document.querySelector('[data-testid="problems-status"]')?.textContent ?? '').trim());
    document.querySelector('[data-testid="terminal-close-panel"]')?.click();
    outputProbe.closed = await waitFor(() => document.querySelector('[data-testid="terminal-panel"]').hidden);
    document.querySelector('.activity-item[data-view="explorer"]')?.click();
    await new Promise((r) => setTimeout(r, 500));
    return {
        title,
        apiType: typeof window.codexr,
        apiFrozen: Object.isFrozen(window.codexr) && Object.isFrozen(window.codexr.app) && Object.isFrozen(window.codexr.workspace) && Object.isFrozen(window.codexr.commands) && Object.isFrozen(window.codexr.terminal) && Object.isFrozen(window.codexr.agents) && Object.isFrozen(window.codexr.git),
        apiKeys: Object.keys(window.codexr || {}),
        requireType: typeof window.require,
        processType: typeof window.process,
        evalBlocked,
        ...(cspHeader === undefined ? {} : { cspHeader }),
        windowOpenBlocked: window.open('https://example.com/') === null,
        welcomeRendered,
        infoName,
        infoError,
        explorerItems,
        readFileKind,
        traversalRefused,
        gitStatusState,
        trust,
        gitTraversalRefused,
        agentInstallRefused,
        editorOpened,
        fileIconsShown,
        fileIconsBroken,
        palette,
        quickOpenFound,
        searchFound,
        editorStatus,
        layout,
        tabs: tabsProbe,
        settings: settingsProbe,
        keybindings: keybindingsProbe,
        ...(keybindingsDetail ? { keybindingsDetail } : {}),
        theme: themeProbe,
        ...(Object.values(themeProbe).every((ok) => ok) ? {} : { themeDetail }),
        output: outputProbe,
        problems: problemsProbe,
        cspViolations,
    };
})()`;

// #535 (O32): what the default workbench shows a screen reader, once start-up is over. Plain data
// only (shared/a11yAudit.ts judges it, unit-tested). Monaco's and xterm.js's own DOM is left out:
// the IDE does not draw it. Only rendered elements count (display:none, hidden and aria-hidden
// subtrees are out of the accessibility tree); ids count wherever they are.
export const A11Y_PROBE = `(async () => {
    const wait = async (test, ms) => {
        const until = Date.now() + ms;
        while (!test() && Date.now() < until) { await new Promise((r) => setTimeout(r, 50)); }
    };
    await wait(() => document.querySelector('[data-testid="welcome"][data-ready="true"]'), 10000);
    await wait(() => document.querySelector('[data-testid="explorer-tree"] [role="treeitem"]'), 10000);
    // Let the idle work of the start (views drawn late, the status bar) settle.
    await new Promise((r) => setTimeout(r, 1000));
    const THIRD_PARTY = '.monaco-editor, .monaco-diff-editor, .monaco-aria-container, .xterm, [class^="monaco-"], [class*=" monaco-"]';
    const foreign = (node) => !!node.closest(THIRD_PARTY);
    const rendered = (node) => node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]') && getComputedStyle(node).visibility !== 'hidden';
    const text = (node) => {
        const alts = [...node.querySelectorAll('img[alt]')].map((img) => img.getAttribute('alt')).join(' ');
        return ((node.textContent || '') + ' ' + alts).trim().slice(0, 80);
    };
    const where = (node) => node.getAttribute('data-testid') || (node.id ? '#' + node.id : '') || (typeof node.className === 'string' ? node.className.trim().split(/\\s+/).slice(0, 2).map((name) => '.' + name).join('') : '') || '';
    const elements = [...document.querySelectorAll(${JSON.stringify(INTERACTIVE_SELECTOR)})]
        .filter((node) => !foreign(node) && rendered(node))
        .map((node) => ({
            tag: node.tagName.toLowerCase(),
            role: node.getAttribute('role'),
            type: node.tagName === 'INPUT' ? (node.getAttribute('type') || 'text').toLowerCase() : null,
            ariaLabel: node.getAttribute('aria-label'),
            labelledByText: (node.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim(),
            text: text(node),
            title: node.getAttribute('title'),
            labelText: node.labels ? [...node.labels].map((label) => label.textContent || '').join(' ').trim() : '',
            value: node.tagName === 'INPUT' ? node.value : null,
            where: where(node),
        }));
    const ids = [...document.querySelectorAll('[id]')].filter((node) => !foreign(node)).map((node) => node.id);
    const groups = [...document.querySelectorAll('[role="tablist"], [role="tree"]')]
        .filter((node) => !foreign(node) && rendered(node))
        .map((node) => {
            const role = node.getAttribute('role');
            const items = [...node.querySelectorAll(role === 'tablist' ? '[role="tab"]' : '[role="treeitem"]')]
                .filter((item) => rendered(item) && !item.disabled && item.getAttribute('aria-disabled') !== 'true');
            return { role, where: node.getAttribute('aria-label') || where(node), itemTabIndexes: items.map((item) => item.tabIndex) };
        });
    return { elements, ids, groups };
})()`;

// Runs after the main process sent the `terminal.toggle` command. Typing goes
// through xterm's own input handler (an 'input' event on its textarea, as an
// IME or a paste would), so the bytes take the real path: xterm -> bridge ->
// IPC -> pty -> shell -> IPC -> xterm.
const TERMINAL_PROBE = `(async () => {
    const cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => cspViolations.push(e.violatedDirective + ' ' + (e.blockedURI || 'inline') + ' at ' + (e.sourceFile || '?') + ':' + e.lineNumber));
    const wait = async (test, ms) => {
        const until = Date.now() + ms;
        while (!test() && Date.now() < until) { await new Promise((r) => setTimeout(r, 50)); }
        return test();
    };
    const lines = () => [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')].map((row) => row.textContent.replace(/\\u00a0/g, ' ').trimEnd());
    const textarea = () => document.querySelector('.terminal-host:not([hidden]) .xterm-helper-textarea');
    const opened = !!(await wait(() => textarea() && document.querySelector('.terminal-tab[aria-selected="true"]'), 20000));
    const profile = document.querySelector('.terminal-tab[aria-selected="true"] .tab-label')?.textContent ?? null;
    let echoed = false;
    if (opened) {
        // Let the shell draw its prompt first (it may take a while on a cold Windows runner).
        await wait(() => lines().some((line) => line.trim() !== ''), 15000);
        const type = (data) => textarea().dispatchEvent(new InputEvent('input', { data, inputType: 'insertText', bubbles: true }));
        textarea().focus();
        // One input per key, as typing sends them: keystrokes that overtook each other on the way to the
        // pty (#489: an Enter before its line on macOS, \`echoc odexr-smoke\` on Linux) fail here.
        for (const key of 'echo codexr-smoke') { type(key); }
        type('\\r');
        echoed = await wait(() => lines().some((line) => line.trim() === 'codexr-smoke'), 20000);
    }
    // #286: find in the scrollback, through the workbench's key handler (the terminal has focus).
    const isMac = navigator.userAgent.includes('Macintosh');
    const find = { opened: false, count: '', closed: false };
    if (echoed) {
        textarea().focus();
        textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: !isMac, metaKey: isMac, bubbles: true, cancelable: true }));
        const widget = document.querySelector('[data-testid="terminal-find"]');
        const input = document.querySelector('[data-testid="terminal-find-input"]');
        find.opened = !!widget && !widget.hidden && document.activeElement === input;
        if (find.opened) {
            input.value = 'codexr-smoke';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(() => / of /.test(document.querySelector('[data-testid="terminal-find-count"]')?.textContent ?? ''), 5000);
            find.count = document.querySelector('[data-testid="terminal-find-count"]')?.textContent ?? '';
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
            find.closed = widget.hidden && document.activeElement === textarea();
        }
    }
    // #286: a file link in the output, hovered then Ctrl/Cmd+clicked where xterm drew it.
    const link = { hinted: false, opened: false, editorKept: false };
    if (echoed) {
        const target = 'src/main/boot.ts:3:1';
        const type = (data) => textarea().dispatchEvent(new InputEvent('input', { data, inputType: 'insertText', bubbles: true }));
        textarea().focus();
        type('echo ' + target);
        type('\\r');
        await wait(() => lines().some((line) => line.trim() === target), 20000);
        const rows = [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')];
        const row = rows.find((element) => element.textContent.replace(/\\u00a0/g, ' ').trim() === target);
        const screen = document.querySelector('.terminal-host:not([hidden]) .xterm-screen');
        if (row && screen) {
            const rowBox = row.getBoundingClientRect();
            const screenBox = screen.getBoundingClientRect();
            const point = { clientX: screenBox.left + 3, clientY: rowBox.top + rowBox.height / 2, bubbles: true, cancelable: true };
            const host = screen.closest('.terminal-host');
            screen.dispatchEvent(new MouseEvent('mousemove', point));
            link.hinted = await wait(() => (host.getAttribute('title') ?? '').startsWith('Follow link'), 5000);
            const modifier = { ctrlKey: !isMac, metaKey: isMac };
            screen.dispatchEvent(new MouseEvent('mousedown', { ...point, ...modifier, button: 0 }));
            screen.dispatchEvent(new MouseEvent('mouseup', { ...point, ...modifier, button: 0 }));
            link.opened = await wait(() => {
                const tab = document.querySelector('[data-testid="editor-tabs"] .editor-tab[aria-selected="true"]');
                return tab?.getAttribute('data-path') === 'src/main/boot.ts' && /^Ln 3,/.test(document.querySelector('[data-testid="editor-status"] .status-item')?.textContent ?? '');
            }, 15000);
        }
        // Ctrl/Cmd+F is the terminal's only while it has focus: in the editor it is Monaco's find.
        if (link.opened) {
            const editorInput = document.activeElement;
            editorInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', keyCode: 70, ctrlKey: !isMac, metaKey: isMac, bubbles: true, cancelable: true }));
            link.editorKept = await wait(() => !!document.querySelector('.monaco-editor .find-widget.visible'), 5000)
                && document.querySelector('[data-testid="terminal-find"]').hidden;
        }
    }
    const status = document.querySelector('.status-bar .status-message')?.textContent ?? '';
    return { opened, profile, echoed, screen: lines().filter((line) => line.trim() !== '').slice(-8), status, cspViolations, find, link };
})()`;

/** Pure: turns what was observed into a verdict. */
/**
 * `a11y`: what the accessibility audit (#535) found on the default workbench,
 * one message per problem; null when its probe did not run.
 */
export function evaluateSmoke(probe: SmokeProbe | null, navigationBlocked: boolean, platform: string, terminal: TerminalProbe | null = null, a11y: readonly string[] | null = []): SmokeResult {
    const failures: string[] = [];
    if (a11y === null) {
        failures.push('accessibility probe did not run');
    } else {
        failures.push(...a11y.map((problem) => `accessibility: ${problem}`));
    }
    if (!probe) {
        failures.push('renderer probe did not run');
    } else {
        if (probe.title !== 'Code-XR') { failures.push(`unexpected title "${probe.title}"`); }
        if (probe.apiType !== 'object') { failures.push('window.codexr is missing'); }
        if (!probe.apiFrozen) { failures.push('window.codexr is not frozen'); }
        if (probe.requireType !== 'undefined') { failures.push('require is reachable from the renderer'); }
        if (probe.processType !== 'undefined') { failures.push('process is reachable from the renderer'); }
        if (!probe.evalBlocked) { failures.push(`eval is not blocked by the CSP (the page was served with ${JSON.stringify(probe.cspHeader ?? null)})`); }
        if (!probe.windowOpenBlocked) { failures.push('window.open is not blocked'); }
        if (!probe.welcomeRendered) { failures.push('the welcome view did not render'); }
        if (probe.infoName !== 'Code-XR IDE') { failures.push(`IPC app.getInfo failed: ${probe.infoError ?? probe.infoName}`); }
        if (!probe.explorerItems.includes('src') || !probe.explorerItems.includes('package.json')) {
            failures.push(`the explorer did not list the smoke folder (got ${JSON.stringify(probe.explorerItems)})`);
        }
        if (probe.readFileKind !== 'text') { failures.push(`workspace.readFile failed (got ${String(probe.readFileKind)})`); }
        if (!probe.traversalRefused) { failures.push('workspace.readFile followed a path out of the folder'); }
        if (probe.gitStatusState === null) { failures.push('git.status did not answer'); }
        if (probe.trust?.before !== 'unknown' || probe.trust.restrictedGit !== 'restricted' || !probe.trust.tasksRefused || !probe.trust.debugRefused || !probe.trust.remoteRefused || probe.trust.after !== 'trusted' || !probe.trust.shieldShown) {
            failures.push(`workspace trust did not gate Git, tasks or debugging, or did not take the answer (got ${JSON.stringify(probe.trust)})`);
        }
        if (!probe.gitTraversalRefused) { failures.push('git.headContent followed a path out of the folder'); }
        if (!probe.agentInstallRefused) { failures.push('the smoke run could reach the npm registry to install an agent'); }
        if (!probe.editorOpened) { failures.push('package.json did not open in a Monaco editor tab'); }
        if (probe.fileIconsShown === 0) { failures.push('the explorer and the tabs showed no file icon'); }
        if (probe.fileIconsBroken.length > 0) { failures.push(`file icons did not load: ${probe.fileIconsBroken.join(', ')}`); }
        if (!probe.palette.opened || !probe.palette.hasSave) { failures.push(`F1 did not open the command palette with the commands (${JSON.stringify(probe.palette)})`); }
        if (!probe.palette.lineOffered || !probe.palette.focusReturned) { failures.push(`go to line or closing the palette failed (${JSON.stringify(probe.palette)})`); }
        if (!probe.searchFound) { failures.push('the Search view did not find renderWorkbench in src/renderer/workbench.ts'); }
        if (!probe.quickOpenFound) { failures.push('quick open did not find src/main/boot.ts'); }
        if (!/^Ln \d+, Col \d+ \| .+ \| UTF-8 \| (LF|CRLF) \| JSON$/.test(probe.editorStatus)) { failures.push(`the status bar did not show the editor's position and language (got "${probe.editorStatus}")`); }
        if (!probe.layout.zen || !probe.layout.resized || !probe.layout.saved || !probe.layout.sideBarToggled) { failures.push(`the layout did not respond (${JSON.stringify(probe.layout)})`); }
        if (Object.values(probe.settings).some((ok) => !ok)) { failures.push(`the Settings view did not change the editor (${JSON.stringify(probe.settings)})`); }
        if (Object.values(probe.theme).some((ok) => !ok)) { failures.push(`the theme picker did not switch the theme (${JSON.stringify(probe.theme)}, saw ${JSON.stringify(probe.themeDetail ?? {})})`); }
        if (Object.values(probe.keybindings).some((ok) => !ok)) { failures.push(`Keyboard Shortcuts did not rebind Zen Mode (${JSON.stringify(probe.keybindings)}, saw ${JSON.stringify(probe.keybindingsDetail ?? {})})`); }
        if (Object.values(probe.problems).some((ok) => !ok)) { failures.push(`the Problems panel did not open (${JSON.stringify(probe.problems)})`); }
        if (Object.values(probe.output).some((ok) => !ok)) { failures.push(`the Output panel did not show the logs (${JSON.stringify(probe.output)})`); }
        if (Object.values(probe.tabs).some((ok) => !ok)) { failures.push(`the editor tabs did not behave (${JSON.stringify(probe.tabs)})`); }
        if (probe.cspViolations.length > 0) { failures.push(`CSP violations: ${probe.cspViolations.join(', ')}`); }
    }
    if (!terminal) {
        failures.push('terminal probe did not run');
    } else {
        if (!terminal.opened) {
            failures.push(`the terminal panel did not open a terminal (status: "${terminal.status}")`);
        } else if (!terminal.echoed) {
            failures.push(`the terminal (${terminal.profile ?? '?'}) did not print the output of echo: ${JSON.stringify(terminal.screen)}`);
        }
        if (terminal.cspViolations.length > 0) { failures.push(`CSP violations in the terminal: ${terminal.cspViolations.join(', ')}`); }
        if (terminal.echoed && (!terminal.find.opened || !/^\d+ of \d+/.test(terminal.find.count) || !terminal.find.closed)) {
            failures.push(`Ctrl/Cmd+F did not find in the terminal (${JSON.stringify(terminal.find)})`);
        }
        if (terminal.echoed && (!terminal.link.hinted || !terminal.link.opened)) {
            failures.push(`a file link in the terminal did not open at its line (${JSON.stringify(terminal.link)})`);
        } else if (terminal.echoed && !terminal.link.editorKept) {
            failures.push(`Ctrl/Cmd+F in the editor did not open the editor's find (${JSON.stringify(terminal.link)})`);
        }
    }
    if (!navigationBlocked) { failures.push('navigation to an external URL was not blocked'); }
    return { ok: failures.length === 0, failures, probe, terminal, navigationBlocked, platform };
}

export async function runSmoke(win: BrowserWindow, expectedOrigins: ReadonlySet<string>): Promise<SmokeResult> {
    const contents = win.webContents;
    // #535 (O32): the accessibility audit first, on the workbench as start-up left it.
    let a11y: string[] | null = null;
    try {
        a11y = auditA11y((await contents.executeJavaScript(A11Y_PROBE)) as A11ySnapshot);
    } catch (error) {
        process.stderr.write(`[smoke] accessibility probe threw: ${String(error)}\n`);
        a11y = null;
    }
    let probe: SmokeProbe | null = null;
    try {
        probe = (await contents.executeJavaScript(RENDERER_PROBE)) as SmokeProbe;
    } catch {
        probe = null;
    }

    // #137: open the terminal the way View > Terminal (Ctrl+`) does.
    let terminal: TerminalProbe | null = null;
    try {
        contents.send(IPC_EVENTS.command, 'terminal.toggle');
        terminal = (await contents.executeJavaScript(TERMINAL_PROBE)) as TerminalProbe;
    } catch (error) {
        process.stderr.write(`[smoke] terminal probe threw: ${String(error)}\n`);
        terminal = null;
    }

    // Try to leave the app from inside the page, then check where it is.
    // One expression, not statements: on Tauri the script is wrapped as an expression (shared/webviewEval.ts).
    await contents.executeJavaScript(`(location.href = 'https://example.com/', true)`).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const origin = originOf(contents.getURL());
    const navigationBlocked = origin !== null && (expectedOrigins.has(origin) || origin === APP_ORIGIN);

    return evaluateSmoke(probe, navigationBlocked, process.platform, terminal, a11y);
}
