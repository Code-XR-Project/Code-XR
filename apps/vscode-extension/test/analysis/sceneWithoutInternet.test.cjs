'use strict';

/**
 * The 3D libraries of a scene come from public servers. Where the browser cannot
 * reach them (a train, the firewall of an office) the page was white and said nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const templates = path.join(__dirname, '..', '..', 'templates', 'xr');

function shownBy(file, window) {
    const html = fs.readFileSync(path.join(templates, file), 'utf8');
    const [, script] = /<body>\s*<script id="codexr-scene-libraries-check">([\s\S]*?)<\/script>/.exec(html) ?? [];
    assert.ok(script, `${file} looks at its libraries before the scene`);
    const texts = [];
    const element = () => ({ style: {}, setAttribute() {}, append(...children) { children.forEach((child) => child.textContent && texts.push(child.textContent)); } });
    vm.runInNewContext(script, { window, document: { createElement: element, body: element() } });
    return texts.join(' ');
}

for (const file of [path.join('file', 'xr-visualization.html'), path.join('html', 'dom-visualization-template.html')]) {
    test(`${file} says that its 3D libraries did not load`, () => {
        assert.match(shownBy(file, {}), /3D scene could not load.*aframe\.io, unpkg\.com and cdn\.jsdelivr\.net.*internet connection/s);
        assert.match(shownBy(file, { AFRAME: { components: {} } }), /could not load/);
        assert.equal(shownBy(file, { AFRAME: { components: { 'babia-boats': {} } } }), '');
    });
}
