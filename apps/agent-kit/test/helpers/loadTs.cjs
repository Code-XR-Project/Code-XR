'use strict';

/**
 * Loads the kit's TypeScript modules in tests without a separate compile
 * step: `.ts` files are transpiled to CommonJS on require, and the core's
 * alias (`@codexr/core/…`) resolves to the extension's sources as in
 * tsconfig.json. For the pure modules; anything that starts the core
 * (KitRuntime) is tested through the built bundle (test/helpers/mcpClient.cjs).
 */
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('typescript');

const EXTENSION_SRC = path.resolve(__dirname, '..', '..', '..', 'vscode-extension', 'src');

if (!require.extensions['.ts']) {
    require.extensions['.ts'] = (module, filename) => {
        const source = fs.readFileSync(filename, 'utf8');
        const { outputText } = ts.transpileModule(source, {
            fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        });
        module._compile(outputText, filename);
    };
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function resolveAlias(request, ...rest) {
        const alias = /^@codexr\/(core|platform)\/(.+)$/.exec(request);
        return resolve.call(this, alias ? path.join(EXTENSION_SRC, alias[1], alias[2]) : request, ...rest);
    };
}

const SRC = path.resolve(__dirname, '..', '..', 'src');
const loadTs = (relative) => require(path.join(SRC, relative));

module.exports = { loadTs, SRC };
