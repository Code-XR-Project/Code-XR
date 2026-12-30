import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXTENSION_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'vscode-extension', 'src');
const ROOTS = { core: path.join(EXTENSION_SRC, 'core'), logging: path.join(EXTENSION_SRC, 'platform', 'logging') };
const ALIAS = /^@codexr\/(core|logging)\/(.+)$/;
/** #311: the shared local-models package, imported as `@codexr/local-models/<module>.ts`. */
const LOCAL_MODELS_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'local-models', 'src');
const LOCAL_MODELS_ALIAS = /^@codexr\/local-models\/(.+)$/;
/** #709: the shared MCP configuration package, imported as `@codexr/mcp-config/<module>.js`: plain JavaScript with ES module syntax in a typeless package, like user-preferences. */
const MCP_CONFIG_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'mcp-config', 'src');
const MCP_CONFIG_ALIAS = /^@codexr\/mcp-config\/(.+)$/;
/** #714: the shared user preferences, plain JavaScript with ES module syntax in a typeless package (said here, so Node does not guess). */
const USER_PREFERENCES_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'user-preferences', 'src');
const USER_PREFERENCES_ALIAS = /^@codexr\/user-preferences\/(.+)$/;
/** #1025: experiment mode, plain JavaScript with ES module syntax that imports its siblings as `./<module>.js`. */
const EXPERIMENT_MODE_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'experiment-mode', 'src');
const EXPERIMENT_MODE_ALIAS = /^@codexr\/experiment-mode\/(.+)$/;

export async function resolve(specifier, context, nextResolve) {
    const mcp = MCP_CONFIG_ALIAS.exec(specifier);
    if (mcp) {
        return { url: pathToFileURL(path.join(MCP_CONFIG_SRC, mcp[1])).href, shortCircuit: true, format: 'module' };
    }
    // Its modules import their siblings as `./<module>.js`; say they are ES modules too.
    if (specifier.startsWith('.') && context.parentURL?.startsWith(pathToFileURL(MCP_CONFIG_SRC).href)) {
        return { url: new URL(specifier, context.parentURL).href, shortCircuit: true, format: 'module' };
    }
    const experiment = EXPERIMENT_MODE_ALIAS.exec(specifier);
    if (experiment) {
        return { url: pathToFileURL(path.join(EXPERIMENT_MODE_SRC, experiment[1])).href, shortCircuit: true, format: 'module' };
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith(pathToFileURL(EXPERIMENT_MODE_SRC).href)) {
        return { url: new URL(specifier, context.parentURL).href, shortCircuit: true, format: 'module' };
    }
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
        // The layout of the city is a part of a scene runtime that the core runs too (#1567).
        const script = file.replace(/\.ts$/, '.js');
        if (fs.existsSync(script)) {
            return { url: pathToFileURL(script).href, shortCircuit: true, format: 'commonjs' };
        }
    }
    return nextResolve(specifier, context);
}

/**
 * #1004: core sources are written for the extension's compiler, which allows
 * syntax Node's strip-only mode refuses (constructor parameter properties, as
 * in core/futures/futuresOrchestrator.ts). Core files are therefore loaded
 * through Node's own TypeScript transform; the IDE's sources and tests stay
 * strip-only (erasable syntax, enforced by the IDE's tsconfig).
 */
export async function load(url, context, nextLoad) {
    if (url.startsWith(pathToFileURL(EXTENSION_SRC).href) && url.endsWith('.ts')) {
        const source = fs.readFileSync(fileURLToPath(url), 'utf8');
        return { format: 'module', source: stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url }), shortCircuit: true };
    }
    return nextLoad(url, context);
}
