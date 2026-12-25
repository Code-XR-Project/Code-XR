'use strict';

/** An analysis that fails or takes long (#1314): said at once, and the process goes on. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, core } = require('./helpers/runtimeHarness.cjs');

test('#1314 a failed analysis is told at once with its reason, a long one is waited for, and the next one opens', async (t) => {
    const kit = await createRuntime();
    t.after(kit.close);
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const { UnifiedSessionRegistry } = core('analysis/session/sessionRegistry.ts');
    const works = AnalysisOrchestrator.orchestrateAnalysis;

    // As the core does: the error stays in the session, and the call ends as any other.
    AnalysisOrchestrator.orchestrateAnalysis = async (target) => {
        UnifiedSessionRegistry.getInstance(null).getAllSessions().push({ id: 'failed', targetPath: target, analysisMode: 'XR', status: 'error', error: 'No module named codexr', startTime: new Date() });
    };
    const started = Date.now();
    await assert.rejects(kit.analyze(), /^AgentActionError: The analysis failed: No module named codexr$/);
    assert.ok(Date.now() - started < 900, `after ${Date.now() - started} ms`);

    AnalysisOrchestrator.orchestrateAnalysis = async () => { throw new Error('unsupported'); };
    await assert.rejects(kit.analyze(), /The analysis failed: unsupported/);

    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => {
        await new Promise((resolve) => { setTimeout(resolve, 1300); });
        return works(...args);
    };
    assert.equal((await kit.analyze()).files, 2);
});
