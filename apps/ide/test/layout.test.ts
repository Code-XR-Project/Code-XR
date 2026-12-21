import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    ACTIVITY_BAR_WIDTH, clampPanel, clampScene, clampSideBar, DEFAULT_LAYOUT, LIMITS, parseLayout, serializeLayout, STATUS_BAR_HEIGHT,
    NARROW_WINDOW_MAX_WIDTH, sideBarShownWidth,
} from '../src/renderer/layout/layoutModel.ts';
import { CHORD_TIMEOUT_MS, createKeyDispatcher, formatKeybinding, MENU_ECHO_MS, parseChord, parseKeybinding, routeMenuCommand, type StrokeBinding } from '../src/renderer/commands/keybindings.ts';
import { menuAccelerator } from '../src/shared/keybindings.ts';
import { createCommandRegistry } from '../src/renderer/commands/commandRegistry.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';

const wide = { width: 1600, height: 1000 };

describe('layout limits (#169)', () => {
    it('keeps the side bar between its minimum and half the window', () => {
        assert.equal(clampSideBar(50, wide), LIMITS.sideBarMin);
        assert.equal(clampSideBar(300, wide), 300);
        assert.equal(clampSideBar(5000, wide), 800);
    });

    it('keeps room for the editor row and the status bar above the panel', () => {
        assert.equal(clampPanel(10, wide), LIMITS.panelMin);
        assert.equal(clampPanel(400, wide), 400);
        assert.equal(clampPanel(5000, wide), 800);
        const short = { width: 800, height: 300 };
        assert.equal(clampPanel(5000, short), short.height - STATUS_BAR_HEIGHT - LIMITS.editorMinHeight);
    });

    it('never squeezes the panel under its minimum, even in a tiny window', () => {
        assert.equal(clampPanel(5000, { width: 400, height: 150 }), LIMITS.panelMin);
    });

    it('gives the scene 45% of the window until a width is chosen, and leaves the editor its minimum', () => {
        assert.equal(clampScene(null, wide, 260), 720);
        assert.equal(clampScene(100, wide, 260), LIMITS.sceneMin);
        assert.equal(clampScene(5000, wide, 260), wide.width - ACTIVITY_BAR_WIDTH - 260 - LIMITS.editorMin);
        // With the side bar hidden the scene may take its room.
        assert.equal(clampScene(5000, wide, 0), wide.width - ACTIVITY_BAR_WIDTH - LIMITS.editorMin);
    });
});

describe('side bar width without measuring (O30, #533)', () => {
    const shown = { zen: false, hidden: false };
    it('is the clamped saved width while the side bar is shown', () => {
        assert.equal(sideBarShownWidth(DEFAULT_LAYOUT, shown, wide), DEFAULT_LAYOUT.sideBarWidth);
        assert.equal(sideBarShownWidth({ ...DEFAULT_LAYOUT, sideBarWidth: 50 }, shown, wide), LIMITS.sideBarMin);
    });

    it('is zero when hidden, in zen mode, or in a window styles.css calls narrow', () => {
        assert.equal(sideBarShownWidth({ ...DEFAULT_LAYOUT, sideBarVisible: false }, shown, wide), 0);
        assert.equal(sideBarShownWidth(DEFAULT_LAYOUT, { zen: true, hidden: false }, wide), 0);
        assert.equal(sideBarShownWidth(DEFAULT_LAYOUT, { zen: false, hidden: true }, wide), 0);
        assert.equal(sideBarShownWidth(DEFAULT_LAYOUT, shown, { width: NARROW_WINDOW_MAX_WIDTH, height: 600 }), 0);
        assert.ok(sideBarShownWidth(DEFAULT_LAYOUT, shown, { width: NARROW_WINDOW_MAX_WIDTH + 1, height: 600 }) > 0);
    });
});

describe('saved layout (#169)', () => {
    it('round-trips', () => {
        const layout = { sideBarWidth: 320, sideBarVisible: false, panelHeight: 400, sceneWidth: 700 };
        assert.deepEqual(parseLayout(serializeLayout(layout)), layout);
    });

    it('falls back to the default for nothing, broken JSON or another version', () => {
        assert.deepEqual(parseLayout(null), DEFAULT_LAYOUT);
        assert.deepEqual(parseLayout('{nope'), DEFAULT_LAYOUT);
        assert.deepEqual(parseLayout('[]'), DEFAULT_LAYOUT);
        assert.deepEqual(parseLayout(JSON.stringify({ version: 99, sideBarWidth: 300 })), DEFAULT_LAYOUT);
    });

    it('drops damaged fields one by one', () => {
        const parsed = parseLayout(JSON.stringify({ version: 1, sideBarWidth: -4, sideBarVisible: 'yes', panelHeight: 333.6, sceneWidth: 'wide' }));
        assert.deepEqual(parsed, { ...DEFAULT_LAYOUT, panelHeight: 334 });
    });
});

describe('chords (#169)', () => {
    it('parses and formats two strokes', () => {
        assert.equal(parseChord('CmdOrCtrl+K Z', 'linux').length, 2);
        assert.equal(formatKeybinding('CmdOrCtrl+K Z', 'linux'), 'Ctrl+K Z');
        assert.equal(formatKeybinding('CmdOrCtrl+K Z', 'darwin'), 'Cmd+K Z');
        assert.throws(() => parseChord('Ctrl+K Ctrl+K Z', 'linux'));
    });

    function harness(canStartChord = true) {
        let clock = 0;
        const dispatcher = createKeyDispatcher(() => clock);
        const bindings: StrokeBinding[] = [
            { id: 'view.toggleZenMode', strokes: parseChord('CmdOrCtrl+K Z', 'linux') },
            { id: 'view.other', strokes: parseChord('Ctrl+Shift+Z', 'linux') },
        ];
        const press = (key: string, code: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
            dispatcher.dispatch({ key, code, ctrlKey: !!mods.ctrl, metaKey: false, altKey: false, shiftKey: !!mods.shift }, bindings, canStartChord);
        return { press, tick: (ms: number) => { clock += ms; } };
    }

    it('runs on the second stroke and lets the first one through', () => {
        const { press } = harness();
        assert.equal(press('k', 'KeyK', { ctrl: true }), null);
        assert.equal(press('Control', 'ControlLeft', { ctrl: true }), null);
        assert.deepEqual(press('z', 'KeyZ'), { kind: 'chord', id: 'view.toggleZenMode' });
        assert.equal(press('z', 'KeyZ'), null);
    });

    it('drops the chord on another key, after the timeout, or where it may not start', () => {
        const other = harness();
        other.press('k', 'KeyK', { ctrl: true });
        assert.equal(other.press('x', 'KeyX'), null);
        assert.equal(other.press('z', 'KeyZ'), null);
        const late = harness();
        late.press('k', 'KeyK', { ctrl: true });
        late.tick(CHORD_TIMEOUT_MS + 1);
        assert.equal(late.press('z', 'KeyZ'), null);
        const terminal = harness(false);
        terminal.press('k', 'KeyK', { ctrl: true });
        assert.equal(terminal.press('z', 'KeyZ'), null);
    });

    it('finishes a chord whose second key the menu took, and lets a menu key alone run the menu (#807)', () => {
        let clock = 0;
        const dispatcher = createKeyDispatcher(() => clock);
        const bindings: StrokeBinding[] = [{ id: 'workbench.openKeybindings', strokes: parseChord('CmdOrCtrl+K CmdOrCtrl+S', 'linux') }];
        const ctrlK = { key: 'k', code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
        const ctrlS = parseKeybinding('CmdOrCtrl+S', 'linux');
        // A single Ctrl+S from the menu: the menu's command.
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
        // Ctrl+K, then the menu takes Ctrl+S: the chord's command, once.
        assert.equal(dispatcher.dispatch(ctrlK, bindings, true), null);
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'chord', id: 'workbench.openKeybindings' });
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
        // Another menu key ends the chord; so does the timeout.
        dispatcher.dispatch(ctrlK, bindings, true);
        assert.deepEqual(dispatcher.menuStroke(parseKeybinding('CmdOrCtrl+O', 'linux')), { kind: 'menu' });
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
        dispatcher.dispatch(ctrlK, bindings, true);
        clock += CHORD_TIMEOUT_MS + 1;
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
        // Where the page sees the key too and finishes the chord, the menu's copy of that key runs nothing.
        dispatcher.dispatch(ctrlK, bindings, true);
        assert.deepEqual(dispatcher.dispatch({ ...ctrlK, key: 's', code: 'KeyS' }, bindings, true), { kind: 'chord', id: 'workbench.openKeybindings' });
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'swallow' });
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
        dispatcher.dispatch(ctrlK, bindings, true);
        dispatcher.dispatch({ ...ctrlK, key: 's', code: 'KeyS' }, bindings, true);
        clock += MENU_ECHO_MS + 1;
        assert.deepEqual(dispatcher.menuStroke(ctrlS), { kind: 'menu' });
    });

    it('routes File > Save from its accelerator to Ctrl+K Ctrl+S while that chord waits (#807)', () => {
        const registry = createCommandRegistry(undefined, 'linux');
        const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;
        for (const command of workbenchCommands(targets)) {
            registry.register(command);
        }
        const dispatcher = createKeyDispatcher();
        const route = (id: string): string | null => routeMenuCommand(dispatcher, id, menuAccelerator(registry.keybindings(id)), 'linux');
        const chords = registry.list().flatMap((command) => registry.keybindings(command.id).map((key) => ({ id: command.id, strokes: parseChord(key, 'linux') })));
        assert.equal(route('file.save'), 'file.save');
        dispatcher.dispatch({ key: 'k', code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, chords, true);
        assert.equal(route('file.save'), 'workbench.openKeybindings');
        assert.equal(route('file.save'), 'file.save');
        // A command without a menu key is never routed.
        assert.equal(route('view.toggleZenMode'), 'view.toggleZenMode');
    });

    it('still runs single-stroke keys', () => {
        const { press } = harness();
        assert.deepEqual(press('Z', 'KeyZ', { ctrl: true, shift: true }), { kind: 'single', id: 'view.other' });
    });
});
