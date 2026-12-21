import type { AgentsApi, McpImportOutcome, McpImportPreview, McpImportPreviewEntry } from '../../shared/agents.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { problemText } from './mcpPanelModel.ts';
import { badge, button, errorText, ICON, status } from './mcpUi.ts';

/**
 * #709: "Import JSON". The person pastes the configuration they already use
 * (Claude Desktop, Cursor, VS Code's mcp.json...); the main process parses
 * it and returns a preview with names only (no env value or token ever comes
 * back); each importable server gets a checkbox, duplicates and what cannot
 * be imported say why. Importing confirms every local command in one native
 * dialog.
 */

export interface ImportViewOptions {
    readonly api: AgentsApi;
    onImported(outcome: McpImportOutcome): void;
    onCancel(): void;
}

const PREVIEW_DELAY_MS = 350;

/** Each import view gets its own id prefix, so two open panels never share a checkbox id. */
let views = 0;

export function createImportView(options: ImportViewOptions): HTMLElement {
    const prefix = `mcp-import-${++views}`;
    let rows = 0;
    const text = el('textarea', { className: 'ui-input mcp-import-text', attrs: { id: `${prefix}-json`, rows: '9', spellcheck: 'false', autocomplete: 'off', placeholder: t('mcp.import.placeholder'), 'aria-label': t('mcp.import.title'), 'data-testid': 'mcp-import-text' } });
    const summary = el('p', { className: 'mcp-muted mcp-small', attrs: { 'aria-live': 'polite' } });
    const list = el('ul', { className: 'mcp-import-list', attrs: { 'data-testid': 'mcp-import-preview' } });
    const error = el('p', { className: 'mcp-form-error', attrs: { hidden: '', role: 'alert' } });
    const importButton = button(t('mcp.import.nothing'), { kind: 'primary', icon: ICON.importJson, action: 'import-servers' });
    importButton.disabled = true;
    const cancel = button(t('mcp.form.cancel'), { action: 'cancel' });
    const checks = new Map<string, HTMLInputElement>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;

    const updateButton = (): void => {
        const count = [...checks.values()].filter((check) => check.checked).length;
        importButton.disabled = count === 0;
        importButton.querySelector('span')?.replaceChildren(count === 0 ? t('mcp.import.nothing') : t('mcp.import.importN', { count }));
    };

    const row = (entry: McpImportPreviewEntry): HTMLElement => {
        const errors = entry.problems.filter((problem) => problem.severity === 'error');
        const warnings = entry.problems.filter((problem) => problem.severity === 'warning' && problem.code !== 'duplicate');
        const checkId = `${prefix}-row-${++rows}`;
        const check = el('input', { attrs: { type: 'checkbox', id: checkId, 'data-key': entry.key } });
        check.checked = entry.importable;
        check.disabled = !entry.importable;
        if (entry.importable) {
            checks.set(entry.key, check);
        }
        check.addEventListener('change', updateButton);
        const state = entry.duplicateOf !== undefined
            ? status('idle', t('mcp.import.duplicate', { name: entry.duplicateOf }))
            : errors[0] ? status('crit', problemText(errors[0].code, errors[0].subject, errors[0].message)) : null;
        return el('li', { className: 'mcp-import-row', attrs: { 'data-importable': String(entry.importable), 'data-key': entry.key } }, [
            check,
            el('div', { className: 'mcp-import-body' }, [
                el('label', { className: 'mcp-import-title', attrs: { for: checkId } }, [
                    el('span', { className: 'mcp-card-name', text: entry.name }),
                    ...(entry.transport ? [badge(entry.transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.http'))] : []),
                    ...(!entry.enabled ? [badge(t('mcp.import.off'))] : []),
                ]),
                ...(entry.target ? [el('code', { className: 'mcp-target', text: entry.target, attrs: { title: entry.target } })] : []),
                ...(entry.envNames.length > 0 || entry.hasToken ? [el('p', { className: 'mcp-muted mcp-small' }, [
                    el('span', { text: [entry.envNames.length > 0 ? t('mcp.import.envNames', { names: entry.envNames.join(', ') }) : '', entry.hasToken ? t('mcp.import.token') : ''].filter(Boolean).join(' · ') }),
                ])] : []),
                ...(state ? [el('div', { className: 'mcp-small' }, [state])] : []),
                ...warnings.map((problem) => el('div', { className: 'mcp-small' }, [status('warn', problemText(problem.code, problem.subject, problem.message))])),
            ]),
        ]);
    };

    const show = (preview: McpImportPreview): void => {
        checks.clear();
        error.hidden = !preview.error;
        error.textContent = preview.error ?? '';
        list.replaceChildren(...preview.entries.map(row));
        summary.textContent = preview.entries.length === 0 ? '' : preview.entries.length === 1 ? t('mcp.import.foundOne') : t('mcp.import.found', { count: preview.entries.length });
        updateButton();
    };

    const runPreview = (): void => {
        clearTimeout(timer);
        const current = ++generation;
        if (!text.value.trim()) {
            show({ format: null, entries: [] });
            error.hidden = true;
            return;
        }
        options.api.previewMcpImport(text.value).then((preview) => {
            if (current === generation) {
                show(preview);
            }
        }, (failure: unknown) => {
            error.hidden = false;
            error.textContent = errorText(failure);
        });
    };
    text.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(runPreview, PREVIEW_DELAY_MS);
    });
    cancel.addEventListener('click', () => {
        clearTimeout(timer);
        text.value = '';
        options.onCancel();
    });
    importButton.addEventListener('click', () => {
        const keys = [...checks].filter(([, check]) => check.checked).map(([key]) => key);
        if (keys.length === 0) {
            return;
        }
        importButton.disabled = true;
        error.hidden = true;
        options.api.importMcpServers(text.value, keys).then((outcome) => {
            text.value = '';
            options.onImported(outcome);
        }, (failure: unknown) => {
            error.hidden = false;
            error.textContent = errorText(failure);
            updateButton();
        });
    });
    queueMicrotask(() => text.focus());
    return el('div', { className: 'mcp-import', attrs: { 'data-testid': 'mcp-import' } }, [
        el('h4', { className: 'mcp-view-title', text: t('mcp.import.title') }),
        el('p', { className: 'ui-field-hint', text: t('mcp.import.hint') }),
        text,
        summary,
        error,
        list,
        el('p', { className: 'mcp-note', text: t('mcp.import.secretsNote') }),
        el('div', { className: 'mcp-form-actions' }, [importButton, cancel]),
    ]);
}
