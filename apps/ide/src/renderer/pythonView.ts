import { t, type MessageKey } from '../shared/i18n/i18n.ts';
import type { CodeXRApi, PythonEnvStatus } from '../shared/api.ts';
import { el } from './dom.ts';

/**
 * The Python environment section of the Code-XR view (#15, #396). It only shows
 * what the main process reports and asks it to act: checking runs Python;
 * the IDE sets the environment up on its own at start-up (#154), and the Set
 * up and Repair buttons run the same set-up again.
 */

const LABELS: Record<PythonEnvStatus['state'], MessageKey> = {
    'missing-python': 'python.state.missing',
    'not-installed': 'python.state.notInstalled',
    installing: 'python.state.installing',
    ready: 'python.state.ready',
    broken: 'python.state.broken',
};

export interface PythonView {
    show(status: PythonEnvStatus): void;
}

export function createPythonView(
    container: HTMLElement,
    api: CodeXRApi['python'],
    callbacks: { onStatus(status: PythonEnvStatus): void; onError(message: string): void },
): PythonView {
    const badge = el('span', { className: 'env-badge', attrs: { 'data-testid': 'python-state' } });
    const message = el('p', { className: 'env-message', attrs: { 'data-testid': 'python-message' } });
    const detail = el('p', { className: 'env-detail muted small' });
    const progress = el('progress', { className: 'env-progress', attrs: { max: '100', 'aria-label': t('python.progress') } });
    const packages = el('div', { className: 'env-packages' });
    const location = el('p', { className: 'env-location muted small' });
    const actions = el('div', { className: 'env-actions' });
    // #396: `container` is the Python environment section of the Code-XR view, which draws its header.
    const section = el('div', { className: 'env-body', attrs: { 'aria-busy': 'false', 'data-testid': 'python-env' } }, [badge, message, progress, detail, packages, location, actions]);
    container.replaceChildren(section);
    message.textContent = t('python.checking');
    progress.hidden = true;

    let running = false;
    const run = (action: () => Promise<PythonEnvStatus>): void => {
        if (running) {
            return;
        }
        running = true;
        for (const button of actions.querySelectorAll('button')) { button.disabled = true; }
        action().then(show, (error: unknown) => callbacks.onError(String(error))).finally(() => {
            running = false;
            for (const button of actions.querySelectorAll('button')) { button.disabled = false; }
        });
    };

    const button = (label: string, onClick: () => void, primary = false): HTMLButtonElement => {
        const node = el('button', { className: primary ? 'primary-button' : 'secondary-button', text: label, attrs: { type: 'button', 'data-action': label } });
        node.addEventListener('click', onClick);
        return node;
    };

    function show(status: PythonEnvStatus): void {
        section.dataset['state'] = status.state;
        section.setAttribute('aria-busy', String(status.state === 'installing'));
        badge.textContent = t(LABELS[status.state]);
        badge.dataset['state'] = status.state;
        message.textContent = status.message;
        detail.textContent = status.detail ?? '';
        detail.hidden = !status.detail;
        progress.hidden = status.state !== 'installing';
        if (status.progress !== undefined) {
            progress.value = status.progress;
        } else {
            progress.removeAttribute('value'); // indeterminate
        }

        const explain = status.state === 'not-installed' || status.state === 'broken';
        packages.hidden = !explain;
        packages.replaceChildren(...(explain ? [
            el('p', { className: 'small', text: t('python.downloads') }),
            el('ul', { className: 'env-package-list' }, status.packages.map((pkg) => el('li', { className: 'small' }, [
                el('span', { className: 'env-package-name', text: `${pkg.name} ${pkg.version}` }),
                el('span', { className: 'muted', text: ` · ${pkg.purpose}` }),
            ]))),
        ] : []));
        location.textContent = status.venvPath ? t('python.location', { path: status.venvPath }) : '';
        location.hidden = !status.venvPath || status.state === 'missing-python';

        const check = (): void => run(() => api.status());
        const setUp = (): void => run(() => api.setUp());
        const remove = (): void => run(() => api.remove());
        switch (status.state) {
            case 'missing-python': actions.replaceChildren(button(t('python.checkAgain'), check, true)); break;
            case 'not-installed': actions.replaceChildren(button(t('python.setUp'), setUp, true), button(t('python.checkAgain'), check)); break;
            case 'installing': actions.replaceChildren(); break;
            case 'ready': actions.replaceChildren(button(t('python.checkAgain'), check), button(t('python.remove'), remove)); break;
            case 'broken': actions.replaceChildren(button(t('python.repair'), setUp, true), button(t('python.remove'), remove)); break;
        }
        callbacks.onStatus(status);
    }

    return { show };
}

/** The short status-bar text for a state. */
export function pythonStatusText(status: PythonEnvStatus): string {
    if (status.state === 'installing') {
        return status.progress !== undefined ? t('python.status.installingPercent', { percent: Math.round(status.progress) }) : t('python.status.installing');
    }
    return t('python.status', { state: t(LABELS[status.state]).toLowerCase() });
}
