import type { TourStepId } from './tourModel.ts';

/**
 * Every word the welcome card and the guided tour (CI12, #404) show, in one
 * object, so the whole tour moves into the message catalogue in one go.
 * `{keys}` in the palette step is replaced by the platform's shortcut.
 */
export const TOUR_STRINGS = {
    welcome: {
        title: 'Welcome to Code-XR IDE',
        lead: 'An AI-first IDE: your coding agents work on the left, and your project\'s live XR analysis follows every change on the right.',
        body: 'Take a one-minute tour of where things are. You can start it again any time with Help: Start the Guided Tour.',
        start: 'Take the tour',
        skip: 'Skip',
        skipTitle: 'Close; reopen the tour with Help: Start the Guided Tour',
    },
    back: 'Back',
    next: 'Next',
    done: 'Done',
    skip: 'Skip tour',
    /** "Step 2 of 8". */
    counter: 'Step {current} of {total}',
    steps: {
        'activity-bar': {
            title: 'The activity bar',
            text: 'Every view of the IDE is one click away here: Chats, Explorer, Search, Source Control, Run and Debug, Code-XR, Extensions and Settings. Click the active one again to hide the side bar.',
        },
        chats: {
            title: 'Chats with your agents',
            text: 'Start a chat with a coding agent and find your past ones here. The Agent / Classic switch at the top changes the layout: Agent keeps the chats and the live analysis in view, Classic is the familiar VS Code-like workbench.',
        },
        explorer: {
            title: 'Explorer',
            text: 'Your project\'s files. Right-click a file or folder and pick Code-XR: Analysis to see its metrics as an XR scene, a LivePanel or a dependency graph.',
        },
        codexr: {
            title: 'The Code-XR view',
            text: 'Analyse the project, control the open scene, see the servers that serve it and who is connected, and tune the analysis settings and the Python environment.',
        },
        editor: {
            title: 'The editor',
            text: 'Files, diffs and chats open here as tabs. On a first run the Get started guide waits here too: it takes you from an empty window to your first chat.',
        },
        live: {
            title: 'Live analysis',
            text: 'Your project\'s XR scene lives in this column and updates as files change, whether you or an agent edits them. Open it in a browser or a headset from its header.',
        },
        'status-bar': {
            title: 'The status bar',
            text: 'Auto Save, the Python environment of the analyses, problems and the editor\'s position. Click an item to act on it.',
        },
        palette: {
            title: 'The command palette',
            text: 'Press {keys} to find and run any command by name, including Help: Start the Guided Tour to see this tour again.',
        },
    } satisfies Record<TourStepId, { readonly title: string; readonly text: string }>,
} as const;

/** The command palette's keys as the platform writes them. */
export function paletteKeys(platform: string): string {
    return platform === 'darwin' ? 'F1 or Cmd+Shift+P' : 'F1 or Ctrl+Shift+P';
}

/** Fills `{name}` placeholders. */
export function fillTourString(template: string, values: Readonly<Record<string, string | number>>): string {
    return template.replace(/\{(\w+)\}/g, (match, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : match));
}
