'use strict';

/**
 * The page of the VS Code preview panel (previewRenderer.ts): its script run
 * with an acquireVsCodeApi that, as in VS Code, throws the second time a page
 * asks for it (XR-B3).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

function runPage(html) {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    const posted = [];
    let acquired = false;
    const element = () => ({ style: {}, classList: { add() {}, remove() {} }, addEventListener() {}, src: '' });
    const page = {
        console: { log() {} },
        setTimeout: () => 0,
        clearTimeout() {},
        document: { getElementById: element },
        acquireVsCodeApi() {
            if (acquired) { throw new Error('An instance of the VS Code API has already been acquired'); }
            acquired = true;
            return { postMessage: (message) => posted.push(message) };
        },
    };
    vm.runInNewContext(script, page);
    return { page, posted };
}

test('"Open in Browser" of a preview that could not load sends the address, every time it is pressed (XR-B3)', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { PreviewRenderer } = requireOut('features/active-servers/services/previewRenderer.js');
        const { page, posted } = runPage(PreviewRenderer.createIframeHtml('http://localhost:3000', 'index.html'));
        page.openInBrowser();
        page.openInBrowser();
        assert.deepEqual(posted.map((message) => [message.command, message.url]), [
            ['webviewReady', 'http://localhost:3000'],
            ['openExternal', 'http://localhost:3000'],
            ['openExternal', 'http://localhost:3000'],
        ]);
    });
});
