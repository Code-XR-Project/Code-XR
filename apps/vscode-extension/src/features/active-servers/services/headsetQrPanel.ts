import * as vscode from 'vscode';
import { currentLanLink } from '../../../core/server/lanLinks';
import type { ActiveServer } from '../../../core/server/registry/activeServerModel';
import { headsetPageHtml, headsetTarget } from './headsetPage';

/**
 * #19: "Open on a Headset" for a server in ACTIVE SERVERS: a webview with
 * the address a standalone headset opens and its QR code, the same code the
 * Code-XR IDE shows in its scene header (core/xr/headsetQr.ts).
 */
export async function showHeadsetQrPanel(server: ActiveServer): Promise<void> {
    // The computer may have changed network since.
    await currentLanLink(server.id);
    const label = server.customName || `the server on port ${server.port}`;
    const panel = vscode.window.createWebviewPanel('codexrHeadsetQr', 'Open on a Headset', vscode.ViewColumn.Active, {
        enableScripts: false,
        localResourceRoots: [],
    });
    panel.webview.html = headsetPageHtml(headsetTarget(server), label, panel.webview.cspSource);
}
