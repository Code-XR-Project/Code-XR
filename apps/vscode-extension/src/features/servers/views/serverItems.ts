import * as vscode from 'vscode';
import { ServerSettingsManager } from '../../../core/server/serverSettingsManager';
import { describeHttpMode, describeOpenMode } from './configurationItems';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('SERVERS');

/**
 * Server tree items for the Servers section
 */
export class ServerTreeItem extends vscode.TreeItem {
    constructor(
        label: string,
        collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly serverItemType: 'config-group' | 'config-option' | 'launch-option',
        command?: vscode.Command,
        iconPath?: vscode.ThemeIcon | vscode.Uri | { light: vscode.Uri; dark: vscode.Uri },
        tooltip?: string,
        description?: string,
        contextValue?: string
    ) {
        super(label, collapsibleState);
        this.command = command;
        this.iconPath = iconPath;
        this.tooltip = tooltip || label;
        this.description = description;
        this.contextValue = contextValue;
    }
}

/**
 * Factory for creating server-related tree items
 */
export class ServerItemFactory {
    /**
     * Create server configuration group item
     */
    static createConfigurationGroup(): ServerTreeItem {
        logger.debug('Creating Server Configuration group item');
        
        return new ServerTreeItem(
            'Server Configuration',
            vscode.TreeItemCollapsibleState.Collapsed,
            'config-group',
            undefined,
            new vscode.ThemeIcon('settings-gear'),
            'Configure server settings'
        );
    }
    
    /**
     * Create start server option item
     */
    static createStartServerOption(port: number, httpMode: string): ServerTreeItem {
        logger.debug(() => `Creating Start Local Server option for port ${port} (${httpMode})`);
        
        return new ServerTreeItem(
            'Start Local Server',
            vscode.TreeItemCollapsibleState.None,
            'launch-option',
            {
                command: 'codexr.server.launch',
                title: 'Start Local Server'
            },
            new vscode.ThemeIcon('play'),
            `Start server on port ${port} (${httpMode})`
        );
    }
    
    /** #1220: whether servers open to the local network, for who has their link. */
    private static localNetworkOption(open: boolean): ServerTreeItem {
        return new ServerTreeItem(
            `Local network: ${open ? 'Open with the link' : 'Closed'}`,
            vscode.TreeItemCollapsibleState.None,
            'config-option',
            {
                command: 'codexr.server.config.localNetwork',
                title: 'Open servers to the local network, or keep them on this computer',
            },
            new vscode.ThemeIcon(open ? 'broadcast' : 'circle-slash'),
            'Open: a headset, a phone or another computer of your network enters with the link or QR code of each server, and nobody without it.\nClosed: only this computer opens your servers.\nClick to change it, also for the servers that are running.',
        );
    }

    /**
     * Create configuration option items
     */
    static createConfigurationOptions(): ServerTreeItem[] {
        logger.debug('Creating server configuration option items');
        
        const settings = ServerSettingsManager.getInstance().getServerSettings();
        const { defaultPort, launch: { autoOpen }, localNetwork, remoteAccess } = settings;
        const httpMode = describeHttpMode(settings);
        const openMode = describeOpenMode(settings.launch.openMode);
        
        return [
            new ServerTreeItem(
                `HTTP Mode: ${httpMode}`,
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.httpMode',
                    title: 'Configure HTTP Mode'
                },
                new vscode.ThemeIcon(settings.mode === 'HTTP' ? 'unlock' : 'lock'),
                `Click to change server mode (currently: ${httpMode})`
            ),
            new ServerTreeItem(
                `Default Port: ${defaultPort}`,
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.port',
                    title: 'Configure Port'
                },
                new vscode.ThemeIcon('symbol-numeric'),
                `Click to change default port (currently: ${defaultPort})`
            ),
            new ServerTreeItem(
                `Auto-Open: ${autoOpen ? 'Enabled' : 'Disabled'}`,
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.autoOpen',
                    title: 'Toggle Auto-Open'
                },
                new vscode.ThemeIcon(autoOpen ? 'check' : 'x'),
                `Click to toggle auto-open (currently: ${autoOpen ? 'enabled' : 'disabled'})`
            ),
            new ServerTreeItem(
                `Open Mode: ${openMode}`,
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.openMode',
                    title: 'Configure Open Mode'
                },
                new vscode.ThemeIcon('window'),
                `Click to change open mode (currently: ${openMode})`
            ),
            this.localNetworkOption(localNetwork),
            new ServerTreeItem(
                `Internet link with every analysis: ${remoteAccess.enabled ? 'On' : 'Off'}`,
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.remoteAccess',
                    title: 'Configure the internet link with every analysis',
                },
                new vscode.ThemeIcon(remoteAccess.enabled ? 'globe' : 'circle-slash'),
                'On: every server you start opens a public Cloudflare link by itself.\nOff: nothing opens until you share a server from Active Servers.',
            ),
            new ServerTreeItem(
                'Reset to Default',
                vscode.TreeItemCollapsibleState.None,
                'config-option',
                {
                    command: 'codexr.server.config.resetToDefault',
                    title: 'Reset to Default Settings'
                },
                new vscode.ThemeIcon('refresh'),
                'Reset all server configuration to default values'
            )
        ];
    }
}
