import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { SceneSaveFile } from '../../shared/sceneBridge.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #1128: a file the scene made (an Agent Flow video or replay,
 * `CodeXRHostBridge.saveFile`). The scene view is a system webview without a
 * download manager, so the IDE asks where to put it in the OS's own save
 * dialog and writes it there. Nothing is written without that answer, and
 * nothing leaves the computer.
 */
export interface SceneSaveDeps {
    showSaveDialog(options: { title: string; defaultPath: string; filters: Array<{ name: string; extensions: string[] }>; properties: Array<'createDirectory' | 'showOverwriteConfirmation'> }): Promise<{ canceled: boolean; filePath?: string }>;
    writeFile(filePath: string, bytes: Uint8Array): Promise<void>;
    /** The folder the dialog starts in. */
    defaultFolder(): string;
}

export type SceneSaveResult = { readonly status: 'saved'; readonly filePath: string } | { readonly status: 'canceled' } | { readonly status: 'failed'; readonly message: string };

export async function saveSceneFile(file: SceneSaveFile, deps: SceneSaveDeps): Promise<SceneSaveResult> {
    const picked = await deps.showSaveDialog({
        title: 'Save from the Code-XR scene',
        defaultPath: path.join(deps.defaultFolder(), file.name),
        filters: [{ name: file.filter.name, extensions: [...file.filter.extensions] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (picked.canceled || !picked.filePath) {
        return { status: 'canceled' };
    }
    try {
        await deps.writeFile(picked.filePath, Buffer.from(file.data, 'base64'));
        return { status: 'saved', filePath: picked.filePath };
    } catch (error) {
        return { status: 'failed', message: errorText(error) };
    }
}

/** The real file system's write. */
export function writeSceneFile(filePath: string, bytes: Uint8Array): Promise<void> {
    return fs.writeFile(filePath, bytes);
}
