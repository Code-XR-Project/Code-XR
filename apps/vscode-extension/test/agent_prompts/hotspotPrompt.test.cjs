const test = require('node:test');
const assert = require('node:assert/strict');
const { hotspotPrompt, topHotspot, functionAtLine, codeSpan, DEFAULT_HOTSPOT_INTENT } = require('../../out/core/agent-prompts/hotspotPrompt.js');

// #514: the "Ask agent" templates live in the core so this extension's chat can reuse them (the IDE tests them in depth).
const files = [
    { path: 'src/a.ts', functions: [{ name: 'outer', lineStart: 1, lineEnd: 40, lineCount: 30, complexity: 4, parameters: 2 }, { name: 'inner', lineStart: 10, lineEnd: 20, lineCount: 8, complexity: 2, parameters: 0 }] },
    { path: 'src/b.ts', functions: [{ name: 'parseConfig', lineStart: 12, lineEnd: 88, lineCount: 64, complexity: 27, parameters: 3 }] },
];

test('the core drafts a host-neutral English prompt about the top hotspot (#514)', () => {
    const target = topHotspot(files);
    assert.equal(target.name, 'parseConfig');
    assert.equal(DEFAULT_HOTSPOT_INTENT, 'refactor');
    const text = hotspotPrompt(target);
    assert.match(text, /^Refactor the function `parseConfig` in `src\/b\.ts` \(lines 12-88\) to reduce its complexity\./);
    assert.match(text, /- Cyclomatic complexity \(CCN\): 27\n- Lines of code \(NLOC\): 64\n- Parameters: 3/);
    assert.match(hotspotPrompt(target, 'explain'), /^Explain what the function/);
    assert.match(hotspotPrompt(target, 'tests'), /^Add unit tests for the function/);
});

test('functionAtLine picks the innermost function and codeSpan survives backticks', () => {
    assert.equal(functionAtLine(files[0].functions, 15).name, 'inner');
    assert.equal(functionAtLine(files[0].functions, 41), null);
    assert.equal(codeSpan('a`b'), '`` a`b ``');
});
