import { el } from '../dom.ts';
import { t } from '../../shared/i18n/i18n.ts';

/**
 * #531 (O28): the inline box under a message for "Fork from here". It offers
 * "In a new worktree" when the folder can have one, and, when the fork shares
 * the project folder, lists the files that go back to that point before the
 * person confirms (main refuses the restore without that consent).
 */

export interface ForkPanelOptions {
    /** The checkpoint the project's files go back to; null when they stay as they are. */
    readonly restoreCheckpoint: string | null;
}

export interface ForkPanelDeps {
    worktreeAvailable(): Promise<boolean>;
    previewRestore?(checkpoint: string): Promise<readonly string[]>;
    fork(options: { readonly worktree: boolean; readonly restore: boolean }): Promise<void>;
    onError(error: unknown): void;
    /** #540: the box closed without forking (Cancel or Escape): the focus goes back to what opened it. */
    onClose?(): void;
}

const SHOWN_FILES = 20;

export async function openForkPanel(box: HTMLElement, options: ForkPanelOptions, deps: ForkPanelDeps): Promise<void> {
    let paths: readonly string[] = [];
    let worktree = false;
    try {
        [worktree, paths] = await Promise.all([
            deps.worktreeAvailable().catch(() => false),
            options.restoreCheckpoint && deps.previewRestore ? deps.previewRestore(options.restoreCheckpoint) : Promise.resolve([]),
        ]);
    } catch (error) {
        deps.onError(error);
        return;
    }
    const close = (): void => {
        box.hidden = true;
        box.replaceChildren();
        box.removeEventListener('keydown', onKey);
    };
    const dismiss = (): void => {
        close();
        deps.onClose?.();
    };
    function onKey(event: KeyboardEvent): void {
        if (event.key === 'Escape' && !apply.disabled) {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
        }
    }
    const worktreeBox = el('input', { attrs: { type: 'checkbox', 'data-testid': 'af-fork-worktree' } });
    const worktreeOption = el('label', { className: 'af-fork-worktree', attrs: { title: t('chat.forkInWorktreeTitle') } }, [worktreeBox, el('span', { text: t('chat.forkInWorktree') })]);
    const restoreText = el('p', { text: paths.length === 0 ? t('chat.forkNoRestore') : paths.length === 1 ? t('chat.forkRestoreOne') : t('chat.forkRestoreMany', { count: paths.length }) });
    const shown = paths.slice(0, SHOWN_FILES);
    const restoreList = shown.length > 0
        ? el('ul', { className: 'af-restore-files' }, [
            ...shown.map((path) => el('li', { text: path })),
            ...(paths.length > shown.length ? [el('li', { className: 'muted', text: t('chat.andMore', { count: paths.length - shown.length }) })] : []),
        ])
        : null;
    const restoreSection = el('div', { attrs: { 'data-testid': 'af-fork-restore' } }, [restoreText, ...(restoreList ? [restoreList] : [])]);
    restoreSection.hidden = !options.restoreCheckpoint;
    const apply = el('button', { className: 'ui-button is-primary is-sm', attrs: { type: 'button', 'data-testid': 'af-fork-apply' } });
    const cancel = el('button', { className: 'ui-button is-sm', text: t('chat.cancel'), attrs: { type: 'button' } });
    const sync = (): void => {
        const restores = !!options.restoreCheckpoint && !worktreeBox.checked;
        restoreSection.hidden = !restores;
        apply.textContent = restores && paths.length > 0 ? t('chat.forkApplyRestore') : t('chat.forkApply');
    };
    worktreeBox.addEventListener('change', sync);
    cancel.addEventListener('click', dismiss);
    apply.addEventListener('click', () => {
        apply.disabled = true;
        cancel.disabled = true;
        const inWorktree = worktree && worktreeBox.checked;
        deps.fork({ worktree: inWorktree, restore: !inWorktree && !!options.restoreCheckpoint })
            .then(close, (error: unknown) => {
                deps.onError(error);
                apply.disabled = false;
                cancel.disabled = false;
            });
    });
    sync();
    box.replaceChildren(
        el('p', { text: t('chat.forkPrompt') }),
        ...(worktree ? [worktreeOption] : []),
        restoreSection,
        el('div', { className: 'af-restore-actions' }, [apply, cancel]),
    );
    box.hidden = false;
    box.addEventListener('keydown', onKey);
    apply.focus();
}
