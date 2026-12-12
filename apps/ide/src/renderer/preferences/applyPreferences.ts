import {
    appearanceState, chatFontSizeValue, chatPreferences, DEFAULT_CHAT_PREFERENCES, isDefaultAppearance, parseAppearanceCache, parseChatFontCache, type AppearanceState, type ChatPreferences,
} from '../../shared/workbenchPreferences.ts';

/**
 * #712 / #713: applies the appearance and chat settings to the page. The
 * stylesheet (#705) owns every override; this module only writes the
 * attributes and variables it reads on `<html>`:
 *   data-accent, data-density, data-reduce-motion, --ui-scale, --font-ui
 *   and --chat-font-size (the chat transcript and composer).
 *
 * The settings arrive asynchronously from the main process, after the first
 * paint. So that a person with a teal accent at 125 % never sees blue at
 * 100 % first, the applied appearance is cached in this window's storage and
 * `applyCachedAppearance` (run by preferences/early.ts, the first import of
 * main.ts) puts it back before the workbench is drawn.
 */

const APPEARANCE_CACHE_KEY = 'codexr.appearance';
const CHAT_FONT_VARIABLE = '--chat-font-size';
/** #857: the chat's font size, cached like the appearance so a restart does not paint it at 13 px first. */
const CHAT_FONT_CACHE_KEY = 'codexr.chatFontSize';

function storage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}

export function applyAppearance(state: AppearanceState, root: HTMLElement = document.documentElement): void {
    // The defaults are the stylesheet's own: nothing is written for them.
    setAttribute(root, 'data-accent', state.accent === 'blue' ? null : state.accent);
    setAttribute(root, 'data-density', state.density === 'comfortable' ? null : state.density);
    setAttribute(root, 'data-reduce-motion', state.reduceMotion ? '' : null);
    setVariable(root, '--ui-scale', state.scale === 1 ? null : String(state.scale));
    setVariable(root, '--font-ui', state.font);
}

function setAttribute(root: HTMLElement, name: string, value: string | null): void {
    if (value === null) {
        root.removeAttribute(name);
    } else if (root.getAttribute(name) !== value) {
        root.setAttribute(name, value);
    }
}

function setVariable(root: HTMLElement, name: string, value: string | null): void {
    if (value === null) {
        root.style.removeProperty(name);
    } else if (root.style.getPropertyValue(name) !== value) {
        root.style.setProperty(name, value);
    }
}

/** Before the first paint: the appearance the last session applied, if any. */
export function applyCachedAppearance(): void {
    const cached = parseAppearanceCache(storage()?.getItem(APPEARANCE_CACHE_KEY) ?? null);
    if (cached) {
        applyAppearance(cached);
    }
    const chatFont = parseChatFontCache(storage()?.getItem(CHAT_FONT_CACHE_KEY) ?? null);
    if (chatFont !== null) {
        setVariable(document.documentElement, CHAT_FONT_VARIABLE, chatFontSizeValue(chatFont));
    }
}

let chat: ChatPreferences = DEFAULT_CHAT_PREFERENCES;
const chatListeners = new Set<(prefs: ChatPreferences) => void>();

/** The chat settings in force (the defaults until the settings arrive). */
export function currentChatPreferences(): ChatPreferences {
    return chat;
}

/** Calls `listener` on every change of the chat settings; returns the unsubscribe. */
export function onChatPreferences(listener: (prefs: ChatPreferences) => void): () => void {
    chatListeners.add(listener);
    return () => chatListeners.delete(listener);
}

/** Applies the settings in force: appearance at once, the chat variable, and the chat settings to their listeners. */
export function applyPreferences(effective: Readonly<Record<string, unknown>>): void {
    const read = (key: string): unknown => effective[key];
    const appearance = appearanceState(read);
    applyAppearance(appearance);
    try {
        if (isDefaultAppearance(appearance)) {
            storage()?.removeItem(APPEARANCE_CACHE_KEY);
        } else {
            storage()?.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(appearance));
        }
    } catch {
        // Without storage the next start paints the default first; nothing else depends on it.
    }
    const next = chatPreferences(read);
    const defaultFont = next.fontSize === DEFAULT_CHAT_PREFERENCES.fontSize;
    setVariable(document.documentElement, CHAT_FONT_VARIABLE, defaultFont ? null : chatFontSizeValue(next.fontSize));
    try {
        if (defaultFont) {
            storage()?.removeItem(CHAT_FONT_CACHE_KEY);
        } else {
            storage()?.setItem(CHAT_FONT_CACHE_KEY, String(next.fontSize));
        }
    } catch {
        // As for the appearance: only the first paint of the next start depends on it.
    }
    const changed = JSON.stringify(next) !== JSON.stringify(chat);
    chat = next;
    if (changed) {
        for (const listener of chatListeners) {
            listener(next);
        }
    }
}
