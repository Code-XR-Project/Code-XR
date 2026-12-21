/**
 * #712 / #713: what the appearance, chat and notification settings ask of the
 * renderer, as pure functions (unit-tested in Node). The schema entries live
 * in shared/settings.ts; the renderer applies the results in
 * renderer/preferences/applyPreferences.ts.
 *
 * Appearance follows the #705 contract: the stylesheet owns every override
 * and reads only `html[data-accent]`, `html[data-density]`,
 * `html[data-reduce-motion]` and the `--ui-scale` variable; the interface
 * font is the `--font-ui` variable.
 */

export const ACCENT_COLOR_SETTING = 'workbench.accentColor';
export const ACCENT_COLORS = ['blue', 'teal', 'green', 'amber', 'rose', 'graphite'] as const;
export type AccentColor = (typeof ACCENT_COLORS)[number];

export const DENSITY_SETTING = 'workbench.density';
export const DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export type Density = (typeof DENSITIES)[number];

export const INTERFACE_SIZE_SETTING = 'workbench.interfaceSize';
/** Percent, as strings: the settings schema's enums are strings. */
export const INTERFACE_SIZES = ['90', '100', '110', '125'] as const;

export const REDUCE_MOTION_SETTING = 'workbench.reduceMotion';
export const REDUCE_MOTION_VALUES = ['auto', 'on', 'off'] as const;

export const INTERFACE_FONT_SETTING = 'workbench.interfaceFont';

export const CHAT_FONT_SIZE_SETTING = 'chat.fontSize';
export const CHAT_FONT_SIZE_MIN = 11;
export const CHAT_FONT_SIZE_MAX = 20;
export const CHAT_FONT_SIZE_DEFAULT = 13;
export const CHAT_SEND_KEY_SETTING = 'chat.sendKey';
export const CHAT_SEND_KEYS = ['enter', 'ctrlEnter'] as const;
export type ChatSendKey = (typeof CHAT_SEND_KEYS)[number];
export const CHAT_TOOL_CALLS_SETTING = 'chat.toolCalls';
/** `auto`: edits, commands and failures open, the rest folded (the behaviour before the setting). */
export const CHAT_TOOL_CALLS = ['auto', 'collapsed', 'expanded'] as const;
export type ChatToolCalls = (typeof CHAT_TOOL_CALLS)[number];
/** #952: whether a finished agent turn shows only its "Worked for" header and final message. */
export const CHAT_COLLAPSE_TURNS_SETTING = 'chat.collapseFinishedTurns';

/** #951: the language dictation in the chat is transcribed in (shared/dictation.ts names the key). */
export const DICTATION_LANGUAGE_SETTING = 'chat.dictationLanguage';
export const DICTATION_LANGUAGES = ['auto', 'en', 'es'] as const;

export const DEFAULT_AGENT_SETTING = 'agents.defaultAgent';
export const AGENT_SOUND_SETTING = 'notifications.agentSound';
export const SOUND_ONLY_UNFOCUSED_SETTING = 'notifications.onlyWhenUnfocused';

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
    return typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : fallback;
}

/**
 * A CSS font-family list a person typed: kept only when it cannot break out
 * of the declaration (no `;`, braces, angle brackets, backslashes or
 * newlines); empty or rejected means the stylesheet's own `--font-ui`.
 */
export function interfaceFontValue(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    if (trimmed === '' || trimmed.length > 300 || /[;{}<>\\\n\r]/.test(trimmed)) {
        return null;
    }
    return trimmed;
}

/** What `<html>` carries for the appearance settings. Null attributes and variables are removed. */
export interface AppearanceState {
    readonly accent: AccentColor;
    readonly density: Density;
    /** The unitless `--ui-scale`: 0.9, 1, 1.1 or 1.25. */
    readonly scale: number;
    /** `data-reduce-motion` is present only when On; Auto leaves it to the OS media query the tokens already follow. */
    readonly reduceMotion: boolean;
    /** `--font-ui`, or null for the stylesheet's own. */
    readonly font: string | null;
}

export function appearanceState(read: (key: string) => unknown): AppearanceState {
    const size = oneOf(INTERFACE_SIZES, read(INTERFACE_SIZE_SETTING), '100');
    return {
        accent: oneOf(ACCENT_COLORS, read(ACCENT_COLOR_SETTING), 'blue'),
        density: oneOf(DENSITIES, read(DENSITY_SETTING), 'comfortable'),
        scale: Number(size) / 100,
        reduceMotion: read(REDUCE_MOTION_SETTING) === 'on',
        font: interfaceFontValue(read(INTERFACE_FONT_SETTING)),
    };
}

/**
 * Whether the appearance is the stylesheet's own (nothing to write), so a
 * first start with no settings leaves `<html>` untouched.
 */
export function isDefaultAppearance(state: AppearanceState): boolean {
    return state.accent === 'blue' && state.density === 'comfortable' && state.scale === 1 && !state.reduceMotion && state.font === null;
}

/** The early-paint cache (localStorage) holds the state as JSON; anything unreadable is the default. */
export function parseAppearanceCache(text: string | null): AppearanceState | null {
    if (!text) {
        return null;
    }
    try {
        const raw: unknown = JSON.parse(text);
        if (typeof raw !== 'object' || raw === null) {
            return null;
        }
        const record = raw as Record<string, unknown>;
        const size = typeof record['scale'] === 'number' ? String(Math.round(record['scale'] * 100)) : '100';
        return appearanceState((key) => ({
            [ACCENT_COLOR_SETTING]: record['accent'],
            [DENSITY_SETTING]: record['density'],
            [INTERFACE_SIZE_SETTING]: size,
            [REDUCE_MOTION_SETTING]: record['reduceMotion'] === true ? 'on' : 'auto',
            [INTERFACE_FONT_SETTING]: record['font'],
        })[key]);
    } catch {
        return null;
    }
}

export interface ChatPreferences {
    /** px, within 11..20. */
    readonly fontSize: number;
    readonly sendKey: ChatSendKey;
    readonly toolCalls: ChatToolCalls;
    /** #952: finished turns start collapsed under their header. */
    readonly collapseFinishedTurns: boolean;
    /** An agent ref (`acp:<id>`), id or name; '' for the last used, else the first ready. */
    readonly defaultAgent: string;
    readonly sound: boolean;
    readonly soundOnlyWhenUnfocused: boolean;
    /** #951: `auto` (the display language), `en` or `es`. */
    readonly dictationLanguage: 'auto' | 'en' | 'es';
}

export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = {
    fontSize: CHAT_FONT_SIZE_DEFAULT,
    sendKey: 'enter',
    toolCalls: 'auto',
    collapseFinishedTurns: true,
    defaultAgent: '',
    sound: false,
    soundOnlyWhenUnfocused: true,
    dictationLanguage: 'auto',
};

export function chatPreferences(read: (key: string) => unknown): ChatPreferences {
    const size = read(CHAT_FONT_SIZE_SETTING);
    return {
        fontSize: typeof size === 'number' && Number.isInteger(size) && size >= CHAT_FONT_SIZE_MIN && size <= CHAT_FONT_SIZE_MAX ? size : CHAT_FONT_SIZE_DEFAULT,
        sendKey: oneOf(CHAT_SEND_KEYS, read(CHAT_SEND_KEY_SETTING), 'enter'),
        toolCalls: oneOf(CHAT_TOOL_CALLS, read(CHAT_TOOL_CALLS_SETTING), 'auto'),
        collapseFinishedTurns: read(CHAT_COLLAPSE_TURNS_SETTING) !== false,
        defaultAgent: typeof read(DEFAULT_AGENT_SETTING) === 'string' ? (read(DEFAULT_AGENT_SETTING) as string).trim() : '',
        sound: read(AGENT_SOUND_SETTING) === true,
        soundOnlyWhenUnfocused: read(SOUND_ONLY_UNFOCUSED_SETTING) !== false,
        dictationLanguage: oneOf(DICTATION_LANGUAGES, read(DICTATION_LANGUAGE_SETTING), 'auto'),
    };
}

/**
 * The value of `--chat-font-size`, the chat transcript's and composer's text
 * size. It scales with the interface size like every `--fs-*` step.
 */
/**
 * #857: the chat font size kept in the early-paint cache (localStorage), so a
 * restart paints the chat at its size at once; null for the default or for
 * anything unreadable.
 */
export function parseChatFontCache(text: string | null): number | null {
    if (!text || !/^\d{1,3}$/.test(text)) {
        return null;
    }
    const px = Number(text);
    return px >= CHAT_FONT_SIZE_MIN && px <= CHAT_FONT_SIZE_MAX && px !== CHAT_FONT_SIZE_DEFAULT ? px : null;
}

export function chatFontSizeValue(px: number): string {
    return `calc(${px}px * var(--ui-scale, 1))`;
}

export interface ComposerKey {
    readonly key: string;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
    readonly isComposing: boolean;
}

/**
 * What a key in the chat composer does. `enter` mode: Enter sends,
 * Shift+Enter is a new line. `ctrlEnter` mode: Ctrl+Enter (Cmd+Enter on
 * macOS) sends, Enter is a new line. Text being composed by an input method
 * never sends. #943: Alt+Enter (Option+Enter on macOS) is "Send now" in both
 * modes: while the agent works it interrupts (or steers) instead of queueing.
 */
export function composerKeyAction(event: ComposerKey, mode: ChatSendKey): 'send' | 'sendNow' | 'newline' | null {
    if (event.key !== 'Enter' || event.isComposing) {
        return null;
    }
    if (event.altKey) {
        return event.shiftKey || event.ctrlKey || event.metaKey ? null : 'sendNow';
    }
    if (event.shiftKey) {
        return 'newline';
    }
    // Ctrl/Cmd+Enter sends in both modes, so the habit of either works everywhere.
    if (event.ctrlKey || event.metaKey) {
        return 'send';
    }
    return mode === 'enter' ? 'send' : 'newline';
}

/** Whether a tool-call card starts open: the setting, or (auto) edits, running commands and failures. */
export function toolCardOpen(mode: ChatToolCalls, reviewWorthy: boolean): boolean {
    return mode === 'expanded' ? true : mode === 'collapsed' ? false : reviewWorthy;
}

/** The agent `preference` names among `refs`: a ref, an id after `acp:`, or a name (any case). */
export function preferredAgentRef(preference: string, agents: readonly { readonly ref: string; readonly name: string }[]): string | null {
    const wanted = preference.trim().toLowerCase();
    if (wanted === '') {
        return null;
    }
    const found = agents.find((agent) => agent.ref.toLowerCase() === wanted)
        ?? agents.find((agent) => agent.ref.toLowerCase() === `acp:${wanted}`)
        ?? agents.find((agent) => agent.name.toLowerCase() === wanted);
    return found?.ref ?? null;
}

/** Whether a finished or waiting agent plays the sound. */
export function shouldPlayAgentSound(kind: string | null, focused: boolean, prefs: Pick<ChatPreferences, 'sound' | 'soundOnlyWhenUnfocused'>): boolean {
    if (!prefs.sound || kind === null) {
        return false;
    }
    return !(prefs.soundOnlyWhenUnfocused && focused);
}
