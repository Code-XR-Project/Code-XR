/**
 * The question asked when a window with unsaved editors is closed (#14), as
 * plain data so the wording and the button order are unit-tested without
 * the app. Buttons follow the platform convention used by VS Code.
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
        },
        choices: ['save', 'discard', 'cancel'],
    };
}

/** Shows the prompt's options and answers the index of the button pressed. */
export type ShowClosePrompt = (options: ClosePrompt['options']) => Promise<{ response: number }>;

/**
 * O31 (#534): the person's choice, never unsaved work dropped silently. The
 * prompt is shown on the window (`onWindow`); if that fails it is shown once
 * more as a plain native dialog of its own (`standalone`, no parent window);
 * if that fails too, the window stays open (cancel) and closing it again asks
 * again; a window whose sidecar hangs is force-closed by the second close
 * (close_guard.rs). Each failure goes to `onError`.
 */
export async function askToClose(
    prompt: ClosePrompt,
    onWindow: ShowClosePrompt,
    standalone: ShowClosePrompt,
    onError: (message: string, error: unknown) => void,
): Promise<ClosePromptChoice> {
    const attempts = [
        { show: onWindow, failure: 'Close prompt failed; asking without the window.' },
        { show: standalone, failure: 'Close prompt failed again; keeping the window open so unsaved work is not lost.' },
    ];
    for (const { show, failure } of attempts) {
        try {
            const { response } = await show(prompt.options);
            return prompt.choices[response] ?? 'cancel';
        } catch (error: unknown) {
            onError(failure, error);
        }
    }
    // Never drop unsaved work without the person's answer: the window stays, and closing it again asks again.
    return 'cancel';
}
