const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

// A minimal A-Frame-like entity whose object3D has real children, so the
// surface's tree traversal reaches the parts a runtime hides on purpose.
function object3D(owner) {
  return {
    owner,
    visible: true,
    children: [],
    traverse(callback) {
      callback(this);
      this.children.forEach((child) => child.traverse(callback));
    },
  };
}

function makeScene() {
  const elements = new Map();
  function element(id) {
    const el = {
      id,
      children: [],
      attributes: {},
      parentNode: null,
      isConnected: true,
      appendChild(child) {
        child.parentNode?.removeChild?.(child);
        this.children.push(child);
        child.parentNode = this;
        this.object3D.children.push(child.object3D);
      },
      removeChild(child) {
        this.children = this.children.filter((candidate) => candidate !== child);
        this.object3D.children = this.object3D.children.filter((candidate) => candidate !== child.object3D);
        child.parentNode = null;
      },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      getAttribute(name) { return this.attributes[name]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    el.object3D = object3D(el);
    elements.set(id, el);
    return el;
  }
  const scene = element('scene');
  const config = { textContent: JSON.stringify({ normalSurfaceId: 'codexrAnalysisSurface' }) };
  const document = {
    createElement(tagName) {
      const created = element(tagName + '-' + elements.size);
      const setAttribute = created.setAttribute;
      created.setAttribute = function (name, value) {
        if (name === 'id') {
          elements.delete(this.id);
          this.id = value;
          elements.set(value, this);
        }
        setAttribute.call(this, name, value);
      };
      return created;
    },
    getElementById(id) {
      if (id === 'codexr-tooling-config-xr-mapping-ui') { return config; }
      return elements.get(id) || null;
    },
    querySelector(selector) { return selector === 'a-scene' ? scene : null; },
    querySelectorAll() { return []; },
  };
  const context = { setTimeout, clearTimeout, console, document };
  installCommonRuntime(context);
  vm.runInNewContext(readAssembledRuntime('analysis-mode', 'analysisModeRuntime.js'), context);
  return { element, surface: context.CodeXRAnalysisSurfaceRuntime };
}

test('mountRoot called again on a shown root does not re-show the parts the runtime hid', () => {
  const { element, surface } = makeScene();
  const rootEl = element('codexrModeRoot');
  const hint = element('hint');
  const card = element('card');
  rootEl.appendChild(hint);
  rootEl.appendChild(card);

  surface.mountRoot('agent-flow', rootEl);
  hint.object3D.visible = false; // the runtime hides its hint on purpose
  surface.mountRoot('agent-flow', rootEl); // a re-render mounts again

  assert.equal(rootEl.object3D.visible, true);
  assert.equal(card.object3D.visible, true);
  assert.equal(hint.object3D.visible, false, 'a second mountRoot must not re-show a hidden child');
});

test('a root hidden by the surface comes back as the runtime left it', () => {
  const { element, surface } = makeScene();
  const rootEl = element('codexrModeRoot');
  rootEl.setAttribute('data-codexr-preserve', 'true');
  const hint = element('hint');
  const card = element('card');
  rootEl.appendChild(hint);
  rootEl.appendChild(card);
  hint.object3D.visible = false; // hidden before the first mount

  surface.mountRoot('project-evolution', rootEl);
  assert.equal(hint.object3D.visible, false, 'the first mount must not show a part hidden before it');

  surface.preserveModeRoots('project-evolution'); // leaving the mode
  assert.equal(rootEl.object3D.visible, false);
  assert.equal(card.object3D.visible, false);

  surface.mountRoot('project-evolution', rootEl); // re-entering it
  assert.equal(rootEl.object3D.visible, true);
  assert.equal(card.object3D.visible, true, 'what the surface hid comes back');
  assert.equal(hint.object3D.visible, false, 'what the runtime hid stays hidden');

  // Hiding twice in a row (preserve pass, then a detach) still restores the
  // parts that were visible before the first hide.
  surface.preserveModeRoots('project-evolution');
  surface.preserveModeRoots('project-evolution');
  surface.mountRoot('project-evolution', rootEl);
  assert.equal(card.object3D.visible, true);
  assert.equal(hint.object3D.visible, false);
});
