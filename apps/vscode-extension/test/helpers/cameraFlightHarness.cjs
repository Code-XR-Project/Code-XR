'use strict';
/* global window, document -- callbacks shipped to Playwright's page.evaluate run in the browser */

/**
 * Shared browser checks for the desktop "fly to" camera (#635,
 * docs/xr/fly-to.md), used by the voice, forecast, project-evolution and
 * mode-cycle harnesses: the flight lands, the camera ends where the framing
 * wanted it and looks at the target, and the viewer's input hands it back.
 */
const assert = require('node:assert/strict');

/** The flight state plus the camera's real world pose, read in the page. */
function readFlight(page) {
    return page.evaluate(() => {
        const common = window.CodeXRCommonRuntime;
        const state = common.getCameraFlightState();
        const THREE = window.AFRAME.THREE;
        const camera = document.querySelector('a-scene').camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new THREE.Vector3());
        const forward = camera.getWorldDirection(new THREE.Vector3());
        return { ...state, eye: { x: eye.x, y: eye.y, z: eye.z }, forward: { x: forward.x, y: forward.y, z: forward.z } };
    });
}

/** Waits until a flight numbered above `afterFlights` has ended, and returns the state. */
async function waitForFlightEnd(page, afterFlights = 0, timeout = 10000) {
    await page.waitForFunction((after) => {
        const state = window.CodeXRCommonRuntime?.getCameraFlightState?.();
        return !!state && state.flights > after && !state.active;
    }, afterFlights, { timeout });
    return readFlight(page);
}

/**
 * Asserts that the camera stands on the flight's goal and looks at its
 * target (within `tolerance` metres / a few degrees).
 */
function assertFramed(state, label, tolerance = 0.02) {
    assert.equal(state.reason, 'landed', `${label}: the flight landed (${state.reason})`);
    const { eye, goal, target, forward } = state;
    const off = Math.hypot(eye.x - goal.px, eye.y - goal.py, eye.z - goal.pz);
    assert.ok(off < tolerance, `${label}: the camera ends on the framing pose (${off.toFixed(4)} m off)`);
    const to = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const length = Math.hypot(to.x, to.y, to.z);
    assert.ok(length > 0.3 && length < 15, `${label}: near the target (${length.toFixed(2)} m)`);
    // THREE.Camera#getWorldDirection is where the camera looks (its -z).
    const cos = (forward.x * to.x + forward.y * to.y + forward.z * to.z) / length;
    assert.ok(cos > 0.995, `${label}: looking at the target (cos ${cos.toFixed(4)})`);
    return length;
}

/** Starts the flight `start` returns a promise for, presses W mid-flight, and checks the hand-back. */
async function assertHandBack(page, start, label) {
    const before = await readFlight(page);
    await start();
    await page.waitForFunction(() => {
        const state = window.CodeXRCommonRuntime.getCameraFlightState();
        return state.active && state.t > 0.15;
    }, null, { timeout: 5000 });
    await page.keyboard.down('w');
    await page.keyboard.up('w');
    const after = await readFlight(page);
    assert.equal(after.active, false, `${label}: W stops the flight`);
    assert.equal(after.reason, 'manual', `${label}: hand-back reason`);
    assert.equal(after.handBacks, before.handBacks + 1, `${label}: one hand-back counted`);
    const moves = after.moves;
    await page.waitForTimeout(300);
    assert.equal((await readFlight(page)).moves, moves, `${label}: nothing moves the camera after the hand-back`);
}

module.exports = { readFlight, waitForFlightEnd, assertFramed, assertHandBack };
