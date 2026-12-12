// CI12 (#404): the welcome card and the guided tour's model: the steps and
// how Next / Back / Skip move through those that apply, when the welcome
// opens on its own, the keys, and where the popover goes beside its target.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    currentStep, overlaps, placePopover, reduceTour, shouldAutoStartTour, spotlightRect, stepPosition,
    TOUR_CLOSED, TOUR_STEP_IDS, tourKeyAction, type Rect, type Side, type StepApplies, type TourState, type TourStepId,
} from '../src/renderer/tour/tourModel.ts';
import { fillTourString, paletteKeys, TOUR_STRINGS } from '../src/renderer/tour/tourStrings.ts';
import { IDE_COMMANDS } from '../src/shared/api.ts';
import { SETTINGS } from '../src/shared/settings.ts';

const all: StepApplies = () => true;
const without = (...ids: TourStepId[]): StepApplies => (id) => !ids.includes(id);

function walk(applies: StepApplies): TourStepId[] {
    let state = reduceTour(TOUR_CLOSED, { type: 'open' }, applies).state;
    state = reduceTour(state, { type: 'begin' }, applies).state;
    const seen: TourStepId[] = [];
    while (state.phase === 'step') {
        const id = currentStep(state);
        assert.ok(id);
        seen.push(id);
        state = reduceTour(state, { type: 'next' }, applies).state;
    }
    return seen;
}

describe('guided tour: state (CI12)', () => {
    it('shows the workbench in the order the story names', () => {
        assert.deepEqual([...TOUR_STEP_IDS], ['activity-bar', 'chats', 'explorer', 'codexr', 'editor', 'live', 'status-bar', 'palette']);
    });

    it('opens on the welcome, and Take the tour goes to the first step', () => {
        const welcome = reduceTour(TOUR_CLOSED, { type: 'open' }, all);
        assert.equal(welcome.state.phase, 'welcome');
        assert.equal(currentStep(welcome.state), null);
        const first = reduceTour(welcome.state, { type: 'begin' }, all);
        assert.equal(currentStep(first.state), 'activity-bar');
        assert.equal(first.ended, null);
        // Next (or Enter, or the right arrow) on the welcome also begins.
        assert.equal(currentStep(reduceTour(welcome.state, { type: 'next' }, all).state), 'activity-bar');
    });

    it('walks every step with Next and completes after the last one', () => {
        assert.deepEqual(walk(all), [...TOUR_STEP_IDS]);
        const last: TourState = { phase: 'step', index: TOUR_STEP_IDS.length - 1 };
        const done = reduceTour(last, { type: 'next' }, all);
        assert.deepEqual(done.state, TOUR_CLOSED);
        assert.equal(done.ended, 'completed');
    });

    it('skips the steps whose part is missing in the layout, both ways', () => {
        // Live analysis column hidden and no scene open.
        assert.deepEqual(walk(without('live')), ['activity-bar', 'chats', 'explorer', 'codexr', 'editor', 'status-bar', 'palette']);
        const statusBar: TourState = { phase: 'step', index: TOUR_STEP_IDS.indexOf('status-bar') };
        assert.equal(currentStep(reduceTour(statusBar, { type: 'back' }, without('live')).state), 'editor');
        // A missing first step: the tour begins at the next one, and Back stops there.
        const begun = reduceTour({ phase: 'welcome', index: -1 }, { type: 'begin' }, without('activity-bar'));
        assert.equal(currentStep(begun.state), 'chats');
        assert.equal(reduceTour(begun.state, { type: 'back' }, without('activity-bar')).state, begun.state);
    });

    it('Back goes to the previous step and does nothing on the first or on the welcome', () => {
        const editor: TourState = { phase: 'step', index: TOUR_STEP_IDS.indexOf('editor') };
        assert.equal(currentStep(reduceTour(editor, { type: 'back' }, all).state), 'codexr');
        const first: TourState = { phase: 'step', index: 0 };
        assert.equal(reduceTour(first, { type: 'back' }, all).state, first);
        const welcome: TourState = { phase: 'welcome', index: -1 };
        assert.equal(reduceTour(welcome, { type: 'back' }, all).state, welcome);
    });

    it('Skip closes from the welcome or any step, and says it was skipped', () => {
        for (const state of [{ phase: 'welcome', index: -1 }, { phase: 'step', index: 3 }] as const) {
            const skipped = reduceTour(state, { type: 'skip' }, all);
            assert.deepEqual(skipped.state, TOUR_CLOSED);
            assert.equal(skipped.ended, 'skipped');
        }
        assert.equal(reduceTour(TOUR_CLOSED, { type: 'skip' }, all).ended, null);
    });

    it('completes at once when no step applies', () => {
        const none = reduceTour({ phase: 'welcome', index: -1 }, { type: 'begin' }, () => false);
        assert.deepEqual(none.state, TOUR_CLOSED);
        assert.equal(none.ended, 'completed');
    });

    it('counts the steps that apply', () => {
        const applies = without('live');
        const editor: TourState = { phase: 'step', index: TOUR_STEP_IDS.indexOf('editor') };
        assert.deepEqual(stepPosition(editor, applies), { current: 5, total: 7, isFirst: false, isLast: false });
        const palette: TourState = { phase: 'step', index: TOUR_STEP_IDS.indexOf('palette') };
        assert.deepEqual(stepPosition(palette, applies), { current: 7, total: 7, isFirst: false, isLast: true });
        assert.equal(stepPosition({ phase: 'step', index: 0 }, all).isFirst, true);
    });

    it('opens on its own only while the setting allows it and it was never taken or skipped', () => {
        assert.equal(shouldAutoStartTour({ enabled: true, done: null }), true);
        assert.equal(shouldAutoStartTour({ enabled: true, done: 'completed' }), false);
        assert.equal(shouldAutoStartTour({ enabled: true, done: 'skipped' }), false);
        assert.equal(shouldAutoStartTour({ enabled: false, done: null }), false);
    });

    it('maps the keys: Esc skips, the arrows move, Enter is Next except on a button', () => {
        assert.equal(tourKeyAction('Escape', false), 'skip');
        assert.equal(tourKeyAction('Escape', true), 'skip');
        assert.equal(tourKeyAction('ArrowRight', true), 'next');
        assert.equal(tourKeyAction('ArrowLeft', true), 'back');
        assert.equal(tourKeyAction('Enter', false), 'next');
        assert.equal(tourKeyAction('Enter', true), null);
        assert.equal(tourKeyAction('a', false), null);
    });
});

describe('guided tour: placement (CI12)', () => {
    const viewport = { width: 1440, height: 900 };
    const size = { width: 340, height: 180 };
    const base = { size, viewport, gap: 14, margin: 12, minWidth: 240 };
    const card = (placement: { left: number; top: number; width: number }, height = size.height): Rect => ({ left: placement.left, top: placement.top, width: placement.width, height });
    const inside = (rect: Rect, view = viewport, margin = 12): boolean =>
        rect.left >= margin - 0.001 && rect.top >= margin - 0.001 && rect.left + rect.width <= view.width - margin + 0.001 && rect.top + rect.height <= view.height - margin + 0.001;

    // The workbench at 1440x900 in the agent layout: activity bar, side bar, editor, dock, status bar.
    const targets: Record<string, { rect: Rect; prefer: readonly Side[] }> = {
        activity: { rect: { left: 0, top: 0, width: 48, height: 876 }, prefer: ['right'] },
        sideBar: { rect: { left: 48, top: 0, width: 300, height: 876 }, prefer: ['right', 'bottom'] },
        editor: { rect: { left: 348, top: 0, width: 600, height: 876 }, prefer: ['left', 'right'] },
        dock: { rect: { left: 948, top: 0, width: 492, height: 876 }, prefer: ['left', 'bottom'] },
        statusBar: { rect: { left: 0, top: 876, width: 1440, height: 24 }, prefer: ['top'] },
    };

    for (const [name, { rect, prefer }] of Object.entries(targets)) {
        it(`never covers the ${name} and stays inside the window`, () => {
            const placement = placePopover({ ...base, target: rect, prefer });
            assert.notEqual(placement.side, 'inside');
            assert.equal(overlaps(card(placement), rect), false, JSON.stringify(placement));
            assert.ok(inside(card(placement)), JSON.stringify(placement));
        });
    }

    it('takes the first preferred side with room, and the next when it has none', () => {
        assert.equal(placePopover({ ...base, target: targets['sideBar']!.rect, prefer: ['right'] }).side, 'right');
        // Nothing to the left of the activity bar.
        assert.equal(placePopover({ ...base, target: targets['activity']!.rect, prefer: ['left', 'right'] }).side, 'right');
        // A dock at the window's right edge: the card goes to its left.
        const dock = placePopover({ ...base, target: targets['dock']!.rect, prefer: ['right', 'left'] });
        assert.equal(dock.side, 'left');
        assert.equal(dock.left + dock.width, 948 - 14);
    });

    it('narrows the card to fit beside its target, down to the minimum width', () => {
        // Live analysis column hidden: the editor runs from the side bar to the window's edge; 268px are left of it.
        const editor: Rect = { left: 294, top: 0, width: 1146, height: 876 };
        const placement = placePopover({ ...base, target: editor, prefer: ['left', 'right'] });
        assert.equal(placement.side, 'left');
        assert.equal(placement.width, 294 - 14 - 12);
        assert.equal(overlaps(card(placement), editor), false);
    });

    it('falls back to a corner of a target that leaves no room anywhere', () => {
        const editor: Rect = { left: 48, top: 0, width: 1392, height: 876 };
        const placement = placePopover({ ...base, target: editor, prefer: ['left', 'right'] });
        assert.equal(placement.side, 'inside');
        assert.ok(inside(card(placement)));
    });

    it('centres a step without a target, and keeps the card inside a small window', () => {
        const centred = placePopover({ ...base, target: null, prefer: [] });
        assert.equal(centred.side, 'center');
        assert.equal(centred.left, (1440 - 340) / 2);
        const small = { width: 320, height: 400 };
        const narrow = placePopover({ ...base, viewport: small, target: null, prefer: [] });
        assert.ok(inside(card(narrow), small));
    });

    it('slides the card along its side to stay on screen', () => {
        // A short target at the bottom of the window: the card is lifted to fit.
        const low: Rect = { left: 48, top: 820, width: 300, height: 40 };
        const placement = placePopover({ ...base, target: low, prefer: ['right'] });
        assert.equal(placement.top, 900 - 12 - 180);
        assert.ok(inside(card(placement)));
    });

    it('grows the spotlight around its target and keeps it in the window', () => {
        assert.deepEqual(spotlightRect({ left: 100, top: 100, width: 50, height: 20 }, 4, viewport), { left: 96, top: 96, width: 58, height: 28 });
        assert.deepEqual(spotlightRect({ left: 0, top: 876, width: 1440, height: 24 }, 4, viewport, 2), { left: 2, top: 872, width: 1436, height: 26 });
    });
});

describe('guided tour: strings and wiring (CI12)', () => {
    it('has a title and a text for every step, in one module', () => {
        for (const id of TOUR_STEP_IDS) {
            assert.ok(TOUR_STRINGS.steps[id].title.length > 0);
            assert.ok(TOUR_STRINGS.steps[id].text.length > 0);
        }
        assert.equal(fillTourString(TOUR_STRINGS.counter, { current: 2, total: 8 }), 'Step 2 of 8');
        assert.match(fillTourString(TOUR_STRINGS.steps.palette.text, { keys: paletteKeys('darwin') }), /Cmd\+Shift\+P/);
        assert.match(paletteKeys('win32'), /Ctrl\+Shift\+P/);
    });

    it('keeps the copy in the strings module, not in the view', () => {
        const view = readFileSync(new URL('../src/renderer/tour/tourView.ts', import.meta.url), 'utf8');
        for (const words of ['Take the tour', 'Welcome to', 'Skip tour', 'Next', 'Done']) {
            assert.ok(!view.includes(`'${words}'`), `"${words}" is written in tourView.ts`);
        }
    });

    it('is a menu command and a setting the smoke run turns off', () => {
        assert.ok((IDE_COMMANDS as readonly string[]).includes('help.startTour'));
        const template = readFileSync(new URL('../src/main/menuTemplate.ts', import.meta.url), 'utf8');
        assert.match(template, /command\(t\('menu\.startTour'\), 'help\.startTour'\)/);
        assert.equal(SETTINGS.find((setting) => setting.key === 'workbench.welcomeTour')?.default, true);
        // #482: the boot sequence both shells share.
        const boot = readFileSync(new URL('../src/main/boot.ts', import.meta.url), 'utf8');
        assert.match(boot, /'workbench\.welcomeTour': false/);
    });
});
