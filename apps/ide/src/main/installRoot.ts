import path from 'node:path';

/**
 * Where the Code-XR extension package lives, from its inputs (no Electron
 * import, so the sidecar's smoke probe and the tests share it): the resource
 * folder of an installed IDE (Electron's process.resourcesPath, or the folder
 * the Tauri core names in CODEXR_RESOURCES, R12 #490, which holds the same
 * entries), else apps/vscode-extension beside apps/ide, `moduleDir` being the
 * bundle's folder (out/main or out/sidecar).
 */
export function installRootFor(isPackaged: boolean, resources: string | undefined, moduleDir: string): string {
    return isPackaged && resources ? resources : path.resolve(moduleDir, '..', '..', '..', 'vscode-extension');
}
