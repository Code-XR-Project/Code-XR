/**
 * Network Utilities for Server Configuration
 * Provides network-related helper functions for server setup
 */

import * as os from 'os';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('NETWORK_UTILS');

export class NetworkUtils {
    
    /**
     * Get the local IP address for external device access
     * @returns string - Local IP address or fallback to localhost
     */
    static getLocalIPAddress(): string {
        const interfaces = os.networkInterfaces();
        
        // Look for non-internal IPv4 addresses
        for (const name of Object.keys(interfaces)) {
            if (interfaces[name]) {
                for (const iface of interfaces[name]!) {
                    // Skip internal (localhost) and IPv6 addresses
                    if (iface.family === 'IPv4' && !iface.internal) {
                        logger.debug(() => `SERVER: Found local IP address: ${iface.address} (${name})`);
                        return iface.address;
                    }
                }
            }
        }
        
        logger.warn('SERVER: Could not find local IP address, falling back to localhost');
        return 'localhost';
    }
    
    /**
     * Get the primary external URL for client connections
     * @param port - Server port
     * @param protocol - 'http' or 'https'
     * @returns string - Primary external URL
     */
    static getPrimaryExternalUrl(port: number, protocol: 'http' | 'https' = 'https'): string {
        const localIP = this.getLocalIPAddress();
        return `${protocol}://${localIP}:${port}`;
    }
    
    /**
     * Get the localhost URL for browser/panel access
     * @param port - Server port
     * @param protocol - 'http' or 'https'
     * @returns string - Localhost URL for local access
     */
    static getLocalhostUrl(port: number, protocol: 'http' | 'https' = 'https'): string {
        return `${protocol}://localhost:${port}`;
    }
}
