import * as fs from 'fs';
import * as os from 'os';
import * as vscode from 'vscode';
import { CLI_AGENTS, detectCliAgent, nextStep, type CliAgentDetection, type CliAgentSpec } from '../../../../../../packages/connectors/src/cliAgents.js';
import { agentStatus, summarize, summaryText, type ConnectorStatus, type StatusWord } from '../../../../../../packages/connectors/src/connectorStatus.js';
import { mcpApiOf } from './codexrMcpProvider';

/**
 * #782: the connection state the Code-XR IDE's Connectors page shows (#708),
 * for the extension's AI AGENTS view: whether Claude Code, Codex and Gemini
 * CLI are installed and show evidence of a sign-in, and whether VS Code's
 * chat can see the Code-XR MCP server. The rules (status, summary, the CLI
 * detection) are packages/connectors, shared with the IDE; this is the VS
 * Code adapter.
 *
 * Read-only on purpose: nothing here is run, downloaded or sent. A command
 * is looked up on PATH, a credentials file is checked for existence (never
 * opened), a key variable for presence (never read). The only action is to
 * open the vendor's own install or sign-in command in a terminal, after the
 * person confirms it in a modal; the extension stores no key.
 */

/** The words of the shared status keys, as the extension shows them. */
export const STATUS_WORDS: Readonly<Record<StatusWord, string>> = {
    ready: 'Signed in',
    signedOut: 'Not signed in',
    failed: 'Failed',
    checking: 'Checking...',
    installed: 'Installed',
    available: 'Available',
    notInstalled: 'Not installed',
    notFound: 'Not found',
    unavailable: 'Unavailable',
    connected: 'Connected',
    keyStored: 'Key stored',
    noKey: 'No key',
    noKeyNeeded: 'No key needed',
    off: 'Off',
    connecting: 'Connecting...',
    notConnected: 'Not connected',
};

export interface AgentConnector {
    readonly spec: CliAgentSpec;
    readonly detection: CliAgentDetection;
    readonly status: ConnectorStatus;
    readonly word: string;
    /** What the row offers: the vendor's install or sign-in command, or nothing. */
    readonly step: { readonly kind: 'install' | 'login'; readonly command: string } | null;
}

export interface McpConnector {
    /** True when this VS Code can list MCP servers from extensions (1.101+). */
    readonly available: boolean;
    readonly word: string;
}

export interface ConnectorsReport {
    readonly agents: readonly AgentConnector[];
    readonly mcp: McpConnector;
    /** "2 connected · 1 needs attention". */
    readonly summary: string;
}

export interface ConnectorsEnvironment {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly platform: string;
    readonly home: string;
    isExecutable(file: string): Promise<boolean>;
    exists(file: string): Promise<boolean>;
    /** The `vscode` namespace, for the MCP API's feature detection. */
    readonly api: unknown;
}

export function machineEnvironment(): ConnectorsEnvironment {
    return {
        env: process.env,
        platform: process.platform,
        home: os.homedir(),
        isExecutable: async (file) => {
            try {
                const stat = await fs.promises.stat(file);
                if (!stat.isFile()) {
                    return false;
                }
                if (process.platform !== 'win32') {
                    await fs.promises.access(file, fs.constants.X_OK);
                }
                return true;
            } catch {
                return false;
            }
        },
        exists: async (file) => {
            try {
                await fs.promises.access(file, fs.constants.F_OK);
                return true;
            } catch {
                return false;
            }
        },
        api: vscode,
    };
}

export const SUMMARY_WORDS = {
    connected: (count: number): string => `${count} connected`,
    attention: (count: number): string => (count === 1 ? '1 needs attention' : `${count} need attention`),
    none: 'Nothing connected yet',
};

/** Every CLI agent and the MCP server, detected now. */
export async function detectConnectors(environment: ConnectorsEnvironment = machineEnvironment()): Promise<ConnectorsReport> {
    const agents = await Promise.all(CLI_AGENTS.map(async (spec): Promise<AgentConnector> => {
        const detection = await detectCliAgent(spec, environment);
        const status = agentStatus({ availability: detection.availability, preset: spec.id });
        return { spec, detection, status, word: STATUS_WORDS[status.word], step: nextStep(spec, detection.availability) };
    }));
    const available = mcpApiOf(environment.api) !== null;
    const mcp: McpConnector = { available, word: available ? 'Available to VS Code chat' : 'Needs VS Code 1.101 or later' };
    const summary = summaryText(summarize([...agents.map((agent) => agent.status.health), available ? 'connected' : 'idle']), SUMMARY_WORDS);
    return { agents, mcp, summary };
}

/** The tooltip of an agent row: what was found, and on what evidence. */
export function agentTooltip(agent: AgentConnector): string {
    const { spec, detection } = agent;
    if (detection.availability === 'missing') {
        return `${spec.name} (${spec.vendor}) is not on PATH. Click to install it with the vendor's command: ${spec.installCommand}`;
    }
    const where = `${spec.name} found at ${detection.path ?? spec.command}.`;
    switch (detection.signIn) {
        case 'env':
            return `${where} ${detection.evidence ?? 'A key variable'} is set, so it can sign in with it. Nothing was read or sent.`;
        case 'file':
            return `${where} Its sign-in file exists (${detection.evidence ?? ''}); it is not read, so an expired sign-in still shows here.`;
        case 'unknown':
            return `${where} Its sign-in is kept where Code-XR cannot see it (the system keychain). Click to sign in with: ${spec.loginCommand}`;
        default:
            return `${where} No sign-in found (no credentials file, no key variable). Click to sign in with: ${spec.loginCommand}`;
    }
}

// ---- Changes --------------------------------------------------------------

const changed = new vscode.EventEmitter<void>();
/** Fires when the rows should be detected again (Check again, or a setup terminal closed). */
export const onDidChangeConnectors: vscode.Event<void> = changed.event;
export function connectorsChanged(): void {
    changed.fire();
}

// ---- The one action: the vendor's command in a terminal, after consent ------

export interface SetUpDeps {
    confirm(message: string, detail: string, action: string): Promise<boolean>;
    runInTerminal(name: string, command: string): void;
}

const vscodeSetUpDeps: SetUpDeps = {
    confirm: async (message, detail, action) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action,
    runInTerminal: (name, command) => {
        const terminal = vscode.window.createTerminal({ name });
        terminal.show();
        terminal.sendText(command, true);
    },
};

/** The confirmation text of a step: the exact command, and what it does. */
export function setUpQuestion(spec: CliAgentSpec, step: { readonly kind: 'install' | 'login'; readonly command: string }): { message: string; detail: string; action: string } {
    if (step.kind === 'install') {
        return {
            message: `Install ${spec.name} in a terminal?`,
            detail: `Code-XR opens a terminal and runs ${spec.vendor}'s documented install command:\n\n${step.command}\n\nIt downloads ${spec.packageName} from the npm registry with your npm, globally. Nothing runs until you confirm.`,
            action: 'Open Terminal and Install',
        };
    }
    return {
        message: `Sign in to ${spec.name} in a terminal?`,
        detail: `Code-XR opens a terminal and runs:\n\n${step.command}\n\n${spec.name} asks how to sign in (your ${spec.vendor} account or an API key) and keeps the result itself; Code-XR never sees or stores it.`,
        action: 'Open Terminal and Sign In',
    };
}

/** "Set up" a CLI agent by id: confirm, then the vendor's command in a terminal. False when nothing ran. */
export async function setUpAgent(id: unknown, deps: SetUpDeps = vscodeSetUpDeps, environment?: ConnectorsEnvironment): Promise<boolean> {
    const spec = CLI_AGENTS.find((candidate) => candidate.id === id);
    if (!spec) {
        return false;
    }
    const detection = await detectCliAgent(spec, environment ?? machineEnvironment());
    const step = nextStep(spec, detection.availability);
    if (!step) {
        void vscode.window.showInformationMessage(`${spec.name} is installed and shows a sign-in. Run "${spec.loginCommand}" in a terminal to sign in again.`);
        return false;
    }
    const question = setUpQuestion(spec, step);
    if (!await deps.confirm(question.message, question.detail, question.action)) {
        return false;
    }
    deps.runInTerminal(`Code-XR: ${step.kind === 'install' ? 'Install' : 'Sign in to'} ${spec.name}`, step.command);
    return true;
}
