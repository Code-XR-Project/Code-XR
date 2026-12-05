import path from 'node:path';

/**
 * Where the Code-XR extension package lives, from its inputs (no desktop
 * import, so the sidecar's smoke probe and the tests share it): the resource
 * folder of an installed IDE (the folder the Rust core names in
 * CODEXR_RESOURCES, R12 #490), else apps/vscode-extension beside apps/ide,
 * `moduleDir` being the bundle's folder (out/sidecar).
 */
export function installRootFor(isPackaged: boolean, resources: string | undefined, moduleDir: string): string {
    return isPackaged && resources ? resources : path.resolve(moduleDir, '..', '..', '..', 'vscode-extension');
}
