import { app } from './host/desktop.ts';
import { LOCALE_QUERY_PARAMETER, resolveLocale, setLocale, type Locale } from '../shared/i18n/i18n.ts';
import { log } from './log.ts';

/**
 * CI13 (#405): the display language of the main process (menus, dialogs) and
 * of the windows it loads. Decided from the `locale` setting and the
 * operating system's languages, the way VS Code reads its `locale` from
 * argv.json and else the OS on start-up. On Linux Electron takes the OS
 * languages from the environment (LANGUAGE, LC_ALL, LC_MESSAGES, LANG).
 */

/** The operating system's languages, most preferred first, then the application locale Chromium chose. */
function systemLanguages(): string[] {
    const languages: string[] = [];
    try {
        languages.push(...app.getPreferredSystemLanguages());
    } catch (error) {
        log.warn(`The system languages could not be read: ${String(error)}`);
    }
    languages.push(app.getLocale());
    return languages;
}

/**
 * Decides the language from the setting's value and the OS, and makes it the
 * main process's own. The smoke run is always English, whatever the machine
 * it runs on: its probes look for English text.
 */
export function decideDisplayLanguage(setting: unknown, isSmoke: boolean): Locale {
    const locale = isSmoke ? 'en' : resolveLocale(setting, systemLanguages());
    setLocale(locale);
    return locale;
}

/** The window URL with the language the renderer must draw in (`?locale=es`), replacing any it had. */
export function withLocale(url: string, locale: Locale): string {
    const parsed = new URL(url);
    parsed.searchParams.set(LOCALE_QUERY_PARAMETER, locale);
    return parsed.toString();
}
