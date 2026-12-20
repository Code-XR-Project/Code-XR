'use strict';

/**
 * Renders the in-chat city (#1106) the way an MCP Apps host does, and drives
 * it like a person: the official host bridge of the MCP Apps SDK (AppBridge,
 * vendored in test/vendor/app-bridge-host.js) loads the `ui://codexr/city`
 * HTML into a sandboxed iframe (`allow-scripts` only, opaque origin, a CSP
 * with no network), sends the tool result, and answers the view's calls.
 *
 *   node test/view/cityViewHarness.cjs --resource <file.html> --payload <file.json> [--shots <dir>]
 *
 * Exported as `runCityViewHarness` for test/cityView.test.cjs.
 */
const fs = require('node:fs');
const path = require('node:path');

const BRIDGE = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'app-bridge-host.js'), 'utf8');

function hostPage(theme) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>body{margin:0;background:${theme === 'dark' ? '#0f1115' : '#ffffff'};font:13px system-ui}
#frame{width:760px;height:640px;border:1px solid #8884;border-radius:10px;display:block;margin:16px}</style>
</head><body><iframe id="frame" sandbox="allow-scripts"></iframe>
<script>${BRIDGE}</script>
<script>
window.hostLog = [];
window.startHost = async (html, theme, toolResult, riskText) => {
  const iframe = document.getElementById('frame');
  const csp = "<meta http-equiv=\\"Content-Security-Policy\\" content=\\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'\\">";
  const { AppBridge, PostMessageTransport } = window.McpAppsHost;
  const bridge = new AppBridge(null, { name: 'harness-host', version: '1.0.0' }, { openLinks: {}, serverTools: {}, updateModelContext: { text: {} }, message: { text: {} } }, {
    hostContext: { theme, displayMode: 'inline', availableDisplayModes: ['inline'], containerDimensions: { maxHeight: 900, width: 760 } },
  });
  bridge.oncalltool = async (params) => {
    window.hostLog.push({ kind: 'tools/call', params });
    if (params.name === 'get_file_risk') {
      return { content: [{ type: 'text', text: riskText.replace('{path}', params.arguments.path) }] };
    }
    return { content: [{ type: 'text', text: 'ok' }] };
  };
  bridge.onmessage = async (params) => { window.hostLog.push({ kind: 'ui/message', params }); return {}; };
  bridge.onopenlink = async (params) => { window.hostLog.push({ kind: 'ui/open-link', params }); return {}; };
  bridge.onupdatemodelcontext = async (params) => { window.hostLog.push({ kind: 'ui/update-model-context', params }); return {}; };
  bridge.onsizechange = (params) => { window.hostLog.push({ kind: 'size', params }); };
  const initialized = new Promise((resolve) => { bridge.oninitialized = resolve; });
  // As a real host does: the bridge listens before the view loads, so the view's ui/initialize is heard.
  await bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
  iframe.srcdoc = html.replace('<head>', '<head>' + csp);
  await initialized;
  await bridge.sendToolInput({ arguments: {} });
  await bridge.sendToolResult(toolResult);
  window.hostLog.push({ kind: 'initialized' });
};
</script></body></html>`;
}

async function runCityViewHarness({ html, toolResult, theme = 'light', shotsDir = null, riskText = 'Risk of {path}: MEDIUM\nBe careful because it is complex.' }) {
    const { chromium } = require('playwright');
    const browser = await chromium.launch();
    const report = { errors: [], log: [], shots: [] };
    try {
        const page = await browser.newPage({ viewport: { width: 800, height: 700 }, deviceScaleFactor: 1 });
        page.on('pageerror', (error) => report.errors.push(String(error)));
        page.on('console', (message) => {
            if (message.type() === 'error') {
                report.errors.push(message.text());
            }
        });
        await page.setContent(hostPage(theme));
        await page.evaluate(([source, mode, result, risk]) => window.startHost(source, mode, result, risk), [html, theme, toolResult, riskText]);
        const frame = page.frameLocator('#frame');
        await page.waitForFunction(() => window.hostLog.some((entry) => entry.kind === 'initialized'));
        await frame.locator('#title').waitFor();
        await page.waitForTimeout(400);
        const inner = page.frames().find((candidate) => candidate !== page.mainFrame());
        report.title = await frame.locator('#title').textContent();
        report.summary = await frame.locator('#summary').textContent();
        report.status = (await frame.locator('#status').isVisible()) ? await frame.locator('#status').textContent() : '';
        report.buildings = await inner.evaluate(() => window.__codexrCity.state.polygons.length);
        report.openXrVisible = await frame.locator('#openXr').isVisible();
        if (shotsDir) {
            fs.mkdirSync(shotsDir, { recursive: true });
            const file = path.join(shotsDir, `city-${theme}.png`);
            await page.locator('#frame').screenshot({ path: file });
            report.shots.push(file);
        }
        // Click the tallest visible building: find a point inside its top face.
        const point = await inner.evaluate(() => {
            const city = window.__codexrCity;
            const target = city.state.polygons.slice().sort((a, b) => (b.file.cc || 0) - (a.file.cc || 0))[0];
            if (!target) {
                return null;
            }
            const top = target.faces[target.faces.length - 1];
            const x = top.reduce((sum, p) => sum + p.x, 0) / top.length;
            const y = top.reduce((sum, p) => sum + p.y, 0) / top.length;
            return { x, y, path: target.file.p, hit: city.fileAt(x, y)?.p ?? null };
        });
        report.clicked = point;
        if (point) {
            const canvas = frame.locator('#city');
            await canvas.hover({ position: { x: point.x, y: point.y } });
            report.tooltip = await frame.locator('#tooltip').textContent();
            await canvas.click({ position: { x: point.x, y: point.y } });
            await frame.locator('#details').waitFor();
            await page.waitForFunction(() => window.hostLog.some((entry) => entry.kind === 'tools/call'));
            await page.waitForTimeout(300);
            report.risk = await frame.locator('#risk').textContent();
            report.focusVisible = await frame.locator('#focus').isVisible();
            if (shotsDir) {
                const file = path.join(shotsDir, `city-${theme}-selected.png`);
                await page.locator('#frame').screenshot({ path: file });
                report.shots.push(file);
            }
            await frame.locator('#ask').click();
            if (report.openXrVisible) {
                await frame.locator('#openXr').click();
            }
            if (report.focusVisible) {
                await frame.locator('#focus').click();
            }
            await page.waitForTimeout(300);
            // Rotate a quarter turn: the same buildings, redrawn.
            await frame.locator('#rotate').click();
            report.buildingsAfterRotate = await inner.evaluate(() => window.__codexrCity.state.polygons.length);
        }
        report.log = await page.evaluate(() => window.hostLog);
        return report;
    } finally {
        await browser.close();
    }
}

module.exports = { runCityViewHarness };

if (require.main === module) {
    const arg = (name) => {
        const index = process.argv.indexOf(`--${name}`);
        return index > 0 ? process.argv[index + 1] : undefined;
    };
    const html = fs.readFileSync(arg('resource'), 'utf8');
    const payload = JSON.parse(fs.readFileSync(arg('payload'), 'utf8'));
    const shots = arg('shots') ?? null;
    (async () => {
        for (const theme of ['light', 'dark']) {
            const report = await runCityViewHarness({ html, toolResult: { content: [{ type: 'text', text: 'city' }], structuredContent: payload }, theme, shotsDir: shots });
            console.log(JSON.stringify({ theme, ...report, log: report.log.map((entry) => entry.kind) }, null, 2));
        }
    })().catch((error) => {
        console.error(error);
        process.exit(1);
    });
}
