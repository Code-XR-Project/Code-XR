'use strict';

/**
 * Loads the kit's pure TypeScript modules in tests without a separate compile
 * step: `.ts` files are transpiled to CommonJS on require. Only modules whose
 * imports from the core are type-only can be loaded this way (args, kitPaths,
 * headlessHost, cityPayload); anything that needs the core at runtime is tested
 * through the built bundle instead (test/helpers/mcpClient.cjs).
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

if (!require.extensions['.ts']) {
    require.extensions['.ts'] = (module, filename) => {
        const source = fs.readFileSync(filename, 'utf8');
        const { outputText } = ts.transpileModule(source, {
            fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        });
        module._compile(outputText, filename);
    };
}

const SRC = path.resolve(__dirname, '..', '..', 'src');
const loadTs = (relative) => require(path.join(SRC, relative));

module.exports = { loadTs, SRC };
