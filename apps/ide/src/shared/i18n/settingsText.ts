import { getLocale, type Locale } from './i18n.ts';
import { SETTING_CATEGORIES_ES, SETTINGS_ES } from './settings.es.ts';

/**
 * CI13 (#405): the Settings view's words in the display language. The
 * schema (shared/settings.ts) keeps the English, which is also the fallback;
 * each other language has a catalogue keyed by setting key and by category.
 */

export interface SettingText {
    readonly title: string;
    readonly description: string;
    /** One per option, in the setting's order, when the setting has option labels. */
    readonly optionLabels?: readonly string[];
    /** #711: more words the search finds the setting by, in this language (added to the English ones). */
    readonly keywords?: readonly string[];
}

interface SettingCatalogue {
    readonly settings: Readonly<Record<string, SettingText>>;
    readonly categories: Readonly<Record<string, string>>;
}

/** The catalogue of each language but English. */
export const SETTING_CATALOGUES: Readonly<Record<Exclude<Locale, 'en'>, SettingCatalogue>> = {
    es: { settings: SETTINGS_ES, categories: SETTING_CATEGORIES_ES },
};

/** What this module reads of a setting (shared/settings.ts `SettingDefinition`, which src/shared/i18n may not import). */
interface LocalizableSetting {
    readonly key: string;
    readonly category: string;
    readonly title: string;
    readonly description: string;
    readonly type: string;
    readonly options?: readonly string[];
    readonly keywords?: readonly string[];
}

/** A setting with its title, description, category and option labels in `locale` (the display language by default). */
export function localizedSetting<T extends LocalizableSetting>(setting: T, locale: Locale = getLocale()): T {
    if (locale === 'en') {
        return setting;
    }
    const catalogue = SETTING_CATALOGUES[locale];
    const text = catalogue.settings[setting.key];
    const category = catalogue.categories[setting.category] ?? setting.category;
    if (!text) {
        return { ...setting, category };
    }
    const labels = setting.type === 'enum' && text.optionLabels && text.optionLabels.length === setting.options?.length ? { optionLabels: text.optionLabels } : {};
    const keywords = text.keywords ? { keywords: [...(setting.keywords ?? []), ...text.keywords] } : {};
    return { ...setting, title: text.title, description: text.description, category, ...labels, ...keywords };
}
