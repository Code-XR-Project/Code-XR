import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXTENSION_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'vscode-extension', 'src');
const ROOTS = { core: path.join(EXTENSION_SRC, 'core'), logging: path.join(EXTENSION_SRC, 'platform', 'logging') };
const ALIAS = /^@codexr\/(core|logging)\/(.+)$/;
/** #311: the shared local-models package, imported as `@codexr/local-models/<module>.ts`. */
const LOCAL_MODELS_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'local-models', 'src');
const LOCAL_MODELS_ALIAS = /^@codexr\/local-models\/(.+)$/;
/** #714: the shared user preferences, plain JavaScript with ES module syntax in a typeless package (said here, so Node does not guess). */
const USER_PREFERENCES_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'user-preferences', 'src');
const USER_PREFERENCES_ALIAS = /^@codexr\/user-preferences\/(.+)$/;

export async function resolve(specifier, context, nextResolve) {
    const local = LOCAL_MODELS_ALIAS.exec(specifier);
    if (local) {
        return { url: pathToFileURL(path.join(LOCAL_MODELS_SRC, local[1])).href, shortCircuit: true, format: 'module-typescript' };
    }
    const preferences = USER_PREFERENCES_ALIAS.exec(specifier);
    if (preferences) {
        return { url: pathToFileURL(path.join(USER_PREFERENCES_SRC, preferences[1])).href, shortCircuit: true, format: 'module' };
    }
    const match = ALIAS.exec(specifier);
    if (match) {
        const file = path.join(ROOTS[match[1]], match[2].endsWith('.ts') ? match[2] : `${match[2]}.ts`);
        if (fs.existsSync(file)) {
            return { url: pathToFileURL(file).href, shortCircuit: true, format: 'module-typescript' };
        }
    }
    // Core sources import their siblings without an extension, as the extension's compiler allows.
    if (specifier.startsWith('.') && context.parentURL?.startsWith(pathToFileURL(EXTENSION_SRC).href) && !path.extname(specifier)) {
        const file = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
        if (fs.existsSync(file)) {
            return { url: pathToFileURL(file).href, shortCircuit: true, format: 'module-typescript' };
        }
    }
    return nextResolve(specifier, context);
}
