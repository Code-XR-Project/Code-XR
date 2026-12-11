const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
    MSDF_FWIDTH_EDGE, MSDF_SOFTWARE_EDGE, VENDOR, patchMsdfForSoftwareGl,
} = require('./harnessBrowser.cjs');

/** Runs the init script in a fresh global, as Playwright does before page scripts. */
function pageWithPatch() {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(`(${patchMsdfForSoftwareGl.toString()})(${JSON.stringify({ from: MSDF_FWIDTH_EDGE, to: MSDF_SOFTWARE_EDGE })});`, sandbox);
    return sandbox;
}

function fakeAframe(fragment) {
    const shaders = {};
    const register = (name, definition) => {
        function Shader() {}
        Shader.prototype.fragmentShader = definition.fragmentShader;
        shaders[name] = { Shader };
        return Shader;
    };
    register('msdf', { fragmentShader: fragment });
    register('flat', { fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' });
    return { shaders, registerShader: register };
}

const MSDF_FRAGMENT = ['void main() {', '  float sigDist = median(r, g, b) - 0.5;', `  ${MSDF_FWIDTH_EDGE}`, '}'].join('\n');

test('harness msdf patch: the shader is rewritten when A-Frame publishes itself (#671)', () => {
    const page = pageWithPatch();
    page.AFRAME = fakeAframe(MSDF_FRAGMENT);
    const fragment = page.AFRAME.shaders.msdf.Shader.prototype.fragmentShader;
    assert.ok(fragment.includes(MSDF_SOFTWARE_EDGE));
    assert.ok(!fragment.includes('fwidth'));
    assert.equal(page.AFRAME.shaders.flat.Shader.prototype.fragmentShader, 'void main() { gl_FragColor = vec4(1.0); }', 'other shaders are untouched');
});

test('harness msdf patch: a shader registered later is rewritten too, and a re-assignment is harmless', () => {
    const page = pageWithPatch();
    const aframe = fakeAframe('void main() {}');
    page.AFRAME = aframe;
    page.AFRAME = aframe; // the UMD wrapper assigns the same object again
    page.AFRAME.registerShader('custom-msdf', { fragmentShader: MSDF_FRAGMENT });
    assert.ok(page.AFRAME.shaders['custom-msdf'].Shader.prototype.fragmentShader.includes(MSDF_SOFTWARE_EDGE));
});

test('harness msdf patch: the vendored A-Frame still draws the fwidth edge it replaces', () => {
    const aframe = fs.readFileSync(path.join(VENDOR, 'aframe-1.7.1.min.js'), 'utf8');
    assert.ok(aframe.includes(MSDF_FWIDTH_EDGE), 'an A-Frame bump changed the msdf edge: update MSDF_FWIDTH_EDGE');
});

test('harness msdf patch: no harness page carries its own copy any more', () => {
    const manual = path.join(__dirname, '..', 'manual');
    for (const name of fs.readdirSync(manual).filter((file) => file.endsWith('.html'))) {
        const html = fs.readFileSync(path.join(manual, name), 'utf8');
        assert.ok(!html.includes('smoothstep(-0.06, 0.06, sigDist)'), `${name} carries its own msdf patch`);
    }
});
