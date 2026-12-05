import { app } from './host/desktop.ts';
import path from 'node:path';
import { installRootFor } from './installRoot.ts';

/**
 * Where the Code-XR extension package lives: the IDE runs the extension's
 * core and reuses its resources rather than keeping copies. Unpackaged,
 * out/main/index.cjs sits in apps/ide, so it is apps/vscode-extension;
 * packaged (#20), the resources folder: Electron's process.resourcesPath, or
 * the folder the Tauri core names in CODEXR_RESOURCES (R12 #490), which holds
 * the same entries.
 */
export function installRoot(): string {
    return installRootFor(app.isPackaged, process.env['CODEXR_RESOURCES'] || process.resourcesPath, __dirname);
}

/** The Code-XR logo, the same file the extension uses as its icon (window, dock, About). */
export function appIconPath(): string {
    return path.join(installRoot(), 'resources', 'icon.png');
}
