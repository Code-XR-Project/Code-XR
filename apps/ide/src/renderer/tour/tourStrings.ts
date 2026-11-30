import type { TourStepId } from './tourModel.ts';
import { formatMessage, t, type MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * Every word the welcome card and the guided tour (CI12, #404) show. CI13
 * (#405): the words live in the message catalogues (`tour.*` keys); each
 * entry here reads its key in the display language when the tour draws it.
 * `{keys}` in the palette step is replaced by the platform's shortcut.
 */

/** A step's title and text, read in the display language. */
function step(id: TourStepId): { readonly title: string; readonly text: string } {
    return {
        get title() { return t(`tour.step.${id}.title` as MessageKey); },
        get text() { return t(`tour.step.${id}.text` as MessageKey); },
    };
}

export const TOUR_STRINGS = {
    welcome: {
        get title() { return t('tour.welcome.title'); },
        get lead() { return t('tour.welcome.lead'); },
        get body() { return t('tour.welcome.body'); },
        get start() { return t('tour.welcome.start'); },
        get skip() { return t('tour.welcome.skip'); },
        get skipTitle() { return t('tour.welcome.skipTitle'); },
    },
    get back() { return t('tour.back'); },
    get next() { return t('tour.next'); },
    get done() { return t('tour.done'); },
    get skip() { return t('tour.skip'); },
    /** "Step 2 of 8". */
    get counter() { return t('tour.counter'); },
    steps: {
        'activity-bar': step('activity-bar'),
        chats: step('chats'),
        explorer: step('explorer'),
        codexr: step('codexr'),
        editor: step('editor'),
        live: step('live'),
        'status-bar': step('status-bar'),
        palette: step('palette'),
    } satisfies Record<TourStepId, { readonly title: string; readonly text: string }>,
};

/** The command palette's keys as the platform writes them. */
export function paletteKeys(platform: string): string {
    return t('tour.paletteKeys', { keys: platform === 'darwin' ? 'Cmd+Shift+P' : 'Ctrl+Shift+P' });
}

/** Fills `{name}` placeholders. */
export function fillTourString(template: string, values: Readonly<Record<string, string | number>>): string {
    return formatMessage(template, values);
}
