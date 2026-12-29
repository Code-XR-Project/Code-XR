/** The screens a person adds to the scene, from more than one window of their computer. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../templates/components/codexr/virtual-screen/codexrMultiScreenManagerRuntime.js'), 'utf8');

/** One window of the scene, with stand-ins for the room and for the screens themselves. */
function openWindow(peerId) {
    const made = [];
    const components = {};
    const sandbox = {
        console: { log() {}, warn() {} }, setTimeout: () => 0, setInterval: () => 0, clearInterval() {}, addEventListener() {},
        AFRAME: { components, registerComponent: (name, definition) => { components[name] = definition; } },
        document: { getElementById: () => null, querySelector: () => null },
        CodeXRCollaborationRuntime: { getClient: () => ({ getPeerId: () => peerId, registerManager() {}, sendEntityState: () => true, removeEntity: () => true }) },
        CodeXRVirtualScreenRuntime: {
            createRuntime() {
                const screen = { setManagerCallbacks() {}, init(config) { screen.id = config.instanceId; }, applySharedScreenState() {}, getState: () => ({}), destroy() {} };
                made.push(screen);
                return screen;
            },
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(SOURCE, sandbox);
    const manager = Object.create(components['codexr-multi-screen-manager']);
    manager.data = { maxScreens: 6, showPanel: false };
    manager.init();
    return { manager, made, sandbox };
}

test('#1311 a screen added in another window of the same person does not take the name of one that is there', () => {
    const [ide, browser] = [openWindow('peer-host'), openWindow('peer-host')];
    ide.manager.addScreen();
    const first = ide.made[0].id;
    browser.manager.ensureRemoteScreen({ entityKind: 'screen', entityId: first, displayName: 'vscreen 1' });
    browser.manager.addScreen();
    const ids = browser.made.map((screen) => screen.id);
    assert.equal(new Set(ids).size, 2, String(ids));
    assert.equal(browser.manager.activeScreens.get(first).runtime, browser.made[0], 'the first is still the one that was there');
});

test('#1560 the panel folds to two lines, and an analysis folds it only until the person says otherwise', () => {
    const { manager, sandbox } = openWindow('peer-host');
    const entity = () => ({ attrs: {}, children: [], setAttribute(key, value) { this.attrs[key] = value; }, appendChild(child) { this.children.push(child); }, removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }, get firstChild() { return this.children[0]; }, addEventListener(type, listener) { this[type] = listener; } });
    const guide = { mode: 'minimized', getState() { return { presentationMode: this.mode }; }, expand() { this.mode = 'expanded'; }, minimize() { this.mode = 'minimized'; }, setManagerCallbacks() {} };
    manager.el = entity();
    sandbox.document.createElement = entity;
    manager.createWallControls();
    manager.registerWellKnownScreen('guide', guide);
    const words = () => manager.panelEntriesRoot.children.map((row) => [row.children[2].attrs.value, row.children[3].attrs.text.match(/value: ([^;]+)/)[1]]);
    const count = manager.activeScreens.size;
    manager.restFolded(true);
    assert.deepEqual(words(), [[`Virtual screens (${count})`, 'Show'], ['Guide', 'Show']]);
    assert.ok(manager.panelButtons.every((button) => button.attrs.class === ''), 'what does not show does not take the ray');
    manager.panelEntriesRoot.children[1].children[3].click();
    assert.equal(guide.mode, 'expanded');
    assert.deepEqual(words()[1], ['Guide', 'Hide']);
    manager.panelEntriesRoot.children[0].children[3].click();
    assert.equal(manager.panelFolded, false);
    assert.equal(manager.panelButtons[0].attrs.class, 'babiaxraycasterclass');
    manager.restFolded(true);
    assert.equal(manager.panelFolded, false, 'the person opened it');
    manager.panelButtons[1].click();
    assert.equal(manager.panelFolded, true);
});
