import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dockReopenTitle, formatDockHidden, parseDockHidden } from '../src/renderer/agentFirst/agentWorkbenchModel.ts';
import { createFirstRunGate, nextGuidePhase, tourGateOf } from '../src/renderer/tour/firstRunGate.ts';
import { DEFAULT_KEYBINDING_IDS, defaultKeybindings } from '../src/shared/defaultKeybindings.ts';
import { canonicalKeybinding } from '../src/shared/keybindings.ts';

describe('the live analysis column (#532)', () => {
    it('is shown unless it was hidden on purpose, and round-trips', () => {
        assert.equal(parseDockHidden(null), false);
        assert.equal(parseDockHidden(undefined), false);
        assert.equal(parseDockHidden('nonsense'), false);
        assert.equal(parseDockHidden('false'), false);
        assert.equal(parseDockHidden('true'), true);
        for (const hidden of [true, false]) {
            assert.equal(parseDockHidden(formatDockHidden(hidden)), hidden);
        }
    });

    it('names the reopen tab, with its key when it has one', () => {
        assert.equal(dockReopenTitle(''), 'Show the live analysis column');
        assert.equal(dockReopenTitle('Ctrl+Alt+B'), 'Show the live analysis column (Ctrl+Alt+B)');
    });

    it('toggles with Ctrl/Cmd+Alt+B on every OS, a key no other built-in command has', () => {
        for (const platform of ['linux', 'win32', 'darwin']) {
            const [primary] = defaultKeybindings('layout.toggleLiveAnalysis', platform);
            assert.equal(primary, 'CmdOrCtrl+Alt+B');
            const mine = canonicalKeybinding(primary ?? '', platform);
            for (const id of DEFAULT_KEYBINDING_IDS.filter((other) => other !== 'layout.toggleLiveAnalysis')) {
                for (const binding of defaultKeybindings(id, platform)) {
                    assert.notEqual(canonicalKeybinding(binding, platform), mine, `${platform}: ${id} has it too`);
                    assert.notEqual(canonicalKeybinding(binding, platform)?.split(' ')[0], mine, `${platform}: ${id} starts a chord with it`);
                }
            }
        }
    });
});

describe('the first run in order (#532)', () => {
    it('lets the tour start once the guide is absent or closed, never after a dismissal', () => {
        assert.equal(tourGateOf('pending'), 'wait');
        assert.equal(tourGateOf('open'), 'wait');
        assert.equal(tourGateOf('absent'), 'go');
        assert.equal(tourGateOf('closed'), 'go');
        assert.equal(tourGateOf('dismissed'), 'never');
    });

    it('keeps a decided first run decided', () => {
        assert.equal(nextGuidePhase('pending', 'open'), 'open');
        assert.equal(nextGuidePhase('open', 'closed'), 'closed');
        assert.equal(nextGuidePhase('open', 'dismissed'), 'dismissed');
        assert.equal(nextGuidePhase('closed', 'open'), 'closed');
        assert.equal(nextGuidePhase('closed', 'dismissed'), 'closed');
        assert.equal(nextGuidePhase('dismissed', 'closed'), 'dismissed');
        // A guide opened later from the palette does not hold the tour back.
        assert.equal(nextGuidePhase('absent', 'open'), 'absent');
    });

    it('holds the tour until the guide closes', () => {
        const gate = createFirstRunGate();
        let started = 0;
        gate.whenTourMayStart(() => started++);
        assert.equal(started, 0, 'nothing is known about the guide yet');
        gate.guide('open');
        assert.equal(started, 0);
        gate.guide('closed');
        assert.equal(started, 1);
        gate.guide('closed');
        assert.equal(started, 1, 'it starts once');
        gate.whenTourMayStart(() => started++);
        assert.equal(started, 2, 'a late request runs at once');
    });

    it('starts the tour at once when the guide does not open', () => {
        const gate = createFirstRunGate();
        gate.guide('absent');
        let started = false;
        gate.whenTourMayStart(() => {
            started = true;
        });
        assert.equal(started, true);
    });

    it('drops the tour and reports once when the guide is dismissed', () => {
        let dismissed = 0;
        const gate = createFirstRunGate({ onDismissed: () => dismissed++ });
        let started = false;
        gate.whenTourMayStart(() => {
            started = true;
        });
        gate.guide('open');
        gate.guide('dismissed');
        gate.guide('closed');
        gate.guide('dismissed');
        gate.whenTourMayStart(() => {
            started = true;
        });
        assert.equal(started, false);
        assert.equal(dismissed, 1);
        assert.equal(gate.phase, 'dismissed');
    });
});
