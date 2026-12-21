import { t } from '../../shared/i18n/i18n.ts';
import type { AgentSessionsApi, AgentView, ChatSyncAgentView, ImportableSession, InstallDescription } from '../../shared/agentSession.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import { el } from '../dom.ts';
import { describeRows, importedWhen, isUpToDate, setupActions } from './agentSetupModel.ts';

/**
 * The actions of one agent (AF1, AF2 #267), shared by the Agents section of
 * the Chats view and the first-run guide (AF13 #278): sign in, check, and for
 * the presets Install, Update and Remove.
 *
 * Install and Update first read the registry (only now, because the person
 * pressed the button) and show inline what would be installed; the install
 * itself then asks again in a native dialog of the main process, which the
 * page cannot answer, and only that dialog starts the download.
 */

export interface AgentSetupDeps {
    readonly api: AgentSessionsApi;
    onStatus(message: string): void;
    /** #297: runs a terminal sign-in in a terminal of its own in the panel (`TerminalPanel.runTask`). */
    runInTerminal?(label: string, start: (cols: number, rows: number) => Promise<TerminalCreated>): Promise<number | null>;
    /** Reloads the agents (and probes them when asked). */
    refresh(probe: boolean): Promise<void>;
    /** One agent's new view, after a check. */
    replace(view: AgentView): void;
    /** #313: opens the local-model form on this local model. */
    editLocal?(agent: AgentView): void;
}

/** The buttons of an agent and, below them, the slot where an install description opens. */
export function agentActions(agent: AgentView, deps: AgentSetupDeps): HTMLElement {
    const buttons = el('span', { className: 'af-agent-actions' });
    const panel = el('div', { className: 'af-install', attrs: { hidden: '', 'data-testid': 'af-install' } });
    const button = (text: string, title: string, run: (self: HTMLButtonElement) => void, extra = ''): HTMLButtonElement => {
        const self = el('button', { className: `ui-button is-sm${extra}`, text, attrs: { type: 'button', title, 'data-action': text.toLowerCase() } });
        self.addEventListener('click', (event) => {
            event.stopPropagation();
            run(self);
        });
        buttons.append(self);
        return self;
    };

    for (const action of setupActions(agent)) {
        if (action === 'login') {
            for (const method of (agent.authMethods ?? []).slice(0, 3)) {
                button(method.name, method.description ?? method.name, () => {
                    if (method.type === 'api-key') {
                        // #297: the key is typed here and kept by the main process; the page never reads it back.
                        showKeyForm(panel, agent, method.id, method.name, deps);
                        return;
                    }
                    if (method.type === 'terminal' && deps.runInTerminal) {
                        // #297: the login program gets a terminal of its own in the panel, shown at once.
                        const label = `${agent.name}: ${method.name}`;
                        deps.runInTerminal(label, (cols, rows) => deps.api.login(agent.ref, method.id, cols, rows).then((opened) => {
                            if (!opened) {
                                throw new Error('The agent did not start a sign-in.');
                            }
                            return { ...opened.terminal, command: opened.command };
                        }))
                            .then((id) => {
                                if (id !== null) {
                                    deps.onStatus(`${agent.name}: follow the sign-in in the terminal. The agent is checked again when it ends.`);
                                }
                            })
                            .catch((error: unknown) => deps.onStatus(errorText(error)));
                        return;
                    }
                    deps.onStatus(`${agent.name}: signing in, follow the browser if it opens...`);
                    deps.api.login(agent.ref, method.id)
                        .then(() => {
                            deps.onStatus(`${agent.name}: signed in.`);
                            return deps.refresh(true);
                        })
                        .catch((error: unknown) => deps.onStatus(errorText(error)));
                });
            }
            if (agent.keySaved) {
                button('Forget key', `${agent.name} starts without the key you gave it`, (self) => {
                    self.disabled = true;
                    deps.api.forgetKey(agent.ref)
                        .then((view) => {
                            deps.onStatus(`${agent.name}: the key was forgotten.`);
                            deps.replace(view);
                        })
                        .catch((error: unknown) => {
                            self.disabled = false;
                            showError(panel, errorText(error));
                        });
                });
            }
        } else if (action === 'check') {
            button('Check', 'Start the agent once to see whether it is ready', (self) => {
                self.disabled = true;
                self.textContent = 'Checking...';
                deps.api.probeAgent(agent.ref)
                    .then((view) => deps.replace(view))
                    .catch((error: unknown) => {
                        deps.onStatus(errorText(error));
                        self.disabled = false;
                        self.textContent = 'Check';
                    });
            });
        } else if (action === 'import') {
            // #985: with sync on, the folder's chats are listed by themselves; Import chats only adds noise.
            if (!agent.chatSync?.enabled || agent.chatSync.verdict !== 'two-way') {
                button('Import chats', `Bring the chats ${agent.name} already has for this folder into the list`, (self) => {
                    self.disabled = true;
                    self.textContent = 'Looking...';
                    const reset = (): void => {
                        self.disabled = false;
                        self.textContent = 'Import chats';
                    };
                    deps.api.listImportable(agent.ref)
                        .then((found) => showImport(panel, agent, found, deps, reset))
                        .catch((error: unknown) => {
                            reset();
                            showError(panel, `Could not read ${agent.name}'s chats: ${errorText(error)}`);
                        });
                });
            }
            // #431: a Claude Code on the web session comes in with `claude --teleport`, then Import chats adds it.
            if (agent.preset === 'claude' && deps.runInTerminal) {
                button('Import from claude.ai', 'Bring a Claude Code on the web session (claude.ai/code) into this folder, with its branch', () => showImportFromWeb(panel, agent, deps));
            }
        } else if (action === 'install' || action === 'update') {
            const label = action === 'install' ? t('agent.install') : t('agent.update');
            button(label, action === 'install' ? t('agent.installTitle', { name: agent.name }) : t('agent.updateTitle', { name: agent.name }), (self) => {
                if (!agent.preset) {
                    return;
                }
                const presetId = agent.preset;
                self.disabled = true;
                self.textContent = 'Reading the registry...';
                deps.api.describeInstall(presetId)
                    .then((description) => showDescription(panel, description, deps, () => {
                        self.disabled = false;
                        self.textContent = label;
                    }))
                    .catch((error: unknown) => {
                        self.disabled = false;
                        self.textContent = label;
                        showError(panel, `Could not read what ${agent.name} would install: ${errorText(error)}`);
                    });
            }, action === 'install' ? ' af-install-button' : '');
        } else if (action === 'edit-local') {
            if (deps.editLocal) {
                button('Edit', `Change the server, model or key of ${agent.name}`, () => deps.editLocal?.(agent));
            }
        } else if (action === 'remove-local') {
            button('Remove', `Remove ${agent.name} from the agent list (the model stays on your server)`, (self) => {
                const id = agent.ref.startsWith('acp:local-') ? agent.ref.slice(4) : '';
                self.disabled = true;
                deps.api.removeLocalModel(id)
                    .then(() => {
                        deps.onStatus(`${agent.name} was removed from the list.`);
                        return deps.refresh(false);
                    })
                    .catch((error: unknown) => showError(panel, `Could not remove ${agent.name}: ${errorText(error)}`))
                    .finally(() => {
                        self.disabled = false;
                    });
            }, ' is-danger');
        } else if (action === 'remove') {
            button('Remove', `Remove ${agent.name} (${agent.installedVersion ?? ''}) from the IDE's folder`, (self) => {
                if (!agent.preset) {
                    return;
                }
                self.disabled = true;
                deps.api.uninstall(agent.preset)
                    .then((removed) => {
                        deps.onStatus(removed ? `${agent.name} was removed.` : 'Nothing was removed.');
                        return deps.refresh(false);
                    })
                    .catch((error: unknown) => showError(panel, `Could not remove ${agent.name}: ${errorText(error)}`))
                    .finally(() => {
                        self.disabled = false;
                    });
            }, ' is-danger');
        }
    }
    return el('div', { className: 'af-agent-setup' }, [buttons, ...(agent.chatSync && agent.availability !== 'missing' ? [chatSyncRow(agent, agent.chatSync, deps)] : []), panel]);
}

/**
 * #953: "Sync chats with <tool>". #985: on by default and asks nothing (it
 * is local and reversible); a tool that cannot list its chats says why
 * instead.
 */
function chatSyncRow(agent: AgentView, sync: ChatSyncAgentView, deps: AgentSetupDeps): HTMLElement {
    if (sync.verdict !== 'two-way') {
        return el('p', { className: 'muted af-sync-note', text: t('chatSync.oneWay', { tool: sync.tool }), attrs: { 'data-testid': 'af-chat-sync-note' } });
    }
    const label = t('chatSync.toggle', { tool: sync.tool });
    const input = el('input', { className: 'ui-switch', attrs: { type: 'checkbox', role: 'switch', 'aria-label': label, title: t('chatSync.toggleTitle', { tool: sync.tool }), 'data-testid': 'af-chat-sync' } });
    input.checked = sync.enabled;
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('change', () => {
        const on = input.checked;
        input.disabled = true;
        deps.api.setChatSync(agent.ref, on)
            .then((view) => {
                if (view === false) {
                    input.checked = !on;
                    return;
                }
                deps.onStatus(t(on ? 'chatSync.turnedOn' : 'chatSync.turnedOff', { tool: sync.tool }));
                deps.replace(view);
            })
            .catch((error: unknown) => {
                input.checked = !on;
                deps.onStatus(errorText(error));
            })
            .finally(() => {
                input.disabled = false;
            });
    });
    return el('div', { className: 'af-sync' }, [
        el('label', { className: 'af-sync-toggle', attrs: { title: t('chatSync.toggleTitle', { tool: sync.tool }) } }, [input, el('span', { text: label })]),
        ...(sync.enabled ? [el('p', { className: 'muted af-sync-note', text: t('chatSync.onNote', { tool: sync.tool, folder: sync.folder }), attrs: { 'data-testid': 'af-chat-sync-note' } })] : []),
    ]);
}

/** #297: an API-key login method: one password field, kept by the main process in the OS secret store. */
/** #431: asks for the claude.ai/code link, then runs `claude --teleport` in a terminal of the panel (main confirms natively first). */
function showImportFromWeb(panel: HTMLElement, agent: AgentView, deps: AgentSetupDeps): void {
    const input = el('input', { className: 'agents-input', attrs: { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://claude.ai/code/session_...', 'aria-label': 'claude.ai/code session link or id', 'data-testid': 'af-web-import-input' } });
    const go = el('button', { className: 'ui-button is-primary is-sm', text: 'Import', attrs: { type: 'submit', 'data-testid': 'af-web-import-confirm' } });
    const cancel = el('button', { className: 'ui-button is-sm', text: 'Cancel', attrs: { type: 'button' } });
    const close = (): void => {
        panel.hidden = true;
        panel.replaceChildren();
    };
    cancel.addEventListener('click', (event) => {
        event.stopPropagation();
        close();
    });
    const form = el('form', { className: 'af-key-form' }, [
        el('p', { className: 'af-install-title', text: `${agent.name}: import a chat from claude.ai` }),
        el('p', { className: 'muted af-install-note', text: 'Paste the link of a Claude Code on the web session of this repository. Claude Code copies its conversation and checks out its branch here; with Sync chats on, it then appears in the chats list by itself.' }),
        input,
        el('div', { className: 'af-install-actions' }, [go, cancel]),
    ]);
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const link = input.value.trim();
        const run = deps.runInTerminal;
        if (!link || !run) {
            return;
        }
        go.disabled = true;
        let declined = false;
        run(`${agent.name}: import from claude.ai`, (cols, rows) => deps.api.importFromWeb(agent.ref, link, cols, rows).then((opened) => {
            if (!opened) {
                declined = true;
                throw new Error('Import cancelled.');
            }
            return { ...opened.terminal, command: opened.command };
        }))
            .then(() => {
                deps.onStatus(`${agent.name}: follow the import in the terminal, then quit it: the chat appears in the list (press Import chats if Sync chats is off).`);
                close();
            })
            .catch((error: unknown) => {
                go.disabled = false;
                if (!declined) {
                    showError(panel, errorText(error));
                }
            });
    });
    panel.hidden = false;
    panel.replaceChildren(form);
    input.focus();
}

function showKeyForm(panel: HTMLElement, agent: AgentView, methodId: string, methodName: string, deps: AgentSetupDeps): void {
    const input = el('input', { className: 'agents-input', attrs: { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${methodName} for ${agent.name}`, 'data-testid': 'af-key-input' } });
    const go = el('button', { className: 'ui-button is-primary is-sm', text: 'Save and sign in', attrs: { type: 'submit', 'data-testid': 'af-key-confirm' } });
    const cancel = el('button', { className: 'ui-button is-sm', text: 'Cancel', attrs: { type: 'button' } });
    const close = (): void => {
        panel.hidden = true;
        panel.replaceChildren();
    };
    cancel.addEventListener('click', (event) => {
        event.stopPropagation();
        close();
    });
    const form = el('form', { className: 'af-key-form' }, [
        el('p', { className: 'af-install-title', text: `${agent.name}: ${methodName}` }),
        input,
        el('p', { className: 'muted af-install-note', text: `Kept encrypted by your operating system and given only to ${agent.name}, each time it starts. Forget it here at any time.` }),
        el('div', { className: 'af-install-actions' }, [go, cancel]),
    ]);
    form.addEventListener('click', (event) => event.stopPropagation());
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const value = input.value;
        if (!value.trim()) {
            input.focus();
            return;
        }
        go.disabled = true;
        cancel.disabled = true;
        go.textContent = 'Signing in...';
        deps.api.signInWithKey(agent.ref, methodId, value)
            .then((view) => {
                input.value = '';
                close();
                deps.onStatus(view.availability === 'ready' ? `${agent.name}: signed in with your key.` : `${agent.name}: ${view.detail ?? 'the key was saved.'}`);
                deps.replace(view);
            })
            .catch((error: unknown) => {
                input.value = '';
                showError(panel, errorText(error));
            });
    });
    panel.hidden = false;
    panel.replaceChildren(form);
    input.focus();
}

function showError(panel: HTMLElement, message: string): void {
    panel.hidden = false;
    panel.replaceChildren(el('p', { className: 'af-install-error', text: message, attrs: { role: 'alert' } }));
}

/** #298: the agent's earlier chats with a box each; the chosen ones are added to the list. */
function showImport(panel: HTMLElement, agent: AgentView, found: readonly ImportableSession[], deps: AgentSetupDeps, reset: () => void): void {
    const close = (): void => {
        panel.hidden = true;
        panel.replaceChildren();
        reset();
    };
    const cancel = el('button', { className: 'ui-button is-sm', text: found.length ? 'Cancel' : 'Close', attrs: { type: 'button' } });
    cancel.addEventListener('click', (event) => {
        event.stopPropagation();
        close();
    });
    panel.hidden = false;
    if (found.length === 0) {
        panel.replaceChildren(
            el('p', { className: 'muted af-install-note', text: `${agent.name} has no other chats for this folder.` }),
            el('div', { className: 'af-install-actions' }, [cancel]),
        );
        return;
    }
    const boxes = found.map((session) => {
        const box = el('input', { attrs: { type: 'checkbox', checked: '', 'data-id': session.agentSessionId } });
        const when = importedWhen(session.updatedAt);
        return { session, box, row: el('label', { className: 'af-import-row' }, [box, el('span', { className: 'af-import-title', text: session.title }), ...(when ? [el('span', { className: 'muted af-import-when', text: when })] : [])]) };
    });
    const go = el('button', { className: 'ui-button is-primary is-sm', text: `Import ${found.length}`, attrs: { type: 'button', 'data-testid': 'af-import-confirm' } });
    const count = (): void => {
        const chosen = boxes.filter((entry) => entry.box.checked).length;
        go.textContent = `Import ${chosen}`;
        go.disabled = chosen === 0;
    };
    for (const entry of boxes) {
        entry.box.addEventListener('change', count);
    }
    go.addEventListener('click', (event) => {
        event.stopPropagation();
        go.disabled = true;
        cancel.disabled = true;
        const chosen = boxes.filter((entry) => entry.box.checked).map((entry) => entry.session);
        deps.api.importSessions(agent.ref, chosen)
            .then((added) => {
                deps.onStatus(added === 1 ? `1 chat of ${agent.name} imported. Its messages load when you open it.` : `${added} chats of ${agent.name} imported. Their messages load when you open them.`);
                close();
            })
            .catch((error: unknown) => {
                reset();
                showError(panel, `Could not import: ${errorText(error)}`);
            });
    });
    panel.replaceChildren(
        el('p', { className: 'af-install-title', text: `${agent.name}: chats for this folder` }),
        el('div', { className: 'af-import-list', attrs: { 'data-testid': 'af-import-list' } }, boxes.map((entry) => entry.row)),
        el('p', { className: 'muted af-install-note', text: `${agent.name} reads them from its own history; they stay there too.` }),
        el('div', { className: 'af-install-actions' }, [go, cancel]),
    );
}

function showDescription(panel: HTMLElement, description: InstallDescription, deps: AgentSetupDeps, reset: () => void): void {
    const upToDate = isUpToDate(description);
    const list = el('dl', { className: 'af-install-list' }, describeRows(description).flatMap(([term, value]) => [el('dt', { text: term }), el('dd', { text: value })]));
    const go = el('button', { className: 'ui-button is-primary is-sm', text: description.installedVersion ? `Update to ${description.version}...` : 'Install...', attrs: { type: 'button', 'data-testid': 'af-install-confirm', title: 'Code-XR IDE asks you to confirm in a dialog before downloading anything' } });
    go.disabled = upToDate;
    const cancel = el('button', { className: 'ui-button is-sm', text: upToDate ? 'Close' : 'Cancel', attrs: { type: 'button' } });
    const note = el('p', { className: 'muted af-install-note', text: upToDate
        ? `${description.agentName} ${description.version} is the latest version.`
        : 'Installed into the IDE\'s own folder with your npm, nothing global. You confirm once more before the download starts.' });
    const close = (): void => {
        panel.hidden = true;
        panel.replaceChildren();
        reset();
    };
    cancel.addEventListener('click', (event) => {
        event.stopPropagation();
        close();
    });
    go.addEventListener('click', (event) => {
        event.stopPropagation();
        go.disabled = true;
        cancel.disabled = true;
        go.textContent = 'Waiting for your confirmation...';
        deps.api.install(description.presetId)
            .then((installed) => {
                deps.onStatus(installed ? `${description.agentName} ${description.version} is installed.` : 'The install was cancelled; nothing was downloaded.');
                close();
                return installed ? deps.refresh(true) : undefined;
            })
            .catch((error: unknown) => {
                reset();
                showError(panel, `${description.agentName} was not installed: ${errorText(error)}`);
            });
    });
    panel.hidden = false;
    panel.replaceChildren(
        el('p', { className: 'af-install-title', text: description.installedVersion ? `Update ${description.agentName} (${description.installedVersion} installed)` : `Install ${description.agentName}` }),
        list,
        note,
        el('div', { className: 'af-install-actions' }, [go, cancel]),
    );
}

export function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
