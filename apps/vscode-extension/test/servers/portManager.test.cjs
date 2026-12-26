'use strict';

/** #1176: the search for a port next to a scene never leaves the valid ports. */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

for (const start of [65522, 65535, 65536]) {
    test(`#1176 a port is found next to ${start}`, async () => {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { PortManager } = requireOut('core/server/portManager.js');
            const port = await PortManager.findPortNear(start);
            assert.ok(port > 0 && port <= 65535, `${port} is a valid port`);
        });
    });
}
