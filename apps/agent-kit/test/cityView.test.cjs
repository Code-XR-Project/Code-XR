'use strict';

/**
 * The in-chat city (#1106) rendered by the official MCP Apps host bridge in a
 * real Chromium (test/view/cityViewHarness.cjs). Skipped where no browser is
 * installed (the cross-platform gate sets PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BUNDLE = path.resolve(__dirname, '..', 'dist', 'view', 'cityView.js');
const TEMPLATE = path.resolve(__dirname, '..', 'src', 'view', 'cityView.html');

function browserSkip() {
    if (!fs.existsSync(BUNDLE)) {
        return 'dist/view/cityView.js is not built (npm run build)';
    }
    try {
        require.resolve('playwright');
        return false;
    } catch {
        return 'playwright is not installed';
    }
}

/** Whether Chromium can start here; the gate's runners have Playwright but no browser. */
async function canLaunch() {
    try {
        const browser = await require('playwright').chromium.launch();
        await browser.close();
        return true;
    } catch {
        return false;
    }
}

const skip = browserSkip();

const payload = () => {
    const files = [];
    const folders = ['src/core', 'src/ui', 'lib', 'test'];
    for (let i = 0; i < 80; i++) {
        files.push({ p: `${folders[i % 4]}/file${i}.ts`, lang: i % 3 ? 'TypeScript' : 'Python', loc: 20 + ((i * 37) % 400), cc: (i * 7) % 23, cog: (i * 5) % 30, fn: 1 + (i % 9), mi: 30 + ((i * 11) % 60), heat: (i % 10) / 10 });
    }
    return { project: 'demo', target: '/work/demo', analysedAt: null, sceneUrl: 'http://127.0.0.1:3000', canAct: true, folder: null, files, truncated: 0 };
};

for (const theme of ['light', 'dark']) {
    test(`city view in the MCP Apps bridge (${theme})`, { skip, timeout: 60_000 }, async (t) => {
        if (!await canLaunch()) {
            assert.notEqual(process.env.CODEXR_KIT_REQUIRE_BROWSER, '1', 'Chromium must start where the browser harnesses run');
            t.skip('no Playwright Chromium installed');
            return;
        }
        const { runCityViewHarness } = require('./view/cityViewHarness.cjs');
        const html = fs.readFileSync(TEMPLATE, 'utf8').replace('<!--CODEXR_CITY_SCRIPT-->', () => `<script>${fs.readFileSync(BUNDLE, 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`);
        const report = await runCityViewHarness({ html, theme, toolResult: { content: [{ type: 'text', text: 'city' }], structuredContent: payload() } });
        assert.deepEqual(report.errors, []);
        assert.match(report.title, /demo/);
        assert.equal(report.buildings, 80);
        assert.ok(report.clicked && report.clicked.hit === report.clicked.path, 'hit-testing finds the clicked building');
        assert.match(report.risk, /MEDIUM/);
        assert.equal(report.buildingsAfterRotate, 80);
        const kinds = report.log.map((entry) => entry.kind);
        for (const kind of ['tools/call', 'ui/update-model-context', 'ui/message', 'ui/open-link']) {
            assert.ok(kinds.includes(kind), `the view sent ${kind}`);
        }
        const calls = report.log.filter((entry) => entry.kind === 'tools/call').map((entry) => entry.params.name);
        assert.deepEqual(calls, ['get_file_risk', 'focus_file']);
    });
}
