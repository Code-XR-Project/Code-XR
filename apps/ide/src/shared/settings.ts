/**
 * The IDE's settings (#18, part 2): one schema, shared by the main process
 * (which validates and stores them) and the renderer (which shows and applies
 * them). Values live in two flat JSON files of dotted keys, as VS Code's do:
 * the user's (`settings.json` in the IDE's user-data folder) and the open
 * folder's (`.codexr/settings.json`, committed with the project if the team
 * wants). A folder value wins over a user value, which wins over the default.
 * Anything not in the schema, or of the wrong shape, is ignored, never
 * applied. Pure, unit-tested in Node.
 */

import { LOCALE_SETTING, LOCALE_SETTING_VALUES } from './i18n/i18n.ts';
import { SCENE_PREFERENCES, type ScenePreferenceDefinition } from '@codexr/user-preferences/scenePreferences.js';
import {
    ACCENT_COLOR_SETTING, ACCENT_COLORS, AGENT_SOUND_SETTING, CHAT_FONT_SIZE_DEFAULT, CHAT_FONT_SIZE_MAX, CHAT_FONT_SIZE_MIN, CHAT_FONT_SIZE_SETTING,
    CHAT_SEND_KEY_SETTING, CHAT_SEND_KEYS, CHAT_TOOL_CALLS, CHAT_TOOL_CALLS_SETTING, CHAT_COLLAPSE_TURNS_SETTING, DEFAULT_AGENT_SETTING, DENSITIES, DENSITY_SETTING,
    INTERFACE_FONT_SETTING, INTERFACE_SIZE_SETTING, INTERFACE_SIZES, REDUCE_MOTION_SETTING, REDUCE_MOTION_VALUES, SOUND_ONLY_UNFOCUSED_SETTING,
} from './workbenchPreferences.ts';
import { DICTATION_LANGUAGE_SETTING, DICTATION_LANGUAGES } from './workbenchPreferences.ts';

export const EXCLUDED_FOLDERS_SETTING = 'analysis.excludedFolders';

export type SettingScope = 'user' | 'folder';

interface SettingBase<T> {
    readonly key: string;
    readonly title: string;
    readonly description: string;
    readonly category: string;
    readonly default: T;
    /** Only the user's file may set it (#171: the theme applies to every window, so a folder cannot own it). */
    readonly userOnly?: boolean;
    /** #711: more words the Settings editor's search finds it by (English; synonyms, the old names). */
    readonly keywords?: readonly string[];
    /** #711: a change takes effect after the window reloads (the Settings editor shows a badge). */
    readonly requiresReload?: boolean;
}

export type SettingDefinition =
    | (SettingBase<boolean> & { readonly type: 'boolean' })
    | (SettingBase<number> & {
        readonly type: 'number'; readonly min: number; readonly max: number; readonly integer?: boolean;
        /** #711: the unit shown after the field (`px`, `ms`). */
        readonly unit?: string;
    })
    | (SettingBase<string> & {
        readonly type: 'enum'; readonly options: readonly string[]; readonly optionLabels?: readonly string[];
        /** #711: how the Settings editor draws the choice; by default a segmented control for up to four short options, else a list. */
        readonly control?: 'segmented' | 'select';
    })
    | (SettingBase<string> & { readonly type: 'string'; readonly maxLength: number });

export type SettingValue = boolean | number | string;

const MONO = "ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace";

/** #171: the colour theme. `system` follows the OS, live. */
/** #456: whether Claude Code chats start on claude.ai (Remote Control). */
export const CLAUDE_REMOTE_CONTROL_SETTING = 'agents.claude.remoteControl';
/** #953: two-way chat sync with an agent's own tool, per tool, on by default since #985 (`agents.chatSync.<tool>`, the same name in the VS Code extension). */
export const CHAT_SYNC_CLAUDE_SETTING = 'agents.chatSync.claude';
export const CHAT_SYNC_CODEX_SETTING = 'agents.chatSync.codex';
/** #523: system notifications when an agent finishes, fails or needs approval while the window is in the background. */
export const SYSTEM_NOTIFICATIONS_SETTING = 'agents.systemNotifications';
/** #770: whether "always allow" / "always reject" answers are remembered per agent and tool kind. */
export const REMEMBER_DECISIONS_SETTING = 'agents.rememberDecisions';

export const COLOR_THEME_SETTING = 'workbench.colorTheme';
export const COLOR_THEMES = ['system', 'dark', 'light'] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number];

export function isColorTheme(value: unknown): value is ColorTheme {
    return typeof value === 'string' && (COLOR_THEMES as readonly string[]).includes(value);
}

/** CI9 (#401): auto save, which File > Auto Save and the status bar turn on and off. */
export const AUTO_SAVE_SETTING = 'files.autoSave';
export const WORD_WRAP_SETTING = 'editor.wordWrap';
export const ACCESSIBILITY_SUPPORT_SETTING = 'editor.accessibilitySupport';

export type AccessibilitySupport = 'auto' | 'on' | 'off';

/**
 * #535 (O32): what editor.accessibilitySupport asks of each surface. Monaco
 * takes the value as it is (it detects a screen reader on `auto`); xterm.js has
 * no detection, so its screen-reader mode (a live region that reads the output)
 * is on only with `on`. Anything unexpected is `auto`.
 */
export function accessibilityModes(value: unknown): { readonly monaco: AccessibilitySupport; readonly terminalScreenReader: boolean } {
    const monaco: AccessibilitySupport = value === 'on' || value === 'off' ? value : 'auto';
    return { monaco, terminalScreenReader: monaco === 'on' };
}
export const MINIMAP_SETTING = 'editor.minimap.enabled';

export const SETTINGS: readonly SettingDefinition[] = [
    { key: COLOR_THEME_SETTING, category: 'Workbench', title: 'Color theme', description: 'Dark or light, or follow the operating system as it changes. Applies to every window.', type: 'enum', options: COLOR_THEMES, optionLabels: ['Follow the OS', 'Dark', 'Light'], default: 'system', userOnly: true },
    // CI13 (#405): the display language; the window reloads to apply it (Preferences: Configure Display Language).
    { key: LOCALE_SETTING, category: 'Workbench', title: 'Display language', description: 'The language of the IDE\'s menus, views and messages. Auto follows the operating system\'s language (English when the IDE does not ship it). The window reloads to apply a change. Messages from the analyses and from extensions stay in English.', type: 'enum', options: LOCALE_SETTING_VALUES, optionLabels: ['Auto (the operating system\'s language)', 'English', 'Español'], default: 'auto', userOnly: true },
    // #403: the animation over the workbench while the folder opened at launch is analysed.
    { key: 'workbench.startupAnimation', category: 'Workbench', title: 'Startup animation', description: 'When the IDE opens a folder and analyses it in XR, play the Code-XR city animation over the workbench until the scene is ready (any key or click skips it).', type: 'boolean', default: true, userOnly: true },
    // CI12 (#404): the welcome card and its guided tour, on the first launch only.
    { key: 'workbench.welcomeTour', category: 'Workbench', title: 'Welcome tour', description: 'On the first launch, welcome you and offer a guided tour of the workbench. Help: Start the Guided Tour opens it at any time.', type: 'boolean', default: true, userOnly: true },
    { key: 'editor.fontSize', category: 'Editor', title: 'Font size', description: 'The editor font size, in pixels.', type: 'number', min: 6, max: 72, integer: true, default: 13 },
    { key: 'editor.fontFamily', category: 'Editor', title: 'Font family', description: 'The editor fonts, as a CSS font-family list.', type: 'string', maxLength: 300, default: MONO },
    { key: 'editor.lineHeight', category: 'Editor', title: 'Line height', description: 'The line height in pixels; 0 computes it from the font size.', type: 'number', min: 0, max: 150, integer: true, default: 0 },
    { key: 'editor.tabSize', category: 'Editor', title: 'Tab size', description: 'Spaces a tab is worth. Files that already have an indentation keep theirs while Detect indentation is on.', type: 'number', min: 1, max: 16, integer: true, default: 4 },
    { key: 'editor.insertSpaces', category: 'Editor', title: 'Insert spaces', description: 'Tab inserts spaces. Overridden by the file\'s own indentation while Detect indentation is on.', type: 'boolean', default: true },
    { key: 'editor.detectIndentation', category: 'Editor', title: 'Detect indentation', description: 'Take the tab size and spaces-or-tabs from each file\'s content.', type: 'boolean', default: true },
    { key: WORD_WRAP_SETTING, category: 'Editor', title: 'Word wrap', description: 'How long lines wrap.', type: 'enum', options: ['off', 'on', 'bounded'], optionLabels: ['Off', 'At the viewport', 'At the viewport or the ruler'], default: 'off' },
    { key: 'editor.lineNumbers', category: 'Editor', title: 'Line numbers', description: 'How line numbers are shown.', type: 'enum', options: ['on', 'off', 'relative'], optionLabels: ['On', 'Off', 'Relative to the cursor'], default: 'on' },
    { key: 'editor.renderWhitespace', category: 'Editor', title: 'Render whitespace', description: 'Which whitespace characters are drawn.', type: 'enum', options: ['none', 'boundary', 'selection', 'trailing', 'all'], default: 'selection' },
    { key: MINIMAP_SETTING, category: 'Editor', title: 'Minimap', description: 'Show the minimap beside the editor.', type: 'boolean', default: true },
    { key: 'editor.stickyScroll.enabled', category: 'Editor', title: 'Sticky scroll', description: 'Keep the enclosing scopes at the top of the editor while scrolling.', type: 'boolean', default: false },
    { key: 'editor.bracketPairColorization.enabled', category: 'Editor', title: 'Bracket pair colorization', description: 'Colour matching brackets by depth.', type: 'boolean', default: true },
    { key: 'editor.cursorBlinking', category: 'Editor', title: 'Cursor blinking', description: 'How the cursor blinks.', type: 'enum', options: ['blink', 'smooth', 'phase', 'expand', 'solid'], default: 'blink' },
    { key: 'editor.smoothScrolling', category: 'Editor', title: 'Smooth scrolling', description: 'Animate scrolling in the editor.', type: 'boolean', default: false },
    // #535 (O32): Monaco's screen-reader optimisations and xterm's screen-reader mode.
    { key: ACCESSIBILITY_SUPPORT_SETTING, category: 'Editor', title: 'Accessibility support', description: 'Optimise the editor and the terminal for screen readers. Auto lets the editor detect a screen reader; the terminal turns its screen-reader mode on only with On.', type: 'enum', options: ['auto', 'on', 'off'], optionLabels: ['Auto (detect a screen reader)', 'On', 'Off'], default: 'auto' },
    // #170: saving. A project's .editorconfig wins over the three whitespace settings for the files it covers.
    { key: 'editor.formatOnSave', category: 'Editor', title: 'Format on save', description: 'Format the file as it is saved, with the formatter its language has. A save never waits on a formatter that fails or hangs.', type: 'boolean', default: false },
    // #172: the Outline section under the explorer, and the breadcrumbs above the editor.
    { key: 'outline.sortBy', category: 'Outline', title: 'Sort by', description: 'The order of the symbols in the Outline view: where they are in the file, or by name.', type: 'enum', options: ['position', 'name'], optionLabels: ['Position in the file', 'Name'], default: 'position' },
    { key: 'breadcrumbs.enabled', category: 'Breadcrumbs', title: 'Enabled', description: 'Show the file\'s folders and the symbols around the cursor above the editor.', type: 'boolean', default: true },
    // CI9 (#401): on by default, after a delay: the live Code-XR analysis re-runs on save, so the scene follows the edits.
    { key: AUTO_SAVE_SETTING, category: 'Files', title: 'Auto save', description: 'Save edits without being asked: after a delay (the default, so the live Code-XR analysis follows your edits), or when the editor loses the focus. A file that changed on disk since it was opened is never auto-saved: save it yourself to choose. File > Auto Save turns it on and off.', type: 'enum', options: ['off', 'afterDelay', 'onFocusChange'], optionLabels: ['Off', 'After a delay', 'When the editor loses focus'], default: 'afterDelay' },
    { key: 'files.autoSaveDelay', category: 'Files', title: 'Auto save delay', description: 'Milliseconds after the last edit before an auto save, when Auto save is "After a delay".', type: 'number', min: 100, max: 60000, integer: true, default: 1000 },
    { key: 'files.trimTrailingWhitespace', category: 'Files', title: 'Trim trailing whitespace', description: 'Remove spaces and tabs at the end of lines when saving.', type: 'boolean', default: false },
    { key: 'files.insertFinalNewline', category: 'Files', title: 'Insert final newline', description: 'End the file with a newline when saving.', type: 'boolean', default: false },
    // #1168: shared with the extension (codeXR.analysis.excludedFolders) and Claude Code's /config; the core applies it.
    { key: EXCLUDED_FOLDERS_SETTING, category: 'Analysis', title: 'Folders to leave out', description: 'Folders every analysis skips, by name and wherever they are, separated by commas (vendor, docs). The usual ones (node_modules, dist, build and the like) are always skipped. Applies from the next analysis.', type: 'string', maxLength: 1000, default: '', userOnly: true },
    // #173: the Code-XR metric checks of the Problems panel, applied to the functions the last analysis measured.
    // #178: the same functions in the editor: a lens over each and a strip beside the complex ones.
    { key: 'problems.metrics.showInEditor', category: 'Problems', title: 'Show metrics in the editor', description: 'After an analysis, show each function\'s complexity, lines of code and parameters above it, and mark the functions the scene draws as high or critical complexity in the gutter.', type: 'boolean', default: true },
    { key: 'problems.metrics.maxComplexity', category: 'Problems', title: 'Max cyclomatic complexity', description: 'A function whose cyclomatic complexity (CCN) is above this is a warning in the Problems panel after an analysis. 0 turns the check off.', type: 'number', min: 0, max: 1000, integer: true, default: 10 },
    { key: 'problems.metrics.maxFunctionLines', category: 'Problems', title: 'Max function lines', description: 'A function with more lines of code (NLOC) than this is a warning in the Problems panel. 0 turns the check off.', type: 'number', min: 0, max: 100000, integer: true, default: 50 },
    { key: 'problems.metrics.maxParameters', category: 'Problems', title: 'Max parameters', description: 'A function that takes more parameters than this is a warning in the Problems panel. 0 turns the check off.', type: 'number', min: 0, max: 1000, integer: true, default: 5 },
    { key: 'update.checkOnStartup', category: 'Application', title: 'Check for updates on start-up', description: 'When the IDE starts, ask GitHub whether a newer Code-XR IDE was released, and offer its page. Off by default: it is a network call. Help > Check for Updates… asks once, whatever this says.', type: 'boolean', default: false, userOnly: true },
    // #456: Claude Code chats on claude.ai (Remote Control at start). Asked once when it is `ask`.
    { key: CLAUDE_REMOTE_CONTROL_SETTING, category: 'Agents', title: 'Continue Claude Code chats on claude.ai', description: 'Open in > claude.ai continues a Claude Code chat on claude.ai/code and in the Claude mobile app (Remote Control). Ask (the default) asks the first time you do it; Always starts every Claude Code chat already shared, so it is there without a click; Never removes claude.ai from Open in. The code keeps running on this computer; messages go through Anthropic\'s servers. Needs a claude.ai sign-in, not an API key.', type: 'enum', options: ['ask', 'always', 'never'], optionLabels: ['Ask', 'Always', 'Never'], default: 'ask', userOnly: true },
    // #953: chat sync with the agents' own tools; turning one on from the agent's setup card asks first.
    { key: CHAT_SYNC_CLAUDE_SETTING, category: 'Agents', title: 'Sync chats with Claude Code', description: 'Chats of the open folder that you start in Claude Code (terminal, Claude Desktop) appear in the chats list on their own, and chats you start here appear in claude --resume. On by default. Claude Code stays the source of truth: Code-XR watches the timestamps of ~/.claude/projects and asks Claude Code itself for the conversations; nothing leaves this computer. Removing a chat from the list never deletes it in Claude Code.', type: 'boolean', default: true, userOnly: true },
    { key: CHAT_SYNC_CODEX_SETTING, category: 'Agents', title: 'Sync chats with Codex', description: 'Chats of the open folder that you start in Codex (CLI, IDE extension) appear in the chats list on their own, and chats you start here appear in codex resume. On by default; it does nothing until Codex is installed and signed in. Codex stays the source of truth: Code-XR watches the timestamps of ~/.codex and asks Codex itself for the conversations; nothing leaves this computer. Removing a chat from the list never deletes it in Codex.', type: 'boolean', default: true, userOnly: true },
    { key: SYSTEM_NOTIFICATIONS_SETTING, category: 'Agents', title: 'System notifications', description: 'When an agent finishes, fails or needs your approval while the IDE window is in the background, show an operating-system notification (clicking it opens the chat). Approvals also flash the taskbar or bounce the Dock. The in-app notification shows either way.', type: 'boolean', default: true, userOnly: true },
    // #770: the remembered "always" answers, listed and revoked in Connectors > Permissions.
    { key: REMEMBER_DECISIONS_SETTING, category: 'Agents', title: 'Remember "Always" answers', description: 'When you answer an agent\'s request with Always allow or Always reject, remember it for that agent and that kind of tool (edit, run a command, fetch...) so it is not asked again. Off, such an answer applies to that request only, and the answers remembered earlier can be revoked in Connectors > Permissions.', type: 'boolean', default: true, userOnly: true },
    // #175: Git in the editor.
    { key: 'git.blame.inline', category: 'Git', title: 'Inline blame', description: 'At the end of the cursor line, show who last changed it, when, and the commit\'s summary (from git blame on the editor\'s text).', type: 'boolean', default: true },
    // #176: Run Current File. Empty means the usual name on PATH (python3, or python on Windows; node).
    { key: 'run.pythonInterpreter', category: 'Run', title: 'Python interpreter', description: 'What Run Current File runs a .py file with: a name on PATH or a full path (a virtual environment\'s python, for example). Empty uses python3, or python on Windows.', type: 'string', maxLength: 1000, default: '' },
    { key: 'run.nodeInterpreter', category: 'Run', title: 'Node interpreter', description: 'What Run Current File runs a .js or .ts file with: a name on PATH or a full path. Empty uses node (TypeScript needs Node 22.18 or later).', type: 'string', maxLength: 1000, default: '' },
    // #254: where the Extensions view searches and installs from (an Open VSX registry; never the Visual Studio Marketplace).
    { key: 'extensions.gallery.serviceUrl', category: 'Extensions', title: 'Registry', description: 'The Open VSX registry the Extensions view searches and installs from: https, or http on this machine. Change it to use your organisation\'s own registry.', type: 'string', maxLength: 300, default: 'https://open-vsx.org', userOnly: true },
    // #257: a colour theme contributed by an installed extension; empty uses Color Theme above.
    { key: 'workbench.colorThemeExtension', category: 'Workbench', title: 'Extension color theme', description: 'A colour theme from an installed extension (pick it with Preferences: Color Theme). Empty uses the Color theme setting.', type: 'string', maxLength: 300, default: '', userOnly: true },
    { key: 'terminal.integrated.fontSize', category: 'Terminal', title: 'Font size', description: 'The terminal font size, in pixels.', type: 'number', min: 6, max: 72, integer: true, default: 13 },
    // #712: appearance, applied at once through the #705 tokens (html data-accent, data-density, --ui-scale, data-reduce-motion, --font-ui).
    { key: ACCENT_COLOR_SETTING, category: 'Appearance', title: 'Accent color', description: 'The colour of the focus ring, the primary buttons, selections and links. Applies to every window.', type: 'enum', options: ACCENT_COLORS, optionLabels: ['Blue', 'Teal', 'Green', 'Amber', 'Rose', 'Graphite'], default: 'blue', userOnly: true },
    { key: DENSITY_SETTING, category: 'Appearance', title: 'Density', description: 'How tall rows and controls are: compact fits more on screen, spacious gives every row more room.', type: 'enum', options: DENSITIES, optionLabels: ['Compact', 'Comfortable', 'Spacious'], default: 'comfortable', userOnly: true },
    { key: INTERFACE_SIZE_SETTING, category: 'Appearance', title: 'Interface size', description: 'The size of the text of menus, views and panels, as a percentage. The editor and the terminal keep their own font sizes.', type: 'enum', options: INTERFACE_SIZES, optionLabels: ['90 %', '100 %', '110 %', '125 %'], default: '100', userOnly: true },
    { key: REDUCE_MOTION_SETTING, category: 'Appearance', title: 'Reduce motion', description: 'Turn off the workbench\'s transitions and animations. Follow the OS uses the operating system\'s reduce-motion preference.', type: 'enum', options: REDUCE_MOTION_VALUES, optionLabels: ['Follow the OS', 'On', 'Off'], default: 'auto', userOnly: true },
    { key: INTERFACE_FONT_SETTING, category: 'Appearance', title: 'Interface font', description: 'The fonts of menus, views and panels, as a CSS font-family list (for example "IBM Plex Sans", sans-serif). Empty uses Inter. The editor keeps Editor: Font family.', type: 'string', maxLength: 300, default: '', userOnly: true },
    // #713: the chat.
    { key: CHAT_FONT_SIZE_SETTING, category: 'Chat', title: 'Font size', description: 'The size of the messages in a chat and of the message box, in pixels (scaled with Interface size).', type: 'number', min: CHAT_FONT_SIZE_MIN, max: CHAT_FONT_SIZE_MAX, integer: true, default: CHAT_FONT_SIZE_DEFAULT, userOnly: true },
    { key: CHAT_SEND_KEY_SETTING, category: 'Chat', title: 'Send messages with', description: 'Which key sends a message. With Enter, Shift+Enter starts a new line; with Ctrl+Enter (Cmd+Enter on macOS), Enter starts a new line. Ctrl+Enter sends in both.', type: 'enum', options: CHAT_SEND_KEYS, optionLabels: ['Enter', 'Ctrl+Enter (Cmd+Enter on macOS)'], default: 'enter', userOnly: true },
    // #951: the language Whisper hears when dictating into the chat.
    { key: DICTATION_LANGUAGE_SETTING, category: 'Chat', title: 'Dictation language', description: 'The language you dictate in (the microphone button of the message box, Ctrl+Shift+Space or Cmd+Shift+Space). Auto follows the IDE\'s display language. Dictation runs on this computer with the local speech model of the voice commands.', type: 'enum', options: DICTATION_LANGUAGES, optionLabels: ['Auto (display language)', 'English', 'Spanish'], default: 'auto', userOnly: true },
    { key: CHAT_TOOL_CALLS_SETTING, category: 'Chat', title: 'Tool calls', description: 'Whether the cards of the tools an agent used (reads, edits, commands) start open. Auto opens edits, commands and failures, the ones you review, and folds the rest. Applies to cards drawn after the change.', type: 'enum', options: CHAT_TOOL_CALLS, optionLabels: ['Auto (edits, commands and failures open)', 'Collapsed', 'Expanded'], default: 'auto', userOnly: true },
    { key: CHAT_COLLAPSE_TURNS_SETTING, category: 'Chat', title: 'Collapse finished turns', description: 'Whether each finished agent turn folds its steps (tool calls, thinking, intermediate messages) under its "Worked for" header, keeping the agent\'s final message visible. Click the header to open or fold one turn. The running turn is always open.', type: 'boolean', default: true, userOnly: true },
    // #713: the agent a new chat starts with.
    { key: DEFAULT_AGENT_SETTING, category: 'Agents', title: 'Default agent', description: 'The agent New chat starts, by name (Claude Code) or id (acp:claude-code). Empty uses the agent you used last, else the first one installed. An agent that is not installed is skipped.', type: 'string', maxLength: 200, default: '', userOnly: true },
    // #713: a sound when an agent finishes or waits for you.
    { key: AGENT_SOUND_SETTING, category: 'Notifications', title: 'Sound when an agent finishes', description: 'Play a short, quiet chime when an agent finishes, fails or needs your approval.', type: 'boolean', default: false, userOnly: true },
    { key: SOUND_ONLY_UNFOCUSED_SETTING, category: 'Notifications', title: 'Only when the window is in the background', description: 'Play the agent sound only while the IDE window does not have the focus.', type: 'boolean', default: true, userOnly: true },
    // #714: the XR scene's voice defaults, shared with the VS Code extension (codeXR.voice.*) through packages/user-preferences.
    ...SCENE_PREFERENCES.map(sceneSetting),
] as const;

/** #714: a shared scene preference as an IDE setting of the same key (user only: they are the person's, in every folder). */
function sceneSetting(definition: ScenePreferenceDefinition): SettingDefinition {
    const base = { key: definition.key, category: definition.category, title: definition.title, description: definition.description, userOnly: true } as const;
    return definition.type === 'boolean'
        ? { ...base, type: 'boolean', default: definition.default }
        : { ...base, type: 'enum', options: definition.options, optionLabels: definition.optionLabels, default: definition.default };
}

const BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(SETTINGS.map((setting) => [setting.key, setting]));

export function settingDefinition(key: string): SettingDefinition | undefined {
    return BY_KEY.get(key);
}

/** The value if it fits the setting's schema, else undefined (it is then ignored). */
export function validSettingValue(key: string, value: unknown): SettingValue | undefined {
    const setting = BY_KEY.get(key);
    if (!setting) {
        return undefined;
    }
    switch (setting.type) {
        case 'boolean':
            return typeof value === 'boolean' ? value : undefined;
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value) || value < setting.min || value > setting.max) {
                return undefined;
            }
            return setting.integer && !Number.isInteger(value) ? undefined : value;
        case 'enum':
            return typeof value === 'string' && setting.options.includes(value) ? value : undefined;
        case 'string':
            return typeof value === 'string' && value.length <= setting.maxLength && !value.includes('\0') ? value : undefined;
    }
}

export type SettingValues = Readonly<Record<string, SettingValue>>;

/** Keeps only the known keys with valid values. */
export function cleanSettings(raw: unknown): SettingValues {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return {};
    }
    const clean: Record<string, SettingValue> = {};
    for (const [key, value] of Object.entries(raw)) {
        const valid = validSettingValue(key, value);
        if (valid !== undefined) {
            clean[key] = valid;
        }
    }
    return clean;
}

export interface SettingsSnapshot {
    readonly user: SettingValues;
    /** Null when no folder is open. */
    readonly folder: SettingValues | null;
    /** Every setting's value in force: folder, else user, else the default. */
    readonly effective: SettingValues;
}

export function resolveSettings(user: SettingValues, folder: SettingValues | null): SettingsSnapshot {
    const effective: Record<string, SettingValue> = {};
    for (const setting of SETTINGS) {
        effective[setting.key] = (setting.userOnly ? undefined : folder?.[setting.key]) ?? user[setting.key] ?? setting.default;
    }
    return { user, folder, effective };
}

/** The value in force for `key`, typed by the caller. */
export function settingOf<T extends SettingValue>(snapshot: Pick<SettingsSnapshot, 'effective'>, key: string): T {
    return (snapshot.effective[key] ?? settingDefinition(key)?.default) as T;
}

/** The settings an on/off command flips (CI9, CI10): File > Auto Save, View > Word Wrap and the minimap. */
export type ToggleSetting = typeof AUTO_SAVE_SETTING | typeof WORD_WRAP_SETTING | typeof MINIMAP_SETTING;

/** Whether a toggle setting is on: auto save in either mode, word wrap at any column, the minimap. */
export function isToggleOn(effective: SettingValues, key: ToggleSetting): boolean {
    const value = effective[key] ?? settingDefinition(key)?.default;
    return key === MINIMAP_SETTING ? value === true : value !== 'off';
}

/**
 * What flipping a toggle setting writes, as VS Code's toggles do: on (in any
 * mode) goes off; off goes to auto save after a delay, or word wrap at the
 * viewport. The scope is the one the value in force comes from: a folder that
 * sets it is changed there (a user value would be hidden under it), else the
 * user's, where a value equal to the default is removed rather than written.
 */
export function toggledSetting(snapshot: Pick<SettingsSnapshot, 'folder' | 'effective'>, key: ToggleSetting): { readonly scope: SettingScope; readonly value: SettingValue | null } {
    const on = isToggleOn(snapshot.effective, key);
    const next: SettingValue = key === MINIMAP_SETTING ? !on : on ? 'off' : key === AUTO_SAVE_SETTING ? 'afterDelay' : 'on';
    if (snapshot.folder && Object.hasOwn(snapshot.folder, key)) {
        return { scope: 'folder', value: next };
    }
    return { scope: 'user', value: next === settingDefinition(key)?.default ? null : next };
}

/** The checked state of the menu's toggles (the main process rebuilds the menu when it moves). */
export interface MenuToggles {
    readonly autoSave: boolean;
    readonly wordWrap: boolean;
    readonly minimap: boolean;
}

export function menuToggles(effective: SettingValues): MenuToggles {
    return {
        autoSave: isToggleOn(effective, AUTO_SAVE_SETTING),
        wordWrap: isToggleOn(effective, WORD_WRAP_SETTING),
        minimap: isToggleOn(effective, MINIMAP_SETTING),
    };
}

/** A settings file's text, keys sorted, as the IDE writes it. */
export function formatSettingsFile(values: Readonly<Record<string, unknown>>): string {
    const sorted = Object.fromEntries(Object.keys(values).sort().map((key) => [key, values[key]]));
    return `${JSON.stringify(sorted, null, 4)}\n`;
}

/**
 * Reads a settings file's text. Comments (`//`, block comments) and trailing
 * commas are accepted, as in VS Code's files; unreadable text is an empty set
 * plus an error to show.
 */
export function parseSettingsFile(text: string): { readonly values: SettingValues; readonly error: string | null } {
    if (text.trim() === '') {
        return { values: {}, error: null };
    }
    try {
        return { values: cleanSettings(JSON.parse(stripJsonComments(text))), error: null };
    } catch (error) {
        return { values: {}, error: error instanceof Error ? error.message : String(error) };
    }
}

/** Removes comments and trailing commas outside strings. */
export function stripJsonComments(text: string): string {
    let out = '';
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        const next = text[i + 1];
        if (inString) {
            out += char;
            if (char === '\\') {
                out += next ?? '';
                i++;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            out += char;
        } else if (char === '/' && next === '/') {
            while (i < text.length && text[i] !== '\n') { i++; }
            out += '\n';
        } else if (char === '/' && next === '*') {
            i += 2;
            while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { i++; }
            i++;
        } else if (char === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) {
            // A trailing comma: dropped.
        } else {
            out += char;
        }
    }
    return out;
}
