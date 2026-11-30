import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnalysisAction, parseSceneMode, type AnalysisInfo, type SceneModes } from '../src/shared/codexr.ts';
import {
    analysisActionDone, analysisDescription, analysisDetail, analysisStatusLabel, closeAnalysisQuestion, modeLabel, modePicker, withActive,
} from '../src/renderer/codexr/sceneModel.ts';

const MODES: SceneModes = {
    active: 'single',
    modes: [
        { id: 'single', label: 'Classic analysis', enabled: true, reason: null },
        { id: 'dependency-graph', label: 'Dependency graph', enabled: true, reason: null },
        { id: 'historical-compare', label: 'Historical comparison', enabled: false, reason: 'No Git history.' },
    ],
};

const ANALYSIS: AnalysisInfo = {
    id: 'abc123', name: 'proj', targetPath: '/work/proj', targetType: 'directory', analysisMode: 'XR', isDeep: true,
    status: 'monitoring', startedAt: 0, serverId: 'server-3000-1', url: 'http://127.0.0.1:3000/', error: null,
};

describe('scene analysis picker (#399)', () => {
    it('lists the scene\'s analyses in its order, the unavailable ones disabled with their reason', () => {
        const picker = modePicker(MODES);
        assert.equal(picker.visible, true);
        assert.equal(picker.selected, 'single');
        assert.deepEqual(picker.choices.map((choice) => choice.value), ['single', 'dependency-graph', 'historical-compare']);
        assert.deepEqual(picker.choices[2], { value: 'historical-compare', label: 'Historical comparison (unavailable)', disabled: true, title: 'No Git history.' });
    });

    it('selects a placeholder while the scene is on its Analyses menu', () => {
        const picker = modePicker({ ...MODES, active: 'selection' });
        assert.equal(picker.selected, '');
        assert.deepEqual(picker.choices[0], { value: '', label: 'Choose an analysis...', disabled: true, title: 'The scene shows its Analyses menu.' });
        assert.equal(modePicker({ ...MODES, active: null }).selected, '');
    });

    it('hides when the scene offers nothing', () => {
        assert.equal(modePicker(null).visible, false);
        assert.equal(modePicker({ active: null, modes: [] }).visible, false);
    });

    it('follows the scene to another analysis', () => {
        assert.equal(withActive(MODES, 'dependency-graph')?.active, 'dependency-graph');
        assert.equal(withActive(null, 'single'), null);
        assert.equal(modeLabel(MODES, 'dependency-graph'), 'Dependency graph');
        assert.equal(modeLabel(null, 'agent-flow'), 'agent-flow');
    });

    it('takes only a mode-shaped name from the renderer', () => {
        assert.equal(parseSceneMode('dependency-graph'), 'dependency-graph');
        for (const bad of ['', 'Single', 'a b', '../x', 7, null, 'x'.repeat(41)]) {
            assert.throws(() => parseSceneMode(bad), /Unknown analysis/);
        }
    });
});

describe('Active analyses (#399)', () => {
    it('describes a session and its state', () => {
        assert.equal(analysisDescription(ANALYSIS), 'XR · deep · folder');
        assert.equal(analysisDescription({ ...ANALYSIS, analysisMode: 'LivePanel', targetType: 'file', isDeep: false }), 'LivePanel · file');
        assert.equal(analysisStatusLabel(ANALYSIS), 'Running');
        assert.equal(analysisStatusLabel({ ...ANALYSIS, status: 'analyzing' }), 'Analysing');
        assert.equal(analysisDetail(ANALYSIS, 5 * 60_000), 'Running · port 3000 · 5 min');
        assert.equal(analysisDetail({ ...ANALYSIS, url: null, serverId: null, status: 'creating' }, 10_000), 'Starting · just now');
        assert.equal(analysisDetail({ ...ANALYSIS, status: 'error', error: 'Python stopped.' }, 0), 'Failed: Python stopped.');
    });

    it('asks before closing, and says what closing does to a served analysis', () => {
        assert.match(closeAnalysisQuestion(ANALYSIS), /Close the analysis of proj\?\n\nIts server stops/);
        assert.equal(closeAnalysisQuestion({ ...ANALYSIS, serverId: null }), 'Close the analysis of proj?');
        assert.equal(analysisActionDone('close', ANALYSIS), 'The analysis of proj was closed.');
        assert.equal(analysisActionDone('open-browser', ANALYSIS), '');
    });

    it('takes only a known action on a well-formed session id', () => {
        assert.deepEqual(parseAnalysisAction('abc123', 'close'), { sessionId: 'abc123', action: 'close' });
        assert.deepEqual(parseAnalysisAction('abc123', 'open-browser'), { sessionId: 'abc123', action: 'open-browser' });
        assert.throws(() => parseAnalysisAction('abc123', 'delete'), /Unknown analysis action/);
        assert.throws(() => parseAnalysisAction('a/b', 'close'), /Unknown analysis\./);
        assert.throws(() => parseAnalysisAction(undefined, 'close'), /Unknown analysis\./);
    });
});
