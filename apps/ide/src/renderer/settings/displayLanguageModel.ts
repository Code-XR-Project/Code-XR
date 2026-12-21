import { LOCALE_NATIVE_NAMES, LOCALES, resolveLocale, t, type LocaleSetting } from '../../shared/i18n/i18n.ts';

/**
 * CI13 (#405): Preferences: Configure Display Language, as data. The rows of
 * the picker (Auto, then each language in its own words, as VS Code lists
 * them) and when the window must reload to show a changed setting. Pure,
 * unit-tested in Node.
 */

export interface DisplayLanguageChoice {
    readonly id: LocaleSetting;
    readonly label: string;
    readonly description?: string;
}

/** Auto names the language it resolves to on this machine; the setting in force is marked. */
export function displayLanguageChoices(current: LocaleSetting, systemLanguages: readonly string[]): DisplayLanguageChoice[] {
    const marked = (id: LocaleSetting, description?: string): Pick<DisplayLanguageChoice, 'description'> => {
        const parts = [description, id === current ? t('picker.current') : undefined].filter((part): part is string => part !== undefined);
        return parts.length > 0 ? { description: parts.join(' - ') } : {};
    };
    return [
        { id: 'auto', label: t('language.auto'), ...marked('auto', LOCALE_NATIVE_NAMES[resolveLocale('auto', systemLanguages)]) },
        ...LOCALES.map((locale) => ({ id: locale, label: LOCALE_NATIVE_NAMES[locale], ...marked(locale) })),
    ];
}

/**
 * Follows the `locale` setting across settings reports: the first is the one
 * the window loaded with; a later different value says once that a reload
 * shows it (true), and going back to the loaded value needs none.
 */
export function createLanguageReloadTracker(): (value: string) => boolean {
    let loaded: string | null = null;
    let last: string | null = null;
    return (value) => {
        if (loaded === null) {
            loaded = value;
            last = value;
            return false;
        }
        if (value === last) {
            return false;
        }
        last = value;
        return value !== loaded;
    };
}
