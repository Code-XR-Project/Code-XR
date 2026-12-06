import { MAX_DISPLAY_NAME, MAX_PORT, MIN_PORT, type CodeXrSettings, type CodeXrSettingsPatch, type CodeXrViewApi } from '../../shared/codexr.ts';
import { el } from '../dom.ts';
import { ipcErrorMessage } from '../sceneHeaderModel.ts';
import type { CodeXrSection } from './codexrView.ts';

/**
 * #400 (CI8): the Settings section of the Code-XR view: the name and avatar
 * guests see, the port the next analysis asks for, whether scenes may be
 * shared beyond this computer, and a reset. A field saves when it changes;
 * the main process checks every value and answers with what it stored.
 */
export function createSettingsSection(
    section: CodeXrSection,
    api: CodeXrViewApi,
    hooks: { onStatus(message: string): void; onError(message: string): void; confirm(message: string): Promise<boolean> },
): void {
    const name = el('input', {
        className: 'settings-input',
        attrs: { id: 'codexr-display-name', type: 'text', maxlength: String(MAX_DISPLAY_NAME), placeholder: 'Anonymous (a random name)', autocomplete: 'off', spellcheck: 'false', 'data-testid': 'codexr-display-name' },
    });
    const swatch = el('span', { className: 'codexr-avatar codexr-swatch', attrs: { 'aria-hidden': 'true' } });
    const avatar = el('select', { className: 'settings-select', attrs: { id: 'codexr-avatar', 'data-testid': 'codexr-avatar' } });
    const port = el('input', {
        className: 'settings-input codexr-port',
        attrs: { id: 'codexr-port', type: 'number', min: String(MIN_PORT), max: String(MAX_PORT), step: '1', 'data-testid': 'codexr-port' },
    });
    const crossNetwork = el('input', { attrs: { id: 'codexr-cross-network', type: 'checkbox', 'data-testid': 'codexr-cross-network' } });
    const reset = el('button', { className: 'secondary-button', text: 'Reset to defaults', attrs: { type: 'button', 'data-testid': 'codexr-settings-reset' } });

    const field = (label: string, control: HTMLElement, help: string, forId: string): HTMLElement => el('div', { className: 'codexr-field' }, [
        el('label', { className: 'codexr-field-label', text: label, attrs: { for: forId } }),
        control,
        el('p', { className: 'muted small codexr-field-help', text: help }),
    ]);
    section.body.replaceChildren(el('div', { className: 'env-body codexr-settings' }, [
        field('Display name', name, 'What guests see in the scene. Empty: a random name each session.', 'codexr-display-name'),
        field('Avatar', el('div', { className: 'codexr-inline' }, [swatch, avatar]), 'Your colour in the room. Automatic picks one nobody else is using.', 'codexr-avatar'),
        field('Default port', port, 'The port the next analysis server asks for; a busy port moves to the next free one.', 'codexr-port'),
        el('div', { className: 'codexr-field' }, [
            el('label', { className: 'checkbox-row small', attrs: { for: 'codexr-cross-network' } }, [crossNetwork, el('span', { text: 'Cross-network connections' })]),
            el('p', { className: 'muted small codexr-field-help', text: 'Allows sharing a scene beyond this computer through a Cloudflare quick tunnel. Turning it off stops every share and revokes remote sessions.' }),
        ]),
        el('div', { className: 'env-actions' }, [reset]),
    ]));

    let current: CodeXrSettings | null = null;

    function show(settings: CodeXrSettings): void {
        current = settings;
        if (document.activeElement !== name) {
            name.value = settings.displayName;
        }
        avatar.replaceChildren(...settings.avatars.map((choice) => el('option', { text: choice.label, attrs: { value: choice.id } })));
        avatar.value = settings.avatarId;
        const color = settings.avatars.find((choice) => choice.id === settings.avatarId)?.color ?? null;
        swatch.classList.toggle('is-auto', color === null);
        if (color) {
            // A colour from the core's fixed palette, never text from a page.
            swatch.style.setProperty('--avatar', color);
        } else {
            swatch.style.removeProperty('--avatar');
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
            save({ displayName: name.value }, name.value.trim() === '' ? 'Guests now see a random name.' : `Guests now see you as ${name.value.trim()}.`);
        }
    });
    name.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            name.blur();
        }
    });
    avatar.addEventListener('change', () => save({ avatarId: avatar.value }, 'Avatar saved.'));
    port.addEventListener('change', () => {
        const value = Number(port.value);
        if (current && value !== current.defaultPort) {
            save({ defaultPort: value }, `The next analysis server asks for port ${value}.`);
        }
    });
    crossNetwork.addEventListener('change', () => save({ crossNetwork: crossNetwork.checked }, crossNetwork.checked ? 'Cross-network connections are on.' : 'Cross-network connections are off; every share stopped.'));
    reset.addEventListener('click', async () => {
        if (!await hooks.confirm('Reset the Code-XR settings to their defaults?\n\nThe display name, avatar, default port and cross-network connections go back to their defaults.')) {
            return;
        }
        api.resetSettings().then((settings) => {
            name.value = settings.displayName;
            port.value = String(settings.defaultPort);
            show(settings);
            hooks.onStatus('Code-XR settings reset.');
        }, (reason: unknown) => hooks.onError(ipcErrorMessage(reason)));
    });

    api.onDidChangeSettings(show);
    api.settings().then(show, (reason: unknown) => hooks.onError(`Could not read the Code-XR settings: ${ipcErrorMessage(reason)}`));
}
