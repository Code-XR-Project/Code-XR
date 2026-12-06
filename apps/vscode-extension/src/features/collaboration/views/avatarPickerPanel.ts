import * as vscode from 'vscode';
import type { CollaborationProfileManager } from '../../../core/collaboration/collaborationProfileManager';
import { randomBytes } from 'crypto';
import { AVATAR_GALLERY } from '../../../core/collaboration/avatarGallery';
import { avatarPickerHtml, isAvatarPickMessage } from './avatarPickerPage';

let openPanel: vscode.WebviewPanel | undefined;

/**
 * #548: "Choose Avatar": the core's avatar gallery in a webview, the same
 * cards as the Code-XR IDE's Settings section. A pick saves the profile at
 * once; one panel at a time.
 */
export function showAvatarPickerPanel(manager: CollaborationProfileManager, onChanged: () => void): void {
    if (openPanel) {
        openPanel.reveal(vscode.ViewColumn.Active);
        return;
    }
    const panel = vscode.window.createWebviewPanel('codexrAvatarPicker', 'Choose Avatar', vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: [],
    });
    openPanel = panel;
    panel.webview.html = avatarPickerHtml(manager.getConfiguration().profile.avatarId, randomBytes(16).toString('hex'));
    const subscription = panel.webview.onDidReceiveMessage(async (message: unknown) => {
        if (!isAvatarPickMessage(message)) {
            return;
        }
        const current = manager.getConfiguration().profile;
        if (current.avatarId === message.avatarId) {
            return;
        }
        await manager.updateProfile({ ...current, avatarId: message.avatarId });
        onChanged();
        const card = AVATAR_GALLERY.find((each) => each.id === message.avatarId);
        void panel.webview.postMessage({ type: 'selected', avatarId: message.avatarId });
        vscode.window.setStatusBarMessage(`Code-XR avatar: ${card?.color === null ? 'Automatic' : card?.label ?? message.avatarId}`, 3000);
    });
    panel.onDidDispose(() => {
        subscription.dispose();
        openPanel = undefined;
    });
}
