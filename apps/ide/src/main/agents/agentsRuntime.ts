import { app, BrowserWindow, dialog, type MessageBoxOptions } from '../host/desktop.ts';
import os from 'node:os';
import path from 'node:path';
import { JsonKeyValueStore } from '../core/jsonStore.ts';
import { AgentChat } from './agentChat.ts';
import { AgentProfiles } from './agentProfiles.ts';
import { ChatSessions } from './chatSessions.ts';
import { safeStorageCipher } from './safeStorageCipher.ts';
import { KeyVault } from './keyVault.ts';
import { AgentMcpSelection } from './mcp/agentMcpSelection.ts';
import { McpRegistry, type CommandToConfirm } from './mcp/mcpRegistry.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { terminalEnvironment } from '../terminal/terminalService.ts';
import { ProviderRegistry } from './providerRegistry.ts';
import type { CommandRunner } from './tools/commandTool.ts';
import { ToolCatalog } from './tools/toolCatalog.ts';
import { UsageLedger } from './usageLedger.ts';

export interface AgentServices {
    readonly providers: ProviderRegistry;
    readonly profiles: AgentProfiles;
    readonly sessions: ChatSessions;
    readonly chat: AgentChat;
    readonly tools: ToolCatalog;
    readonly mcp: McpRegistry;
    /** #824: the MCP servers each coding agent gets in its chats. */
    readonly mcpSelection: AgentMcpSelection;
    readonly usage: UsageLedger;
}

/**
 * Builds the agent hub's services. Nothing here touches the network: a
 * provider is only called when the person tests it or chats with it. The
 * smoke run uses a throwaway folder so it never reads or writes real keys.
 */
export function startAgents(options: { readonly isSmoke: boolean; readonly commandRunner: CommandRunner | null }): AgentServices {
    const dir = options.isSmoke
        ? path.join(os.tmpdir(), `codexr-ide-smoke-agents-${process.pid}`)
        : path.join(app.getPath('userData'), 'agents');
    const store = new JsonKeyValueStore(path.join(dir, 'providers.json'));
    const vault = new KeyVault(path.join(dir, 'keys.json'), safeStorageCipher());
    const providers = new ProviderRegistry(store, vault);
    const profiles = new AgentProfiles(new JsonKeyValueStore(path.join(dir, 'agents.json')));
    const sessions = new ChatSessions(path.join(dir, 'sessions'));
    const tools = ToolCatalog.standard(options.commandRunner);
    const mcp = new McpRegistry({
        store: new JsonKeyValueStore(path.join(dir, 'mcp.json')),
        vault,
        cwd: os.homedir(),
        env: terminalEnvironment(process.env),
        confirmCommands: options.isSmoke ? () => Promise.resolve(false) : confirmCommands,
    });
    tools.addSource(() => mcp.tools());
    const usage = new UsageLedger(new JsonKeyValueStore(path.join(dir, 'usage.json')));
    const mcpSelection = new AgentMcpSelection(new JsonKeyValueStore(path.join(dir, 'agent-mcp.json')));
    return { providers, profiles, sessions, tools, mcp, mcpSelection, usage, chat: new AgentChat(providers, profiles, sessions, tools, usage) };
}

/**
 * A native dialog, outside the renderer's reach: a local MCP server runs with
 * the person's permissions. One dialog for one server or for a whole import
 * (#709); it shows each exact command line and the names of its environment
 * variables (#710), never their values.
 */
async function confirmCommands(servers: readonly CommandToConfirm[]): Promise<boolean> {
    const first = servers[0];
    if (!first) {
        return true;
    }
    const commands = servers.map((server) => {
        const env = server.envNames.length > 0 ? `\n  ${t('mcp.confirm.env', { names: server.envNames.join(', ') })}` : '';
        return `${servers.length > 1 ? `${server.name}:\n  ` : ''}${server.commandLine}${env}`;
    }).join('\n\n');
    const options: MessageBoxOptions = {
        type: 'warning',
        buttons: [servers.length > 1 ? t('mcp.confirm.allowMany') : t('mcp.confirm.allowOne'), t('mcp.confirm.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: t('mcp.confirm.title'),
        message: servers.length > 1 ? t('mcp.confirm.messageMany', { count: servers.length }) : t('mcp.confirm.messageOne', { name: first.name }),
        detail: t('mcp.confirm.detail', { commands }),
    };
    const parent = BrowserWindow.getFocusedWindow();
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return response === 0;
}
