/**
 * Test-side mirror of src/core/analysis/scene-assets/runtimeAssembly.ts.
 *
 * Multi-part runtimes live as focused module files under
 * templates/components/codexr/<component>/<runtimeBase>/ (the shared one under
 * templates/components/common/<runtimeBase>/) with their
 * concatenation order declared in that directory's manifest.json. Tests read
 * the runtime source through this helper so they exercise exactly what the
 * extension assembles.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const projectRoot = path.resolve(__dirname, '..', '..');

function readAssembledRuntime(componentFolder, outputName) {
    const runtimeBase = outputName.replace(/\.js$/, '');
    const componentDir = path.join(projectRoot, 'templates', 'components', ...(componentFolder === 'common' ? ['common'] : ['codexr', componentFolder]));
    const partsDir = path.join(componentDir, runtimeBase);
    if (fs.existsSync(partsDir)) {
        const manifest = JSON.parse(fs.readFileSync(path.join(partsDir, 'manifest.json'), 'utf8'));
        const orphans = fs.readdirSync(partsDir)
            .filter((name) => name.endsWith('.js') && !manifest.parts.includes(name));
        if (orphans.length > 0) {
            throw new Error(`Runtime parts not listed in ${partsDir}\\manifest.json: ${orphans.join(', ')}`);
        }
        return manifest.parts
            .map((name) => fs.readFileSync(path.join(partsDir, name), 'utf8'))
            .join('\n');
    }
    // Single-file runtimes keep their flat layout.
    return fs.readFileSync(path.join(componentDir, outputName), 'utf8');
}

/**
 * Load an assembled runtime the way `require()` would load the flat file:
 * evaluated under a CommonJS-style wrapper so UMD runtimes export through
 * `module.exports` exactly as before the split.
 */
function requireAssembledRuntime(componentFolder, outputName) {
    const source = readAssembledRuntime(componentFolder, outputName);
    const moduleShim = { exports: {} };
    new Function('module', 'exports', 'require', source)(moduleShim, moduleShim.exports, require);
    return moduleShim.exports;
}

/**
 * Evaluates the shared common runtime inside a vm sandbox, the way every
 * A-Frame scene loads it before the analysis runtimes that call into it
 * (entity creation, scene text, visibility, resource tracking: #844), and the
 * city runtime after it. Call it
 * after `sandbox.window` is set and before running the consumer. A
 * CodeXRCommonRuntime stub already on the sandbox keeps its own methods on top
 * of the real ones.
 */
function installCommonRuntime(sandbox) {
    const stub = sandbox.CodeXRCommonRuntime;
    delete sandbox.CodeXRCommonRuntime;
    vm.runInNewContext(readAssembledRuntime('common', 'codexrCommonRuntime.js'), sandbox, { filename: 'codexrCommonRuntime.js' });
    // The shared city loads right after it in every scene (Agent Flow and the city chart are built on it).
    vm.runInNewContext(readAssembledRuntime('city', 'codexrCityRuntime.js'), sandbox, { filename: 'codexrCityRuntime.js' });
    if (stub) { sandbox.CodeXRCommonRuntime = Object.assign({}, sandbox.CodeXRCommonRuntime, stub); }
    return sandbox.CodeXRCommonRuntime;
}

module.exports = { readAssembledRuntime, requireAssembledRuntime, installCommonRuntime };
