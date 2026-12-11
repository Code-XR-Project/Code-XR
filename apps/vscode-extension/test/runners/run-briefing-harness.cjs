'use strict';

/**
 * Project briefing harness (#646): builds the briefing of a REAL analysis
 * folder with the compiled core (the same readers and builder the VS Code
 * command and get_project_briefing use), renders the shared panel page in
 * Playwright Chromium under VS Code's Light+ and Dark+ theme variables (what
 * a webview receives), checks the cards and the actions, and takes
 * screenshots.
 *
 *   npm run compile-tests
 *   node test/runners/run-briefing-harness.cjs [--analysis <dir>] [--out <dir>] [--limit 8] [--locale es]
 *
 * Without --analysis it reads the agent-context fixture. A real analysis of
 * this repository: test/manual/agent-context/buildDemoAnalysis.cjs plus
 * test/manual/buildEvolutionAnomalyShowcase.cjs into one folder.
 * Screenshots go to --out (default output/briefing-harness). --locale es
 * renders the Spanish page (what VS Code in Spanish shows, N29) and checks
 * its language, its buttons and that file paths stay untranslated.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const projectRoot = path.resolve(__dirname, '..', '..');
const core = (folder, name) => require(path.join(projectRoot, 'out', 'core', folder, name));
const { readRiskSources } = core('agent-context', 'riskLens.js');
const { buildProjectBriefing } = core('briefing', 'projectBriefing.js');
const { briefingPageHtml } = core('briefing', 'briefingPage.js');

function argument(name, fallback) {
    const index = process.argv.indexOf(`--${name}`);
    return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

/** A subset of the variables VS Code puts on a webview's <html> for its default themes. */
const THEMES = {
    light: {
        bodyClass: 'vscode-light',
        vars: {
            '--vscode-font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Ubuntu, sans-serif', '--vscode-font-size': '13px',
            '--vscode-editor-font-family': '"Droid Sans Mono", "DejaVu Sans Mono", monospace',
            '--vscode-editor-background': '#ffffff', '--vscode-foreground': '#3b3b3b', '--vscode-descriptionForeground': '#717171',
            '--vscode-editorWidget-background': '#f8f8f8', '--vscode-widget-border': '#d4d4d4', '--vscode-panel-border': '#e5e5e5',
            '--vscode-list-hoverBackground': '#f2f2f2', '--vscode-button-background': '#005fb8', '--vscode-button-foreground': '#ffffff',
            '--vscode-button-hoverBackground': '#0258a8', '--vscode-focusBorder': '#005fb8',
            '--vscode-charts-red': '#e51400', '--vscode-charts-orange': '#d18616', '--vscode-charts-yellow': '#bf8803',
            '--vscode-charts-blue': '#1a85ff', '--vscode-charts-purple': '#652d90', '--vscode-charts-green': '#388a34',
        },
    },
    dark: {
        bodyClass: 'vscode-dark',
        vars: {
            '--vscode-font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Ubuntu, sans-serif', '--vscode-font-size': '13px',
            '--vscode-editor-font-family': '"Droid Sans Mono", "DejaVu Sans Mono", monospace',
            '--vscode-editor-background': '#1f1f1f', '--vscode-foreground': '#cccccc', '--vscode-descriptionForeground': '#9d9d9d',
            '--vscode-editorWidget-background': '#202020', '--vscode-widget-border': '#313131', '--vscode-panel-border': '#2b2b2b',
            '--vscode-list-hoverBackground': '#2a2d2e', '--vscode-button-background': '#0078d4', '--vscode-button-foreground': '#ffffff',
            '--vscode-button-hoverBackground': '#026ec1', '--vscode-focusBorder': '#0078d4',
            '--vscode-charts-red': '#f14c4c', '--vscode-charts-orange': '#d18616', '--vscode-charts-yellow': '#cca700',
            '--vscode-charts-blue': '#3794ff', '--vscode-charts-purple': '#b180d7', '--vscode-charts-green': '#89d185',
        },
    },
};

async function render(browser, html, theme, options) {
    const context = await browser.newContext({
        viewport: { width: options.width, height: options.height }, deviceScaleFactor: 2, bypassCSP: true,
        colorScheme: theme === 'dark' ? 'dark' : 'light',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(({ bodyClass, vars }) => {
        document.body.classList.add(bodyClass);
        for (const [name, value] of Object.entries(vars)) {
            document.documentElement.style.setProperty(name, value);
        }
        window.__actions = [];
        document.addEventListener('codexr-briefing-action', (event) => window.__actions.push(event.detail));
    }, THEMES[theme]);
    return { context, page, errors };
}

async function main() {
    const analysis = path.resolve(argument('analysis', path.join(projectRoot, 'test', 'ai_agents', 'fixtures', 'agent-context')));
    const out = path.resolve(argument('out', path.join(projectRoot, 'output', 'briefing-harness')));
    const limit = Number(argument('limit', '8'));
    const prefix = argument('prefix', '');
    fs.mkdirSync(out, { recursive: true });

    const locale = argument('locale', 'en');
    const briefing = buildProjectBriefing(await readRiskSources(analysis), { limit, locale });
    assert.equal(briefing.locale, locale === 'es' ? 'es' : 'en');
    const named = briefing.projectName && briefing.projectName !== 'src' ? briefing : { ...briefing, projectName: argument('name', briefing.projectName) };
    const html = briefingPageHtml(named, { nonce: 'harness', builtAt: new Date().toISOString().slice(0, 16).replace('T', ' ') });
    console.log(`[briefing] ${briefing.headline.title}; ${briefing.items.length} of ${briefing.candidates} items`);

    const browser = await chromium.launch();
    try {
        for (const theme of ['light', 'dark']) {
            const { context, page, errors } = await render(browser, html, theme, { width: 1100, height: 900 });
            assert.equal(await page.locator('li.card').count(), briefing.items.length);
            assert.equal(await page.evaluate(() => document.documentElement.lang), briefing.locale);
            if (briefing.locale === 'es') {
                const toolbar = await page.locator('.toolbar').innerText();
                for (const label of ['Actualizar', 'Copiar para un agente']) { assert.ok(toolbar.includes(label), `the Spanish toolbar has "${label}"`); }
                const firstFile = briefing.items.find((item) => item.path);
                if (firstFile) { assert.ok((await page.locator('body').innerText()).includes(firstFile.path), 'file paths are not translated'); }
            }
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
            assert.equal(overflow, false, 'no horizontal overflow');
            const background = await page.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
            assert.equal(background, theme === 'dark' ? 'rgb(31, 31, 31)' : 'rgb(255, 255, 255)');
            if (briefing.items.length > 0) {
                await page.locator('li.card').first().locator('[data-action="agent"]').click();
                const actions = await page.evaluate(() => window.__actions);
                assert.deepEqual(actions, [{ type: 'briefing-action', action: 'agent', itemId: briefing.items[0].id }]);
                await page.locator('li.card').first().locator('[data-action="agent"]').blur();
            }
            await page.mouse.move(0, 0);
            const top = path.join(out, `${prefix}briefing-${theme}.png`);
            await page.screenshot({ path: top });
            const full = path.join(out, `${prefix}briefing-${theme}-full.png`);
            await page.screenshot({ path: full, fullPage: true });
            console.log(`[briefing] ${top}\n[briefing] ${full}`);
            assert.deepEqual(errors, []);
            await context.close();
        }
        // Narrow: a side panel.
        const { context, page } = await render(browser, html, 'dark', { width: 440, height: 900 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'no horizontal overflow at 440px');
        const narrow = path.join(out, `${prefix}briefing-dark-narrow.png`);
        await page.screenshot({ path: narrow });
        console.log(`[briefing] ${narrow}`);
        await context.close();
    } finally {
        await browser.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
