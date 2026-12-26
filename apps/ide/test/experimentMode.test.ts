// #1027: experiment mode in the IDE. The study logic is the shared
// package's (tested in the extension's suite, experimentModePackage.test.cjs);
// here: the IPC contract, the page's messages checked by the shared
// validator, and the wiring in main and the renderer that the study's
// validity depends on (the scene gate, prompts counted by length only).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXPERIMENT_IPC_CHANNELS, EXPERIMENT_IPC_EVENTS, RENDERER_EXPERIMENT_EVENTS } from '../src/shared/experiment.ts';
import { ALLOWED_IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import { toViewMessage } from '@codexr/experiment-mode/viewModel.js';
import { ENV_FIELDS } from '@codexr/experiment-mode/session.js';
import { exampleProtocol } from '@codexr/experiment-mode/exampleProtocol.js';
import { validateProtocol } from '@codexr/experiment-mode/protocol.js';
import { en as messagesEn } from '../src/shared/i18n/messages.en.ts';
import { es as messagesEs } from '../src/shared/i18n/messages.es.ts';

const SRC = join(import.meta.dirname, '..', 'src');
const read = (file: string): string => readFileSync(join(SRC, file), 'utf8');

describe('experiment mode in the IDE (#1027)', () => {
    it('its channels and events are in the IPC contract', () => {
        for (const channel of Object.values(EXPERIMENT_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        const events = new Set<string>(Object.values(IPC_EVENTS));
        for (const event of Object.values(EXPERIMENT_IPC_EVENTS)) {
            assert.ok(events.has(event), event);
        }
    });

    it('the renderer may report only what it alone sees, and only kinds the package knows', () => {
        assert.deepEqual([...RENDERER_EXPERIMENT_EVENTS].sort(), ['file.opened', 'scene.hidden', 'scene.shown']);
        for (const kind of RENDERER_EXPERIMENT_EVENTS) {
            assert.ok(kind in ENV_FIELDS, kind);
        }
    });

    it('the page\'s messages are checked field by field', () => {
        assert.deepEqual(toViewMessage({ type: 'start', participantId: 'P01', groupIndex: 2 }), { type: 'start', participantId: 'P01', groupIndex: 2 });
        assert.equal(toViewMessage({ type: 'start', participantId: 'P01', groupIndex: -1 }), null);
        assert.equal(toViewMessage({ type: 'action', action: { type: 'answer', value: 42 } }), null);
        assert.equal(toViewMessage({ type: 'action', action: { type: 'env', kind: 'agent.prompt' } }), null, 'events never come from the view');
        assert.deepEqual(toViewMessage({ type: 'action', action: { type: 'questionnaire', id: 'sus', responses: { sus1: 3, sus2: { nested: true } } } }), { type: 'action', action: { type: 'questionnaire', id: 'sus', responses: { sus1: 3 } } });
        assert.equal(toViewMessage({ type: 'deleteSession', id: '../../etc/passwd' }), null);
        assert.equal(toViewMessage('export'), null);
        assert.deepEqual(toViewMessage({ type: 'export' }), { type: 'export' });
    });

    it('the example protocol loads through the alias the bundles use', () => {
        assert.equal(validateProtocol(exampleProtocol('es')).ok, true);
    });

    it('main refuses Code-XR views while the condition turns them off, and counts prompts by length only', () => {
        const ipc = read('main/analysis/analysisIpc.ts');
        for (const channel of ['analysisAnalyse', 'analysisEnterXr', 'analysisAnalyzeInScene']) {
            const start = ipc.indexOf(`handle(IPC_CHANNELS.${channel},`);
            assert.ok(start >= 0, channel);
            assert.match(ipc.slice(start, start + 700), /assertSceneAllowed\(\)|sceneAllowed\(\)/, `${channel} asks the experiment gate`);
        }
        assert.match(read('main/ipc.ts'), /record\('agent\.prompt', \{ chars: typeof args\[1\] === 'string' \? args\[1\]\.length : 0 \}\)/);
        assert.doesNotMatch(read('main/experiment/experimentHost.ts'), /fetch\(|https?:\/\//, 'experiment mode never goes to the network');
    });

    it('the renderer reports files and the scene panel, and closes the scene when the views are off', () => {
        const main = read('renderer/main.ts');
        assert.match(main, /experimentPanel\?\.fileOpened\(path\)/);
        assert.match(main, /experimentPanel\?\.sceneVisible\(visible\)/);
        assert.match(main, /onSceneAllowed: \(allowed\) => \{\s*if \(!allowed && openScene\) \{\s*scenePanel\.close\(\);/);
    });

    it('#1050: a condition without the views starts no automatic analysis, launch animation or toast', () => {
        const runView = read('renderer/analysisRunView.ts');
        // The check comes before anything the start shows.
        const start = runView.indexOf('function start(automatic: boolean');
        const gate = runView.indexOf("callbacks.autoAllowed?.() === false", start);
        assert.ok(gate > start && gate < runView.indexOf('callbacks.onStarted?.(title, automatic)', start), 'auto start is gated before onStarted');
        // A start main skips anyway (a race with the condition) ends quietly instead of leaving the overlay up.
        assert.match(runView, /result\.reason === 'skipped'[\s\S]{0,120}callbacks\.onFinished\?\.\(false, result\.message, true\)/);
        assert.match(read('main/analysis/analysisIpc.ts'), /auto && !experiment\.sceneAllowed\(\)\) \{\s*return \{ ok: false, reason: 'skipped'/);
        const main = read('renderer/main.ts');
        assert.match(main, /autoAllowed: \(\) => experimentPanel\?\.sceneAllowed\(\) \?\? true/);
        assert.match(main, /if \(!ok && !quiet\) \{\s*notifications\.notify\('error'/);
    });

    it('speaks both languages', () => {
        const en = Object.keys(messagesEn).filter((key) => key.startsWith('experiment.'));
        assert.ok(en.length >= 8);
        for (const key of en) {
            assert.ok(key in messagesEs, key);
        }
    });
});
