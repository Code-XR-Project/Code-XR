import { PROVIDER_DESCRIPTORS, PROVIDER_KINDS, type AgentsApi, type KeyStorage, type ProviderKind, type ProviderView, type SecretStoreStatus } from '../../shared/agents.ts';
import { el, icon } from '../dom.ts';
import { askConfirm } from '../confirmDialog.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { providerCard, type ProviderTest } from '../connectors/connectorsModel.ts';
import { connectorCardElement, overflowButton } from '../connectors/connectorCard.ts';

/**
 * The "AI providers" section of the Agents view (story A1): the providers the
 * person connected with their own API keys. A key typed here goes straight to
 * the main process, which encrypts it with the OS secret store; this view
 * never gets it back, only whether one is set and its last four characters.
 */

const STORAGE_LABEL: Record<KeyStorage, MessageKey> = {
    'os-encrypted': 'connectors.provider.storage.osEncrypted',
    'session-only': 'connectors.provider.storage.sessionOnly',
    none: 'connectors.provider.storage.none',
};

/** A provider's models, as the status line says them. */
function modelsText(name: string, count: number): string {
    return count === 1 ? t('connectors.provider.modelsOne', { name }) : t('connectors.provider.modelsMany', { name, count });
}

export interface ProvidersSection {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
    /** Opens the add-provider form (the "Agents: Add AI Provider" command). */
    addProvider(): void;
}

/**
 * #708: what each provider's last Test said in this window, shared by every
 * instance of the section (the Agents view's and the Connectors page's), so a
 * card can say how many models a key reaches without asking again.
 */
const lastTests = new Map<string, ProviderTest>();

export function providerTestResult(id: string): ProviderTest | undefined {
    return lastTests.get(id);
}

let instanceCounter = 0;

export interface ProvidersSectionOptions {
    /**
     * #708: 'cards' draws each provider as a connector card in a grid, without
     * the section's own heading and Add button (the Connectors page has its
     * own); 'list' (the default) is the Agents view's list.
     */
    readonly layout?: 'list' | 'cards';
}

/** A key, for the empty state's tile. */
const KEY_ICON = 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4';

export function createProvidersSection(api: AgentsApi, callbacks: { onStatus(message: string): void; onChanged(): void }, options: ProvidersSectionOptions = {}): ProvidersSection {
    const cards = options.layout === 'cards';
    // #708: two instances can be in the document at once, so every id carries the instance's number.
    const ids = ((n: number) => (name: string): string => (n === 1 ? name : `${name}-${n}`))(++instanceCounter);
    const storeNote = el('p', { className: 'agents-store-note muted small', attrs: { hidden: '', 'data-testid': 'agents-store-note' } });
    const list = cards
        ? el('div', { className: 'cn-grid', attrs: { 'data-testid': 'agents-providers' } })
        : el('ul', { className: 'agents-provider-list', attrs: { 'data-testid': 'agents-providers' } });
    const emptyText = t('connectors.provider.emptyText');
    const addButton = el('button', { className: 'primary-button', text: t('connectors.addProvider'), attrs: { type: 'button', 'data-action': 'add-provider' } });
    const emptyAdd = el('button', { className: cards ? 'ui-button is-primary is-sm' : 'primary-button', text: t('connectors.addProvider'), attrs: { type: 'button', 'data-action': 'add-provider-empty' } });
    emptyAdd.addEventListener('click', () => openForm(null));
    const empty = cards
        ? el('div', { className: 'ui-empty cn-empty', attrs: { 'data-testid': 'cn-providers-empty' } }, [
            // #855: the same glyph tile as every other empty state of the page (a key).
            el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(KEY_ICON)]),
            el('p', { className: 'ui-empty-title', text: t('connectors.empty.providersTitle') }),
            el('p', { className: 'ui-empty-text', text: emptyText }),
            el('div', { className: 'ui-empty-actions' }, [emptyAdd]),
        ])
        : el('p', { className: 'muted side-note', text: emptyText });
    const formSlot = el('div', { className: cards ? 'cn-form-slot' : '' });

    const element = cards
        ? el('div', { className: 'cn-providers' }, [storeNote, formSlot, list, empty])
        : el('section', { className: 'agents-section', attrs: { 'aria-labelledby': ids('agents-providers-heading') } }, [
            el('h3', { className: 'side-bar-subtitle', text: t('connectors.provider.sectionTitle'), attrs: { id: ids('agents-providers-heading') } }),
            storeNote,
            list,
            empty,
            formSlot,
            addButton,
        ]);

    let store: SecretStoreStatus | null = null;
    addButton.addEventListener('click', () => openForm(null));
    /** #762 review: the control to focus again once a refresh has redrawn the list (Test's button, say). */
    let pendingFocus: { id: string; action: string } | null = null;

    async function refresh(): Promise<void> {
        const [status, providers] = await Promise.all([api.secretStore(), api.listProviders()]);
        store = status;
        storeNote.hidden = status.available;
        // #855: on the Connectors page the note is one short line; the backend's id is for the tooltip, not for reading.
        storeNote.textContent = cards ? t('connectors.provider.noKeychainShort') : t('connectors.provider.noKeychain', { backend: status.backend });
        if (cards) {
            storeNote.title = t('connectors.provider.noKeychain', { backend: status.backend });
        }
        // The focused control of the list, by its provider and action, so the redraw does not drop it on <body>.
        const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
        const focus = pendingFocus ?? (active?.dataset['action'] ? { id: active.closest<HTMLElement>('[data-provider-id]')?.dataset['providerId'] ?? '', action: active.dataset['action'] } : null);
        pendingFocus = null;
        // #762 review: a card whose Edit form is open is kept as it is, with what was typed in it.
        const editing = new Map([...list.querySelectorAll<HTMLElement>('.cn-card.is-editing[data-provider-id]')].map((card) => [card.dataset['providerId'] ?? '', card]));
        list.replaceChildren(...providers.map((provider) => editing.get(provider.id) ?? (cards ? renderCard(provider) : renderProvider(provider))));
        empty.hidden = providers.length > 0;
        if (focus && (!(document.activeElement instanceof HTMLElement) || document.activeElement === document.body || !document.activeElement.isConnected)) {
            const card = [...list.querySelectorAll<HTMLElement>('[data-provider-id]')].find((node) => node.dataset['providerId'] === focus.id);
            card?.querySelector<HTMLElement>(`button[data-action="${focus.action}"]`)?.focus();
        }
    }

    function renderProvider(provider: ProviderView): HTMLElement {
        const descriptor = PROVIDER_DESCRIPTORS[provider.kind];
        const result = el('p', { className: 'agents-test-result small', attrs: { hidden: '', role: 'status' } });
        const keyText = provider.hasKey
            ? `${t(STORAGE_LABEL[provider.keyStorage])}${provider.keyHint ? ` (…${provider.keyHint})` : ''}`
            : t(descriptor.requiresKey ? 'connectors.provider.keyMissing' : 'connectors.provider.keyNotNeeded');
        // data-action stays literal: other code finds the buttons by it, whatever the language.
        const action = (id: string, label: string, onClick: () => void): HTMLButtonElement => {
            const button = el('button', { className: 'secondary-button', text: label, attrs: { type: 'button', 'data-action': id } });
            button.addEventListener('click', onClick);
            return button;
        };
        const test = action('test', t('connectors.provider.test'), () => {
            test.disabled = true;
            result.hidden = false;
            result.dataset['state'] = 'pending';
            result.textContent = t('connectors.provider.connecting');
            api.testProvider(provider.id).then((outcome) => {
                lastTests.set(provider.id, outcome.ok ? { ok: true, models: outcome.models.length } : { ok: false, error: outcome.error });
                result.dataset['state'] = outcome.ok ? 'ok' : 'error';
                result.textContent = outcome.ok
                    ? (outcome.models.length === 1 ? t('connectors.provider.connectedOne') : t('connectors.provider.connectedMany', { count: outcome.models.length }))
                    : outcome.error;
            }, (error: unknown) => {
                result.dataset['state'] = 'error';
                result.textContent = String(error);
            }).finally(() => { test.disabled = false; });
        });
        const item = el('li', { className: 'agents-provider', attrs: { 'data-kind': provider.kind, 'data-provider-id': provider.id } }, [
            el('div', { className: 'agents-provider-head' }, [
                el('span', { className: 'agents-provider-name', text: provider.label }),
                el('span', { className: 'env-badge', text: descriptor.label }),
            ]),
            el('p', { className: 'agents-provider-key muted small', text: keyText }),
            ...(descriptor.editableBaseUrl ? [el('p', { className: 'agents-provider-url muted small', text: provider.baseUrl })] : []),
            el('div', { className: 'env-actions' }, [
                test,
                action('edit', t('connectors.provider.edit'), () => openForm(provider)),
                action('remove', t('connectors.provider.remove'), async () => {
                    if (!await askConfirm(t('connectors.provider.removeConfirm', { name: provider.label }))) {
                        return;
                    }
                    api.removeProvider(provider.id).then(() => {
                        callbacks.onStatus(t('connectors.provider.removed', { name: provider.label }));
                        callbacks.onChanged();
                        return refresh();
                    }, (error: unknown) => callbacks.onStatus(String(error)));
                }),
            ]),
            result,
        ]);
        return item;
    }

    /** #708: a provider as a connector card (the Connectors page); the same Test, Edit and Remove. */
    function renderCard(provider: ProviderView): HTMLElement {
        const action = (id: string, label: string, title: string, onClick: (button: HTMLButtonElement) => void, extra = ''): HTMLButtonElement => {
            const button = el('button', { className: `ui-button is-sm cn-action${extra}`, text: label, attrs: { type: 'button', title, 'data-action': id } });
            button.addEventListener('click', () => onClick(button));
            return button;
        };
        const test = action('test', t('connectors.provider.test'), t('connectors.provider.testTitle', { name: provider.label }), (button) => {
            // #762 review: the redraw after the answer gives focus back to this card's Test.
            const hadFocus = document.activeElement === button;
            button.disabled = true;
            button.textContent = t('connectors.provider.connecting');
            api.testProvider(provider.id).then((outcome) => {
                lastTests.set(provider.id, outcome.ok ? { ok: true, models: outcome.models.length } : { ok: false, error: outcome.error });
                callbacks.onStatus(outcome.ok ? modelsText(provider.label, outcome.models.length) : t('connectors.provider.testError', { name: provider.label, error: outcome.error }));
            }, (error: unknown) => {
                lastTests.set(provider.id, { ok: false, error: String(error) });
            }).finally(() => {
                if (hadFocus) {
                    pendingFocus = { id: provider.id, action: 'test' };
                }
                callbacks.onChanged();
                void refresh();
            });
        });
        const removeProvider = (): void => {
            void askConfirm(t('connectors.provider.removeConfirm', { name: provider.label })).then((yes) => {
                if (!yes) {
                    return;
                }
                api.removeProvider(provider.id).then(() => {
                    lastTests.delete(provider.id);
                    callbacks.onStatus(t('connectors.provider.removed', { name: provider.label }));
                    callbacks.onChanged();
                    return refresh();
                }, (error: unknown) => callbacks.onStatus(String(error)));
            });
        };
        // #708: Remove sits in the card's "More actions" menu, away from Test and Edit.
        const more = overflowButton(provider.label, () => [{ label: t('connectors.provider.removeMenu'), testId: 'cn-menu-remove', run: removeProvider }]);
        const editSlot = el('div', { className: 'cn-card-form', attrs: { 'data-testid': 'cn-provider-edit' } });
        const card = connectorCardElement(providerCard(provider, lastTests.get(provider.id)), [test, action('edit', t('connectors.provider.edit'), t('connectors.provider.editTitle', { name: provider.label }), () => openForm(provider, editSlot)), more]);
        card.append(editSlot);
        card.dataset['providerId'] = provider.id;
        return card;
    }

    /**
     * The add/edit form, shown in place above the Add button; #708: an edit
     * from a card opens inside that card (`host`), its buttons hidden meanwhile.
     */
    function openForm(existing: ProviderView | null, host: HTMLElement = formSlot): void {
        addButton.hidden = true;
        formSlot.replaceChildren();
        for (const open of list.querySelectorAll<HTMLElement>('.cn-card-form')) {
            open.replaceChildren();
        }
        for (const editingCard of list.querySelectorAll<HTMLElement>('.cn-card.is-editing')) {
            editingCard.classList.remove('is-editing');
        }
        const card = host === formSlot ? null : host.closest<HTMLElement>('.cn-card');
        card?.classList.add('is-editing');
        const kindSelect = el('select', { className: 'agents-input', attrs: { id: ids('agents-kind'), 'data-testid': 'agents-kind' } },
            PROVIDER_KINDS.map((kind) => el('option', { text: PROVIDER_DESCRIPTORS[kind].label, attrs: { value: kind } })));
        kindSelect.value = existing?.kind ?? 'anthropic';
        kindSelect.disabled = existing !== null;
        const label = el('input', { className: 'agents-input', attrs: { id: ids('agents-label'), type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false' } });
        label.value = existing?.label ?? '';
        const baseUrl = el('input', { className: 'agents-input', attrs: { id: ids('agents-url'), type: 'url', autocomplete: 'off', spellcheck: 'false' } });
        const key = el('input', { className: 'agents-input', attrs: { id: ids('agents-key'), type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-testid': 'agents-key' } });
        const keyHelp = el('p', { className: 'muted small agents-help' });
        const urlRow = el('div', { className: 'agents-field' }, [el('label', { text: t('connectors.provider.field.endpoint'), attrs: { for: ids('agents-url') } }), baseUrl]);
        const error = el('p', { className: 'error small', attrs: { hidden: '', role: 'alert' } });
        const save = el('button', { className: 'primary-button', text: t(existing ? 'connectors.provider.save' : 'connectors.provider.addSubmit'), attrs: { type: 'submit' } });
        const cancel = el('button', { className: 'secondary-button', text: t('connectors.provider.cancel'), attrs: { type: 'button' } });

        const sync = (): void => {
            const descriptor = PROVIDER_DESCRIPTORS[kindSelect.value as ProviderKind];
            label.placeholder = descriptor.label;
            urlRow.hidden = !descriptor.editableBaseUrl;
            baseUrl.placeholder = descriptor.defaultBaseUrl;
            if (!baseUrl.value || !existing) {
                baseUrl.value = existing?.baseUrl ?? descriptor.defaultBaseUrl;
            }
            key.placeholder = t(existing?.hasKey ? 'connectors.provider.keyKeep' : descriptor.requiresKey ? 'connectors.provider.keyPaste' : 'connectors.provider.keyOptional');
            const where = descriptor.requiresKey ? t('connectors.provider.keyFrom', { where: descriptor.keyHelp }) : t('connectors.provider.keyLocal');
            keyHelp.textContent = `${where} ${t(store && !store.available ? 'connectors.provider.keyMemory' : 'connectors.provider.keyEncrypted')}`;
        };
        kindSelect.addEventListener('change', sync);
        sync();

        const form = el('form', { className: cards ? 'agents-form cn-form' : 'agents-form', attrs: { 'aria-label': existing ? t('connectors.provider.formEdit', { name: existing.label }) : t('connectors.provider.formAdd') } }, [
            el('div', { className: 'agents-field' }, [el('label', { text: t('connectors.provider.field.provider'), attrs: { for: ids('agents-kind') } }), kindSelect]),
            el('div', { className: 'agents-field' }, [el('label', { text: t('connectors.provider.field.name'), attrs: { for: ids('agents-label') } }), label]),
            urlRow,
            el('div', { className: 'agents-field' }, [el('label', { text: t('connectors.provider.field.key'), attrs: { for: ids('agents-key') } }), key, keyHelp]),
            error,
            el('div', { className: 'env-actions' }, [save, cancel]),
        ]);
        const close = (): void => {
            key.value = '';
            host.replaceChildren();
            card?.classList.remove('is-editing');
            addButton.hidden = false;
        };
        cancel.addEventListener('click', close);
        form.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && card) {
                event.stopPropagation();
                close();
                card.querySelector<HTMLElement>('button[data-action="edit"]')?.focus();
            }
        });
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const kind = kindSelect.value as ProviderKind;
            const descriptor = PROVIDER_DESCRIPTORS[kind];
            const typedKey = key.value.trim();
            if (descriptor.requiresKey && !typedKey && !existing?.hasKey) {
                error.hidden = false;
                error.textContent = t('connectors.provider.needsKey', { name: descriptor.label });
                key.focus();
                return;
            }
            save.disabled = true;
            api.saveProvider({
                kind,
                label: label.value,
                ...(descriptor.editableBaseUrl ? { baseUrl: baseUrl.value } : {}),
                ...(typedKey || !existing ? { apiKey: typedKey } : {}),
            }, existing?.id).then((saved) => {
                close();
                callbacks.onStatus(t('connectors.provider.saved', { name: saved.label }));
                callbacks.onChanged();
                return refresh();
            }, (failure: unknown) => {
                error.hidden = false;
                error.textContent = failure instanceof Error ? failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(failure);
            }).finally(() => { save.disabled = false; });
        });
        host.replaceChildren(form);
        (existing ? key : kindSelect).focus();
    }

    return { element, refresh, addProvider: () => openForm(null) };
}
