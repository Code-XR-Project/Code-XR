import { localeFromQuery, setLocale, type Locale } from '../shared/i18n/i18n.ts';

/**
 * CI13 (#405): the renderer's display language, which the main process put
 * on the window's URL (`?locale=es`). Imported first by main.ts, so every
 * module after it, and everything it draws, is in that language from the
 * first paint. `<html lang>` follows, for screen readers and hyphenation.
 */
export const DISPLAY_LOCALE: Locale = localeFromQuery(window.location.search);
setLocale(DISPLAY_LOCALE);
document.documentElement.lang = DISPLAY_LOCALE;
