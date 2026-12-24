import * as vscode from 'vscode';
import { getLogger } from '../logging/sink';

const logger = getLogger('ACTIVE_SERVER_PANEL');

/**
 * Panel Manager Service
 * Manages WebviewPanel instances for servers launched in lateral panel mode
 */
export class PanelManager {
    private static instance: PanelManager;
    private panels: Map<string, vscode.WebviewPanel> = new Map();

    private constructor() {
        logger.debug('Panel manager initialized');
    }

    /**
     * Get singleton instance
     */
    public static getInstance(): PanelManager {
        if (!PanelManager.instance) {
            PanelManager.instance = new PanelManager();
        }
        return PanelManager.instance;
    }

    /**
     * Register a panel for a server
     * @param serverId - Server ID
     * @param panel - WebviewPanel instance
     */
    public registerPanel(serverId: string, panel: vscode.WebviewPanel): void {
        logger.debug(() => `Registering panel for server ${serverId}`);
        
        // Remove any existing panel for this server first
        this.removePanel(serverId);
        
        // Register the new panel
        this.panels.set(serverId, panel);
        
        // Set up disposal listener to auto-cleanup
        panel.onDidDispose(() => {
            logger.debug(() => `Panel for server ${serverId} was disposed by user`);
            this.panels.delete(serverId);
        });
        
        logger.debug(() => `Panel registered for server ${serverId}, total panels: ${this.panels.size}`);
    }

    /**
     * Remove and dispose a panel for a server
     * @param serverId - Server ID
     * @returns true if panel was found and disposed, false otherwise
     */
    public removePanel(serverId: string): boolean {
        const panel = this.panels.get(serverId);
        if (panel) {
            logger.debug(() => `Disposing panel for server ${serverId}`);
            try {
                panel.dispose();
                this.panels.delete(serverId);
                logger.debug(() => `Panel for server ${serverId} disposed successfully`);
                return true;
            } catch (error) {
                logger.warn(`Error disposing panel for server ${serverId}:`, error);
                // Still remove from map even if disposal failed
                this.panels.delete(serverId);
                return false;
            }
        }
        return false;
    }

    /**
     * Remove panels for multiple servers
     * @param serverIds - Array of server IDs
     * @returns number of panels that were disposed
     */
    public removePanelsForServers(serverIds: string[]): number {
        logger.debug(() => `Disposing panels for ${serverIds.length} servers`);
        
        let disposedCount = 0;
        
        for (const serverId of serverIds) {
            if (this.removePanel(serverId)) {
                disposedCount++;
            }
        }
        
        logger.debug(() => `Disposed ${disposedCount}/${serverIds.length} requested panels`);
        return disposedCount;
    }
}

/**
 * Get global panel manager instance
 */
export function getPanelManager(): PanelManager {
    return PanelManager.getInstance();
}
