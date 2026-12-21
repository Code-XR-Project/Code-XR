import { MAX_DISPLAY_NAME, MAX_PORT, MIN_PORT, type AvatarChoice, type CodeXrSettings, type CodeXrSettingsPatch, type CodeXrViewApi } from '../../shared/codexr.ts';
import { avatarPreview, isAvatarPreviewUri, nextAvatarIndex } from '@codexr/core/collaboration/avatarGallery';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { ipcErrorMessage } from '../sceneHeaderModel.ts';
import type { CodeXrSection } from './codexrView.ts';

/**
 * #400 (CI8): the Settings section of the Code-XR view: the name and avatar
 * guests see, the port the next analysis asks for, whether scenes may be
 * shared beyond this computer, and a reset. A field saves when it changes;
 * the main process checks every value and answers with what it stored.
 *
 * #548: the avatar is a gallery of cards showing the scene's avatar model in
 * each colour (the core's AVATAR_GALLERY, shared with the extension), a
 * radio group with roving focus instead of a colour-name drop-down.
 */

/** The localized name of an avatar; the core's English label for an id the catalogue lacks. */
export function avatarName(choice: AvatarChoice): string {
    if (choice.color === null) {
        return t('codexr.settings.avatarAuto');
    }
    const key = `codexr.settings.avatar.${choice.id}` as MessageKey;
    const text = t(key);
    return text === key ? choice.label : text;
}

export function createSettingsSection(
    section: CodeXrSection,
    api: CodeXrViewApi,
    hooks: { onStatus(message: string): void; onError(message: string): void; confirm(message: string): Promise<boolean> },
): void {
    const name = el('input', {
        className: 'settings-input',
        attrs: { id: 'codexr-display-name', type: 'text', maxlength: String(MAX_DISPLAY_NAME), placeholder: t('codexr.settings.displayNamePlaceholder'), autocomplete: 'off', spellcheck: 'false', 'data-testid': 'codexr-display-name' },
    });
    const avatarLabelId = 'codexr-avatar-label';
    const avatar = el('div', { className: 'codexr-avatar-gallery', attrs: { id: 'codexr-avatar', role: 'radiogroup', 'aria-labelledby': avatarLabelId, 'data-testid': 'codexr-avatar' } });
    const port = el('input', {
        className: 'settings-input codexr-port',
        attrs: { id: 'codexr-port', type: 'number', min: String(MIN_PORT), max: String(MAX_PORT), step: '1', 'data-testid': 'codexr-port' },
    });
    const crossNetwork = el('input', { attrs: { id: 'codexr-cross-network', type: 'checkbox', 'data-testid': 'codexr-cross-network' } });
    const reset = el('button', { className: 'secondary-button', text: t('codexr.settings.reset'), attrs: { type: 'button', 'data-testid': 'codexr-settings-reset' } });

    const field = (label: string, control: HTMLElement, help: string, forId: string): HTMLElement => el('div', { className: 'codexr-field' }, [
        el('label', { className: 'codexr-field-label', text: label, attrs: { for: forId } }),
        control,
        el('p', { className: 'muted small codexr-field-help', text: help }),
    ]);
    section.body.replaceChildren(el('div', { className: 'env-body codexr-settings' }, [
        field(t('codexr.settings.displayName'), name, t('codexr.settings.displayNameHelp'), 'codexr-display-name'),
        // A radio group has no <label for>: its name comes from aria-labelledby.
        el('div', { className: 'codexr-field' }, [
            el('span', { className: 'codexr-field-label', text: t('codexr.settings.avatar'), attrs: { id: avatarLabelId } }),
            avatar,
            el('p', { className: 'muted small codexr-field-help', text: t('codexr.settings.avatarHelp') }),
        ]),
        field(t('codexr.settings.defaultPort'), port, t('codexr.settings.defaultPortHelp'), 'codexr-port'),
        el('div', { className: 'codexr-field' }, [
            el('label', { className: 'checkbox-row small', attrs: { for: 'codexr-cross-network' } }, [crossNetwork, el('span', { text: t('codexr.settings.crossNetwork') })]),
            el('p', { className: 'muted small codexr-field-help', text: t('codexr.settings.crossNetworkHelp') }),
        ]),
        el('div', { className: 'env-actions' }, [reset]),
    ]));

    let current: CodeXrSettings | null = null;
    let cards: HTMLButtonElement[] = [];
    let cardsFor: readonly AvatarChoice[] | null = null;

    /** The cards are built once per list of avatars; a later update only moves the selection. */
    function buildCards(choices: readonly AvatarChoice[]): void {
        cardsFor = choices;
        cards = choices.map((choice) => {
            const nameText = avatarName(choice);
            const picture = el('img', { className: 'codexr-avatar-preview', attrs: { alt: '', width: '96', height: '96', draggable: 'false' } });
            const preview = avatarPreview(choice.id);
            if (isAvatarPreviewUri(preview)) {
                picture.src = preview;
            }
            const card = el('button', {
                className: 'codexr-avatar-card',
                attrs: { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', 'aria-label': t('codexr.settings.avatarCard', { name: nameText }), 'data-avatar': choice.id, 'data-testid': `codexr-avatar-${choice.id}` },
            }, [
                el('span', { className: 'codexr-avatar-stage' }, [picture]),
                el('span', { className: 'codexr-avatar-caption' }, [
                    el('span', { className: choice.color === null ? 'codexr-avatar codexr-avatar-dot is-auto' : 'codexr-avatar codexr-avatar-dot', attrs: { 'aria-hidden': 'true' } }),
                    el('span', { className: 'codexr-avatar-name', text: nameText }),
                ]),
            ]);
            card.classList.toggle('is-auto', choice.color === null);
            if (choice.color) {
                // A colour from the core's fixed palette, never text from a page.
                card.style.setProperty('--avatar', choice.color);
            }
            if (choice.color === null) {
                card.title = t('codexr.settings.avatarAutoHint');
            }
            card.addEventListener('click', () => pick(choice));
            card.addEventListener('keydown', (event) => {
                const index = nextAvatarIndex(cards.indexOf(card), event.key, cards.length);
                if (index < 0) {
                    return;
                }
                event.preventDefault();
                cards[index]?.focus();
            });
            return card;
        });
        avatar.replaceChildren(...cards);
    }

    function pick(choice: AvatarChoice): void {
        if (current && choice.id !== current.avatarId) {
            save({ avatarId: choice.id }, t('codexr.settings.avatarSaved', { name: avatarName(choice) }));
        }
    }

    function show(settings: CodeXrSettings): void {
        current = settings;
        if (document.activeElement !== name) {
            name.value = settings.displayName;
        }
        if (cardsFor !== settings.avatars && (cardsFor === null || cardsFor.map((choice) => choice.id).join() !== settings.avatars.map((choice) => choice.id).join())) {
            buildCards(settings.avatars);
        }
        const hadFocus = cards.some((card) => card === document.activeElement);
        for (const card of cards) {
            const selected = card.dataset['avatar'] === settings.avatarId;
            card.setAttribute('aria-checked', String(selected));
            card.classList.toggle('is-selected', selected);
            // Roving focus: Tab lands on the selected card only.
            card.tabIndex = selected ? 0 : -1;
            if (selected && hadFocus) {
                card.focus();
            }
        }
        if (!cards.some((card) => card.tabIndex === 0) && cards[0]) {
            cards[0].tabIndex = 0;
        }
        if (document.activeElement !== port) {
            port.value = String(settings.defaultPort);
        }
        crossNetwork.checked = settings.crossNetwork;
    }

    function save(patch: CodeXrSettingsPatch, done: string): void {
        api.updateSettings(patch).then((settings) => {
            show(settings);
            hooks.onStatus(done);
        }, (reason: unknown) => {
            hooks.onError(ipcErrorMessage(reason));
            if (current) {
                // The field goes back to what is stored.
                name.value = current.displayName;
                port.value = String(current.defaultPort);
                show(current);
            }
        });
    }

    name.addEventListener('change', () => {
        if (current && name.value.trim() !== current.displayName) {
            save({ displayName: name.value }, name.value.trim() === '' ? t('codexr.settings.nameRandom') : t('codexr.settings.nameSaved', { name: name.value.trim() }));
        }
    });
    name.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            name.blur();
        }
    });
    port.addEventListener('change', () => {
        const value = Number(port.value);
        if (current && value !== current.defaultPort) {
            save({ defaultPort: value }, t('codexr.settings.portSaved', { port: String(value) }));
        }
    });
    crossNetwork.addEventListener('change', () => save({ crossNetwork: crossNetwork.checked }, crossNetwork.checked ? t('codexr.settings.crossNetworkOn') : t('codexr.settings.crossNetworkOff')));
    reset.addEventListener('click', async () => {
        if (!await hooks.confirm(t('codexr.settings.resetConfirm'))) {
            return;
        }
        api.resetSettings().then((settings) => {
            name.value = settings.displayName;
            port.value = String(settings.defaultPort);
            show(settings);
            hooks.onStatus(t('codexr.settings.resetDone'));
        }, (reason: unknown) => hooks.onError(ipcErrorMessage(reason)));
    });

    api.onDidChangeSettings(show);
    api.settings().then(show, (reason: unknown) => hooks.onError(t('codexr.settings.couldNotRead', { error: ipcErrorMessage(reason) })));
}
