import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PAUSED_FEATURES as CORE_PAUSED } from '@codexr/core/analysis/launch/pausedFeatures';
import { PAUSED_FEATURES, isFeaturePaused } from '../src/shared/pausedFeatures.ts';
import { toRevealOptions } from '../src/shared/riskLens.ts';
import { SETTINGS, resolveSettings } from '../src/shared/settings.ts';
import { settingCategories } from '../src/renderer/settings/settingsModel.ts';

/** #1113: Code Forecast and Alternative futures are paused to focus on Agent Flow. */
describe('paused features in the IDE', () => {
    it('the renderer mirror equals the shared core switch', () => {
        assert.deepEqual({ ...PAUSED_FEATURES }, { ...CORE_PAUSED });
        assert.equal(isFeaturePaused('forecast'), true);
        assert.equal(isFeaturePaused('futures'), true);
    });

    it('a reveal never asks the scene for the paused Code Forecast; the other analyses still go through', () => {
        assert.deepEqual(toRevealOptions({ mode: 'forecast' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'forecast', tour: true }), {});
        assert.deepEqual(toRevealOptions({ mode: 'forecast', team: 'replay' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'dependency-graph' }), { mode: 'dependency-graph' });
    });

    it('the Settings editor shows no Team category while the forecast is paused (the settings keep their defaults)', () => {
        assert.ok(SETTINGS.some((setting) => setting.category === 'Team'), 'the definitions stay');
        const snapshot = resolveSettings({}, null);
        const ids = settingCategories(snapshot, 'user').map((category) => category.id);
        assert.equal(ids.includes('Team'), false);
        assert.ok(ids.includes('Voice'), 'the other scene settings stay');
    });
});
