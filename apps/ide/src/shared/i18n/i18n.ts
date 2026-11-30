import { en, type MessageKey } from './messages.en.ts';
import { es } from './messages.es.ts';

/**
 * CI13 (#405): the IDE's display language, as VS Code does it. The language
 * is decided in the main process when a window loads: the `locale` setting
 * when the person chose one, else the operating system's first preferred
 * language. The main process builds its own menus and dialogs in it and hands
 * it to the renderer on the window's URL (`?locale=es`), so the page draws in
 * it from the first paint. Changing it reloads the window, as VS Code
 * restarts. See docs/ide/localization.md.
 *
 * Messages are looked up by typed key in one catalogue per language
 * (`messages.<locale>.ts`). The Spanish catalogue is typed as a record of
 * every English key, so a missing key is a compile error; at run time a key
 * missing anyway falls back to English. Pure: no Node, Electron or DOM
 * import, shared by main, preload and renderer.
 */

export type { MessageKey } from './messages.en.ts';

/** The languages the IDE ships, English first (the fallback). */
export const LOCALES = ['en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

/** Each language in its own words, as VS Code's Configure Display Language lists them. */
export const LOCALE_NATIVE_NAMES: Readonly<Record<Locale, string>> = { en: 'English', es: 'Español' };

/** The setting that picks the language: `auto` follows the operating system. */
export const LOCALE_SETTING = 'locale';
export const LOCALE_SETTING_VALUES = ['auto', ...LOCALES] as const;
export type LocaleSetting = (typeof LOCALE_SETTING_VALUES)[number];

/** The window URL's query parameter that carries the language to the renderer. */
export const LOCALE_QUERY_PARAMETER = 'locale';

type Catalogue = Readonly<Partial<Record<MessageKey, string>>>;

const CATALOGUES: Readonly<Record<Locale, Catalogue>> = { en, es };

let current: Locale = 'en';

export function isLocale(value: unknown): value is Locale {
    return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function isLocaleSetting(value: unknown): value is LocaleSetting {
    return typeof value === 'string' && (LOCALE_SETTING_VALUES as readonly string[]).includes(value);
}

/**
 * The language a locale tag maps to (`es-ES`, `es-419`, `es_ES.UTF-8` and
 * `es` are Spanish), or null when the IDE does not ship it.
 */
export function supportedLocaleOf(tag: string): Locale | null {
    const language = tag.trim().toLowerCase().split(/[-_.@]/)[0] ?? '';
    return isLocale(language) ? language : null;
}

/**
 * The language to draw in. A chosen language wins; `auto` (or anything
 * unknown) follows the first language the operating system prefers, as VS
 * Code does on first run, and falls back to English when the IDE does not
 * ship that one.
 */
export function resolveLocale(setting: unknown, osLanguages: readonly string[]): Locale {
    if (isLocale(setting)) {
        return setting;
    }
    const first = osLanguages.find((tag) => typeof tag === 'string' && tag.trim() !== '');
    return (first === undefined ? null : supportedLocaleOf(first)) ?? 'en';
}

/** The language a window URL's query string carries (`?locale=es`), English when absent or unknown. */
export function localeFromQuery(search: string): Locale {
    const value = new URLSearchParams(search).get(LOCALE_QUERY_PARAMETER);
    return isLocale(value) ? value : 'en';
}

/** Sets the language `t` translates into (once per process, before anything is drawn). */
export function setLocale(locale: Locale): void {
    current = locale;
}

export function getLocale(): Locale {
    return current;
}

export type MessageParams = Readonly<Record<string, string | number>>;

/** Fills `{name}` and `{0}` placeholders; one with no value is left as it is. */
export function formatMessage(template: string, params?: MessageParams): string {
    if (!params) {
        return template;
    }
    return template.replace(/\{(\w+)\}/g, (match, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : match));
}

/** The message for `key` in a given language, English when that catalogue lacks it. */
export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
    return formatMessage(CATALOGUES[locale][key] ?? en[key] ?? key, params);
}

/** The message for `key` in the current language, English when that catalogue lacks it. */
export function t(key: MessageKey, params?: MessageParams): string {
    return translate(current, key, params);
}

/** The placeholders a message uses, sorted (the catalogue test compares them across languages). */
export function placeholdersOf(template: string): string[] {
    return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? ''))].sort();
}

/** Every catalogue, for the parity test. */
export const MESSAGE_CATALOGUES: Readonly<Record<Locale, Catalogue>> = CATALOGUES;
