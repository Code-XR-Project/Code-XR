/**
 * The question asked when a window with unsaved editors is closed (#14), as
 * plain data so the wording and the button order are unit-tested without
 * Electron. Buttons follow the platform convention used by VS Code.
 */
import { t } from '../shared/i18n/i18n.ts';

export type ClosePromptChoice = 'save' | 'discard' | 'cancel';

export interface ClosePrompt {
    readonly options: {
        readonly type: 'warning';
        readonly title: string;
        readonly message: string;
        readonly detail: string;
        readonly buttons: string[];
        readonly defaultId: number;
        readonly cancelId: number;
        readonly noLink: true;
    };
    /** The choice for each button index. */
    readonly choices: readonly ClosePromptChoice[];
}

export function closePrompt(unsavedCount: number): ClosePrompt {
    const message = unsavedCount === 1 ? t('closePrompt.messageOne') : t('closePrompt.messageMany', { count: unsavedCount });
    return {
        options: {
            type: 'warning',
            title: t('closePrompt.title'),
            message,
            detail: t('closePrompt.detail'),
            buttons: [t('closePrompt.saveAll'), t('closePrompt.dontSave'), t('dialog.cancel')],
            defaultId: 0,
            cancelId: 2,
            noLink: true,
        },
        choices: ['save', 'discard', 'cancel'],
    };
}
