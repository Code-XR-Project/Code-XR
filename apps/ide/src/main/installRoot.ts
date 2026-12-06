import path from 'node:path';

/**
 * The bundles' `out` folder for a module inside it, wherever the bundler put
 * that module: `out/sidecar`, `out/main`, or a shared chunk folder such as
 * `out/sidecar/assets` once the build code-splits (#543). The nearest
 * ancestor named `out` wins; with none (a module run from source) it is the
 * parent folder, the layout the callers were written for.
 */
export function bundleOutDir(moduleDir: string): string {
    let dir = path.resolve(moduleDir);
    for (;;) {
        if (path.basename(dir) === 'out') {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            return path.resolve(moduleDir, '..');
        }
        dir = parent;
    }
}

/**
 * The folder holding out/ and package.json: apps/ide unpackaged, the
 * installed IDE's `app` folder.
 */
export function bundleAppDir(moduleDir: string): string {
    return path.dirname(bundleOutDir(moduleDir));
}

/**
 * Where the Code-XR extension package lives, from its inputs (no desktop
 * import, so the sidecar's smoke probe and the tests share it): the resource
 * folder of an installed IDE (the folder the Rust core names in
 * CODEXR_RESOURCES, R12 #490), else apps/vscode-extension beside apps/ide,
 * `moduleDir` being the calling bundle's folder anywhere under out/.
 */
export function installRootFor(isPackaged: boolean, resources: string | undefined, moduleDir: string): string {
    return isPackaged && resources ? resources : path.resolve(bundleAppDir(moduleDir), '..', 'vscode-extension');
}
