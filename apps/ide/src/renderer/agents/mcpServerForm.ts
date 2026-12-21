import type { AgentsApi, McpServerView, McpTransport } from '../../shared/agents.ts';
import { joinArgs, splitArgs } from '../../shared/argLine.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { envFromRows } from './mcpPanelModel.ts';
import { button, clearInvalid, errorText, field, ICON, input, markInvalid, switchInput } from './mcpUi.ts';

/**
 * #709 / #710: the "Add custom" and "Edit" form of an MCP server: name,
 * local command or remote URL, environment variables as name + masked value
 * rows (a stored value shows as "Stored", never its text), the bearer token
 * of a remote server. Saving goes through the main process, which confirms a
 * new or changed command line natively before anything runs.
 */

/** What a form can start from: a catalogue entry already filled in, or nothing. */
export interface ServerDraft {
    readonly name: string;
    readonly transport: McpTransport;
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    readonly env: Readonly<Record<string, string>>;
    readonly token?: string;
    readonly catalogId?: string;
}

export interface ServerFormOptions {
    readonly api: AgentsApi;
    readonly existing: McpServerView | null;
    readonly draft?: ServerDraft;
    onSaved(server: McpServerView): void;
    onCancel(): void;
}

let formCount = 0;

export function createServerForm(options: ServerFormOptions): HTMLElement {
    const { existing, draft } = options;
    const uid = `mcp-form-${++formCount}`;
    const id = (name: string): string => `${uid}-${name}`;
    const name = input(id('name'), { value: existing?.name ?? draft?.name ?? '', placeholder: t('mcp.form.namePlaceholder'), testId: 'mcp-name' });
    name.maxLength = 60;
    let transport: McpTransport = existing?.transport ?? draft?.transport ?? 'stdio';

    const segmented = el('div', { className: 'ui-segmented mcp-transport', attrs: { role: 'group', 'aria-label': t('mcp.form.connection'), 'data-testid': 'mcp-transport' } });
    const segment = (value: McpTransport, label: string): HTMLButtonElement => {
        const node = el('button', { text: label, attrs: { type: 'button', 'data-value': value } });
        node.addEventListener('click', () => {
            transport = value;
            sync();
        });
        return node;
    };
    segmented.append(segment('stdio', t('mcp.form.stdio')), segment('http', t('mcp.form.http')));

    const command = input(id('command'), { value: existing?.command ?? draft?.command ?? '', placeholder: 'npx', mono: true, testId: 'mcp-command' });
    const args = input(id('args'), { value: joinArgs(existing?.args ?? draft?.args ?? []), placeholder: '-y @modelcontextprotocol/server-filesystem /path/to/folder', mono: true, testId: 'mcp-args' });
    const url = input(id('url'), { type: 'url', value: existing?.url ?? draft?.url ?? '', placeholder: 'https://example.com/mcp', mono: true, testId: 'mcp-url' });
    const token = input(id('token'), { type: 'password', value: draft?.token ?? '', placeholder: existing?.hasToken ? t('mcp.form.tokenKeep') : t('mcp.form.tokenOptional'), testId: 'mcp-token' });

    // Environment variables: one row each, values masked.
    const stored = existing?.env.filter((item) => item.set).map((item) => item.name) ?? [];
    const envList = el('div', { className: 'mcp-env-list', attrs: { 'data-testid': 'mcp-env-rows' } });
    const envRows: { name: HTMLInputElement; value: HTMLInputElement; row: HTMLElement }[] = [];
    const addEnvRow = (envName = '', value = '', isStored = false): void => {
        const index = envRows.length;
        const nameInput = input(`${id('env-name')}-${index}`, { value: envName, placeholder: t('mcp.form.envName'), mono: true, label: t('mcp.form.envName') });
        const valueInput = input(`${id('env-value')}-${index}`, { type: 'password', value, placeholder: isStored ? t('mcp.form.envStored') : t('mcp.form.envValue'), mono: true, label: t('mcp.form.envValue') });
        const remove = button(t('mcp.form.envRemove', { name: envName || t('mcp.form.envName') }), { kind: 'ghost', small: true, iconOnly: true, icon: ICON.close });
        const row = el('div', { className: 'mcp-env-row', attrs: isStored ? { 'data-stored': 'true' } : {} }, [nameInput, valueInput, remove]);
        const entry = { name: nameInput, value: valueInput, row };
        remove.addEventListener('click', () => {
            envRows.splice(envRows.indexOf(entry), 1);
            row.remove();
        });
        envRows.push(entry);
        envList.append(row);
    };
    for (const item of existing?.env ?? []) {
        addEnvRow(item.name, '', item.set);
    }
    for (const [envName, value] of Object.entries(draft?.env ?? {})) {
        addEnvRow(envName, value);
    }
    const addEnv = button(t('mcp.form.envAdd'), { kind: 'ghost', small: true, icon: ICON.plus, action: 'add-env' });
    addEnv.addEventListener('click', () => {
        addEnvRow();
        envRows.at(-1)?.name.focus();
    });

    const enabled = switchInput(t('mcp.form.enabled'), existing?.enabled ?? true, 'mcp-enabled');
    const stdioRows = el('div', { className: 'mcp-form-group' }, [
        el('div', { className: 'mcp-form-row' }, [
            field(id('command'), t('mcp.form.command'), command),
            field(id('args'), t('mcp.form.args'), args),
        ]),
        el('p', { className: 'ui-field-hint mcp-form-note', text: t('mcp.form.argsHint') }),
        el('div', { className: 'ui-field mcp-field' }, [
            el('div', { className: 'mcp-field-label' }, [el('span', { className: 'ui-field-label', text: t('mcp.form.env') })]),
            envList,
            el('div', {}, [addEnv]),
            el('p', { className: 'ui-field-hint', text: t('mcp.form.envHint') }),
        ]),
    ]);
    const httpRows = el('div', { className: 'mcp-form-group' }, [
        field(id('url'), t('mcp.form.url'), url),
        field(id('token'), t('mcp.form.token'), token, t('mcp.form.tokenHint')),
    ]);
    const sync = (): void => {
        for (const node of segmented.querySelectorAll('button')) {
            node.setAttribute('aria-pressed', String(node.dataset['value'] === transport));
        }
        stdioRows.hidden = transport !== 'stdio';
        httpRows.hidden = transport !== 'http';
    };
    sync();

    const error = el('p', { className: 'mcp-form-error', attrs: { hidden: '', role: 'alert' } });
    const saveLabel = existing ? t('mcp.form.save') : t('mcp.form.add');
    const save = el('button', { className: 'ui-button is-primary', text: saveLabel, attrs: { type: 'submit', 'data-action': 'save-mcp-server' } });
    const cancel = button(t('mcp.form.cancel'), { action: 'cancel' });
    const form = el('form', { className: 'mcp-form', attrs: { 'aria-label': existing ? t('mcp.form.editTitle', { name: existing.name }) : t('mcp.form.addTitle'), 'data-testid': 'mcp-form' } }, [
        el('h4', { className: 'mcp-view-title', text: existing ? t('mcp.form.editTitle', { name: existing.name }) : t('mcp.form.addTitle') }),
        el('div', { className: 'mcp-form-row' }, [
            field(id('name'), t('mcp.form.name'), name),
            el('div', { className: 'ui-field mcp-field' }, [el('span', { className: 'ui-field-label', text: t('mcp.form.connection') }), segmented]),
        ]),
        stdioRows,
        httpRows,
        el('label', { className: 'mcp-switch-row' }, [enabled, el('span', { text: t('mcp.form.enabled') })]),
        error,
        el('div', { className: 'mcp-form-actions' }, [save, cancel]),
    ]);
    cancel.addEventListener('click', () => {
        token.value = '';
        options.onCancel();
    });
    const fail = (message: string): void => {
        error.hidden = false;
        error.textContent = message;
    };
    // #856: the fields a save needs are checked here, in the person's language, next to the field;
    // the main process still validates everything it is sent.
    const required: readonly { control: HTMLInputElement; when: () => boolean; message: () => string }[] = [
        { control: name, when: () => true, message: () => t('mcp.form.needName') },
        { control: command, when: () => transport === 'stdio', message: () => t('mcp.form.needCommand') },
        { control: url, when: () => transport === 'http', message: () => t('mcp.form.needUrl') },
    ];
    for (const item of required) {
        item.control.addEventListener('input', () => {
            if (item.control.value.trim()) {
                clearInvalid(item.control);
            }
        });
    }
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        error.hidden = true;
        const missing = required.filter((item) => {
            clearInvalid(item.control);
            return item.when() && !item.control.value.trim();
        });
        for (const item of missing) {
            markInvalid(item.control, item.message());
        }
        if (missing[0]) {
            missing[0].control.focus();
            return;
        }
        let env: Readonly<Record<string, string | null>> | undefined;
        if (transport === 'stdio') {
            const result = envFromRows(envRows.map((row) => ({ name: row.name.value, value: row.value.value })), stored);
            if (!result.ok) {
                fail(result.error === 'invalid' ? t('mcp.form.envInvalid', { name: result.name }) : t('mcp.form.envDuplicate', { name: result.name }));
                return;
            }
            env = result.env;
        }
        const typedToken = token.value.trim();
        save.disabled = true;
        save.textContent = t('mcp.form.connecting');
        const catalogId = existing?.catalogId ?? draft?.catalogId;
        options.api.saveMcpServer({
            name: name.value,
            transport,
            enabled: enabled.checked,
            ...(catalogId ? { catalogId } : {}),
            ...(transport === 'stdio'
                ? { command: command.value, args: splitArgs(args.value), ...(env ? { env } : {}) }
                : { url: url.value, ...(typedToken || !existing ? { token: typedToken } : {}) }),
        }, existing?.id).then((saved) => {
            token.value = '';
            for (const row of envRows) {
                row.value.value = '';
            }
            options.onSaved(saved);
        }, (failure: unknown) => fail(errorText(failure))).finally(() => {
            save.disabled = false;
            save.textContent = saveLabel;
        });
    });
    queueMicrotask(() => name.focus());
    return form;
}
