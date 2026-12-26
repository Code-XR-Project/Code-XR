import type { CoreContext } from '../host/hostPaths';
import { MultiServerLauncher, type MultiServerLaunchResult } from './multiServerLauncher';

/**
 * Launch server with a specific HTML file
 * @param context - The host's core context
 * @param htmlFilePath - Path to HTML file to serve
 * @param customName - Optional custom display name for the server
 * @param sessionId - Optional analysis session ID to link server to analysis
 * @returns Promise<MultiServerLaunchResult>
 */
export async function launchServerWithFile(context: CoreContext, htmlFilePath: string, customName?: string, sessionId?: string): Promise<MultiServerLaunchResult> {
    const launcher = new MultiServerLauncher(context);
    const additionalMetadata = sessionId ? { sessionId } : undefined;
    return launcher.launchServer(htmlFilePath, customName, additionalMetadata);
}
