import { PROVIDER_DESCRIPTORS, PROVIDER_KINDS, type AgentsApi, type KeyStorage, type ProviderKind, type ProviderView, type SecretStoreStatus } from '../../shared/agents.ts';
import { el } from '../dom.ts';
import { askConfirm } from '../confirmDialog.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { providerCard, type ProviderTest } from '../connectors/connectorsModel.ts';
import { connectorCardElement, overflowButton } from '../connectors/connectorCard.ts';

/**
 * The "AI providers" section of the Agents view (story A1): the providers the
 * person connected with their own API keys. A key typed here goes straight to
 * the main process, which encrypts it with the OS secret store; this view
 * never gets it back, only whether one is set and its last four characters.
 */

const STORAGE_LABEL: Record<KeyStorage, string> = {
    'os-encrypted': 'Key in the system keychain',
    'session-only': 'Key kept until the IDE closes',
    none: 'No key',
};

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

export function createProvidersSection(api: AgentsApi, callbacks: { onStatus(message: string): void; onChanged(): void }, options: ProvidersSectionOptions = {}): ProvidersSection {
    const cards = options.layout === 'cards';
    // #708: two instances can be in the document at once, so every id carries the instance's number.
    const ids = ((n: number) => (name: string): string => (n === 1 ? name : `${name}-${n}`))(++instanceCounter);
    const storeNote = el('p', { className: 'agents-store-note muted small', attrs: { hidden: '', 'data-testid': 'agents-store-note' } });
    const list = cards
        ? el('div', { className: 'cn-grid', attrs: { 'data-testid': 'agents-providers' } })
        : el('ul', { className: 'agents-provider-list', attrs: { 'data-testid': 'agents-providers' } });
    const emptyText = 'No provider yet. Add one with your own API key: calls go straight from this computer to the provider.';
    const addButton = el('button', { className: 'primary-button', text: 'Add provider', attrs: { type: 'button', 'data-action': 'add-provider' } });
    const emptyAdd = el('button', { className: cards ? 'ui-button is-primary is-sm' : 'primary-button', text: 'Add provider', attrs: { type: 'button', 'data-action': 'add-provider-empty' } });
    emptyAdd.addEventListener('click', () => openForm(null));
    const empty = cards
        ? el('div', { className: 'ui-empty cn-empty', attrs: { 'data-testid': 'cn-providers-empty' } }, [
            el('p', { className: 'ui-empty-title', text: t('connectors.empty.providersTitle') }),
            el('p', { className: 'ui-empty-text', text: emptyText }),
            el('div', { className: 'ui-empty-actions' }, [emptyAdd]),
        ])
        : el('p', { className: 'muted side-note', text: emptyText });
    const formSlot = el('div', { className: cards ? 'cn-form-slot' : '' });

    const element = cards
        ? el('div', { className: 'cn-providers' }, [storeNote, formSlot, list, empty])
        : el('section', { className: 'agents-section', attrs: { 'aria-labelledby': ids('agents-providers-heading') } }, [
            el('h3', { className: 'side-bar-subtitle', text: 'AI providers', attrs: { id: ids('agents-providers-heading') } }),
            storeNote,
            list,
            empty,
            formSlot,
            addButton,
        ]);

    let store: SecretStoreStatus | null = null;
    addButton.addEventListener('click', () => openForm(null));

    async function refresh(): Promise<void> {
        const [status, providers] = await Promise.all([api.secretStore(), api.listProviders()]);
        store = status;
        storeNote.hidden = status.available;
        storeNote.textContent = `No system keychain is available (${status.backend}). Keys you enter are kept in memory until the IDE closes and are never written to disk. Install and unlock a keyring (GNOME Keyring or KWallet) to keep them.`;
        list.replaceChildren(...providers.map(cards ? renderCard : renderProvider));
        empty.hidden = providers.length > 0;
    }

    function renderProvider(provider: ProviderView): HTMLElement {
        const descriptor = PROVIDER_DESCRIPTORS[provider.kind];
        const result = el('p', { className: 'agents-test-result small', attrs: { hidden: '', role: 'status' } });
        const keyText = provider.hasKey
            ? `${STORAGE_LABEL[provider.keyStorage]}${provider.keyHint ? ` (…${provider.keyHint})` : ''}`
            : descriptor.requiresKey ? 'No key: add one to use it' : 'No key needed';
        const action = (label: string, onClick: () => void): HTMLButtonElement => {
            const button = el('button', { className: 'secondary-button', text: label, attrs: { type: 'button', 'data-action': label.toLowerCase() } });
            button.addEventListener('click', onClick);
            return button;
        };
        const test = action('Test', () => {
            test.disabled = true;
            result.hidden = false;
            result.dataset['state'] = 'pending';
            result.textContent = 'Connecting…';
            api.testProvider(provider.id).then((outcome) => {
                lastTests.set(provider.id, outcome.ok ? { ok: true, models: outcome.models.length } : { ok: false, error: outcome.error });
                result.dataset['state'] = outcome.ok ? 'ok' : 'error';
                result.textContent = outcome.ok
                    ? `Connected: ${outcome.models.length} model${outcome.models.length === 1 ? '' : 's'} available.`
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
                action('Edit', () => openForm(provider)),
                action('Remove', async () => {
                    if (!await askConfirm(`Remove ${provider.label} and delete its API key from this computer?`)) {
                        return;
                    }
                    api.removeProvider(provider.id).then(() => {
                        callbacks.onStatus(`Removed ${provider.label}.`);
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
        const action = (label: string, title: string, onClick: (button: HTMLButtonElement) => void, extra = ''): HTMLButtonElement => {
            const button = el('button', { className: `ui-button is-sm cn-action${extra}`, text: label, attrs: { type: 'button', title, 'data-action': label.toLowerCase() } });
            button.addEventListener('click', () => onClick(button));
            return button;
        };
        const test = action('Test', `List the models ${provider.label} offers with the stored key`, (button) => {
            button.disabled = true;
            button.textContent = 'Connecting…';
            api.testProvider(provider.id).then((outcome) => {
                lastTests.set(provider.id, outcome.ok ? { ok: true, models: outcome.models.length } : { ok: false, error: outcome.error });
                callbacks.onStatus(outcome.ok ? `${provider.label}: ${outcome.models.length} model${outcome.models.length === 1 ? '' : 's'} available.` : `${provider.label}: ${outcome.error}`);
            }, (error: unknown) => {
                lastTests.set(provider.id, { ok: false, error: String(error) });
            }).finally(() => {
                callbacks.onChanged();
                void refresh();
            });
        });
        const removeProvider = (): void => {
            void askConfirm(`Remove ${provider.label} and delete its API key from this computer?`).then((yes) => {
                if (!yes) {
                    return;
                }
                api.removeProvider(provider.id).then(() => {
                    lastTests.delete(provider.id);
                    callbacks.onStatus(`Removed ${provider.label}.`);
                    callbacks.onChanged();
                    return refresh();
                }, (error: unknown) => callbacks.onStatus(String(error)));
            });
        };
        // #708: Remove sits in the card's "More actions" menu, away from Test and Edit.
        const more = overflowButton(provider.label, () => [{ label: 'Remove...', testId: 'cn-menu-remove', run: removeProvider }]);
        const editSlot = el('div', { className: 'cn-card-form', attrs: { 'data-testid': 'cn-provider-edit' } });
        const card = connectorCardElement(providerCard(provider, lastTests.get(provider.id)), [test, action('Edit', `Change ${provider.label}'s name, endpoint or key`, () => openForm(provider, editSlot)), more]);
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
        const urlRow = el('div', { className: 'agents-field' }, [el('label', { text: 'Endpoint', attrs: { for: ids('agents-url') } }), baseUrl]);
        const error = el('p', { className: 'error small', attrs: { hidden: '', role: 'alert' } });
        const save = el('button', { className: 'primary-button', text: existing ? 'Save' : 'Add', attrs: { type: 'submit' } });
        const cancel = el('button', { className: 'secondary-button', text: 'Cancel', attrs: { type: 'button' } });

        const sync = (): void => {
            const descriptor = PROVIDER_DESCRIPTORS[kindSelect.value as ProviderKind];
            label.placeholder = descriptor.label;
            urlRow.hidden = !descriptor.editableBaseUrl;
            baseUrl.placeholder = descriptor.defaultBaseUrl;
            if (!baseUrl.value || !existing) {
                baseUrl.value = existing?.baseUrl ?? descriptor.defaultBaseUrl;
            }
            key.placeholder = existing?.hasKey ? 'Leave empty to keep the current key' : descriptor.requiresKey ? 'Paste your API key' : 'Optional';
            keyHelp.textContent = descriptor.keyHelp + (store && !store.available ? '. Kept in memory only: no keychain available.' : '. Encrypted with the system keychain.');
        };
        kindSelect.addEventListener('change', sync);
        sync();

        const form = el('form', { className: cards ? 'agents-form cn-form' : 'agents-form', attrs: { 'aria-label': existing ? `Edit ${existing.label}` : 'Add a provider' } }, [
            el('div', { className: 'agents-field' }, [el('label', { text: 'Provider', attrs: { for: ids('agents-kind') } }), kindSelect]),
            el('div', { className: 'agents-field' }, [el('label', { text: 'Name', attrs: { for: ids('agents-label') } }), label]),
            urlRow,
            el('div', { className: 'agents-field' }, [el('label', { text: 'API key', attrs: { for: ids('agents-key') } }), key, keyHelp]),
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
                error.textContent = `${descriptor.label} needs an API key.`;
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
                callbacks.onStatus(`Saved ${saved.label}.`);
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
