import { app } from './host/desktop.ts';
import path from 'node:path';
import { installRootFor } from './installRoot.ts';

/**
 * Where the Code-XR extension package lives: the IDE runs the extension's
 * core and reuses its resources rather than keeping copies. Unpackaged,
 * out/sidecar/index.cjs sits in apps/ide, so it is apps/vscode-extension;
 * installed (R12 #490), the resource folder the Rust core names in
 * CODEXR_RESOURCES.
 */
export function installRoot(): string {
    return installRootFor(app.isPackaged, process.env['CODEXR_RESOURCES'], __dirname);
}

/** The Code-XR logo, the same file the extension uses as its icon (window, dock, About). */
export function appIconPath(): string {
    return path.join(installRoot(), 'resources', 'icon.png');
}
