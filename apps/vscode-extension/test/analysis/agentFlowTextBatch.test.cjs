const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');
const aframeSource = fs.readFileSync(path.join(projectRoot, 'test', 'vendor', 'scene-libraries', 'aframe-1.7.1.min.js'), 'utf8');

function loadPure() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return { ...sandbox.CodeXRCityRuntime.__testing, ...sandbox.CodeXRAgentFlowRuntime.__testing };
}

/** A-Frame 1.7.1's own msdf fragment shader, read out of the vendored build. */
function aframeMsdfFragment() {
    const at = aframeSource.indexOf('("msdf",{schema:');
    const start = aframeSource.indexOf('fragmentShader:[', at) + 'fragmentShader:'.length;
    const end = aframeSource.indexOf('].join("\\n")', start) + 1;
    return new Function(`return ${aframeSource.slice(start, end)}.join('\\n');`)();
}

// BabiaXR 1.5.0 replaces the msdf edge with a fixed smoothstep; the batch
// must draw exactly that edge, or every glyph cell shows its outline (#473).
const BABIA_STYLE = [
    'uniform bool negate;', 'uniform float alphaTest;', 'uniform float opacity;', 'uniform sampler2D map;', 'uniform vec3 color;', 'in vec2 vUV;',
    'void main() {',
    '  float sigDist = texture(map, vUV).r - 0.5;',
    '  float alpha = smoothstep(-0.06, 0.06, sigDist);',
    '  if (alpha < alphaTest) { discard; return; }',
    '  gl_FragColor = vec4(color.xyz, alpha * opacity);',
    '  #include <colorspace_fragment>',
    '}'
].join('\n');

test('text batch: the texts\' own fragment shader is reused, with colour and opacity per vertex (#473)', () => {
    const { batchFragmentFor } = loadPure();
    const fromAframe = batchFragmentFor(aframeMsdfFragment());
    assert.ok(fromAframe, 'A-Frame\'s msdf shader is understood');
    const fromBabia = batchFragmentFor(BABIA_STYLE);
    assert.ok(fromBabia.includes('smoothstep(-0.06, 0.06, sigDist)'), 'the edge function is kept as the texts draw it');
    for (const fragment of [fromAframe, fromBabia]) {
        assert.ok(fragment.includes('in vec4 vTextColor;'));
        assert.ok(fragment.includes('gl_FragColor = vec4(vTextColor.rgb, alpha * vTextColor.a);'));
        assert.doesNotMatch(fragment, /uniform\s+(vec3\s+color|float\s+opacity)\b/);
        assert.ok(fragment.includes('#include <colorspace_fragment>'), 'include names are left alone');
    }
});

test('text batch: a shader it cannot rewrite falls back to the built-in one', () => {
    const { batchFragmentFor, TEXT_BATCH_FRAGMENT } = loadPure();
    assert.equal(batchFragmentFor(undefined), null);
    assert.equal(batchFragmentFor('uniform vec3 tint; void main() { gl_FragColor = vec4(tint, 1.0); }'), null);
    assert.ok(TEXT_BATCH_FRAGMENT.includes('vTextColor'));
});

test('text batch: only A-Frame MSDF text meshes are batched; colours read from Color or Vector3', () => {
    const { isMsdfTextMesh, colorPart } = loadPure();
    const map = { value: {} };
    const text = { isMesh: true, geometry: {}, material: { uniforms: { negate: { value: true }, map, color: { value: { x: 0.1, y: 0.2, z: 0.3 } } } } };
    assert.equal(isMsdfTextMesh(text), true);
    assert.equal(isMsdfTextMesh({ isMesh: true, geometry: {}, material: {} }), false, 'a plain mesh');
    assert.equal(isMsdfTextMesh({ ...text, material: { uniforms: { ...text.material.uniforms, map: { value: null } } } }), false, 'no font yet');
    assert.deepEqual([0, 1, 2].map((c) => colorPart({ x: 0.1, y: 0.2, z: 0.3 }, c)), [0.1, 0.2, 0.3]);
    assert.deepEqual([0, 1, 2].map((c) => colorPart({ r: 0.4, g: 0.5, b: 0.6 }, c)), [0.4, 0.5, 0.6]);
    assert.equal(colorPart(null, 0), 1);
});

test('shader warm-up waits for a renderer instead of failing (#474)', () => {
    const { prewarmShaders } = loadPure();
    assert.equal(prewarmShaders(null), -1);
    assert.equal(prewarmShaders({ rootEl: { sceneEl: {} }, group: {} }), -1);
});
