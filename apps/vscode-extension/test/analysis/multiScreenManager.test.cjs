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
    return { manager, made };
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
