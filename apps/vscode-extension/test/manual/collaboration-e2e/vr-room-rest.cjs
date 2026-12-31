'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// More of vr-room.cjs: who may come in and who has to leave, the chat panel, the screens' own buttons, and the
// switches and pickers of each analysis. `kit` is what vr-room.cjs works with; each section is one of its SECTIONS.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launch, routeLibs, watch, enterAs } = require('./lib.cjs');
const { wearHeadset, headset, buttonSaying } = require('./headset.cjs');

/** The button of the room whose words begin with `start`. */
const buttonStarting = (start) => {
  const lit = (el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.object3D; };
  const words = (el) => [el, ...el.querySelectorAll('*')].map((one) => one.getAttribute('codexr-text')?.value || one.getAttribute('text')?.value || one.getAttribute('value')).find(Boolean) || '';
  return [...document.querySelectorAll('.babiaxraycasterclass')].findLast((el) => lit(el) && words(el).startsWith(start));
};
/** The button of the people panel whose id begins with `start`. */
const inPeopleStarting = (start) => {
  const { view, panel, design } = window.CodeXRPeoplePanelRuntime.__testing.state;
  const button = view.buttons.find((one) => one.id.startsWith(start) && one.on);
  if (!button || !design) { return null; }
  panel.plane.object3D.updateWorldMatrix(true, false);
  return panel.plane.object3D.localToWorld(new window.AFRAME.THREE.Vector3(button.x + button.width / 2 - design.width / 2, design.height / 2 - button.y - button.height / 2, 0));
};
const byId = (id) => document.getElementById(id);
const wordsOf = (start) => [...document.querySelectorAll('a-text, a-entity, a-plane')].map((el) => el.getAttribute('codexr-text')?.value || el.getAttribute('text')?.value || el.getAttribute('value') || '').find((text) => typeof text === 'string' && text.startsWith(start)) || '';

module.exports = (kit) => {
  const { step, press, pressPerson, both, becomes, read, shots, logs } = kit;
  const farewell = () => document.getElementById('codexrDisconnectScreen')?.textContent || '';
  const peerOf = (page) => read(page, () => window.CodeXRCollaborationRuntime.getClient().getState().peerId);

  async function administration() {
    const { me, guest, vr, scene } = kit;
    const browser = await launch();
    let outside = null;
    const link = await scene.invite();
    await step('somebody from another network is let in, with a new code after a wrong one', async () => {
      const shown = () => window.CodeXRPeoplePanelRuntime.getState().rows.find((row) => row.code)?.code || '';
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 500, height: 300 }, extraHTTPHeaders: { 'x-guest-ip': '198.51.100.77' } });
      await routeLibs(context);
      outside = await context.newPage();
      watch(outside, 'tunnel', logs);
      await outside.goto(link);
      await outside.locator('#request:enabled').click({ timeout: 15000 });
      const first = await becomes('the code in the panel', me, shown, (code) => /^\d{6}$/.test(code));
      await vr.picture(path.join(shots, 'vr-room-code.png'));
      const type = async (code) => { await outside.locator('#code:enabled').fill(code); await outside.locator('#confirm:enabled').click(); };
      await type(first === '111111' ? '222222' : '111111');
      await becomes('a wrong one takes it away', me, shown, '');
      await press('code:', inPeopleStarting);
      await type(await becomes('a new code', me, shown, (code) => /^\d{6}$/.test(code) && code !== first));
      await outside.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().participants.length === 3, null, { timeout: 60000, polling: 300 });
      await both('three people', () => window.CodeXRCollaborationRuntime.getClient().getState().participants.length, 3);
    });
    const leia = await peerOf(guest);
    const mine = await peerOf(me);
    await step('somebody is made administrator, and the headset takes it back', async () => {
      const administrator = () => window.CodeXRPeoplePanelRuntime.getState().administrator;
      await pressPerson(`manage:${leia}`);
      await pressPerson(`promote:${leia}`);
      await becomes('the guest administers', guest, administrator, true);
      await pressPerson(`promote:${mine}`);
      await becomes('and no longer', guest, administrator, false);
      await becomes('the headset does', me, administrator, true);
    });
    await step('somebody is expelled, told so and kept out until let back in', async () => {
      const id = await peerOf(outside);
      await pressPerson(`manage:${id}`);
      await pressPerson(`expel:${id}`);
      await pressPerson(`expel:${id}`);
      await becomes('told', outside, farewell, (text) => /expelled/.test(text));
      await becomes('in the list', me, () => window.CodeXRPeoplePanelRuntime.getState().rows.some((row) => row.detail === 'Expelled'), true);
      assert.equal((await outside.goto(link)).status(), 403, 'kept out');
      await vr.picture(path.join(shots, 'vr-room-expelled.png'));
      await press('back:', inPeopleStarting);
      await becomes('off the list', me, () => window.CodeXRPeoplePanelRuntime.getState().rows.some((row) => row.detail === 'Expelled'), false);
      assert.equal((await outside.goto(await scene.invite())).status(), 200, 'and may come in again');
    });
    await step('who wears a headset is expelled: the session ends and the page says so', async () => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 500, height: 300 } });
      await routeLibs(context);
      await wearHeadset(context, { device: kit.device });
      const theirs = await context.newPage();
      watch(theirs, 'expelled', logs);
      await theirs.goto(scene.lan, { waitUntil: 'load' });
      await enterAs(theirs, 'Han');
      await theirs.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId, null, { timeout: 60000, polling: 300 });
      const other = headset(theirs);
      await other.enter();
      const id = await peerOf(theirs);
      await becomes('they are in', me, (peer) => window.CodeXRPeoplePanelRuntime.__testing.state.view.buttons.some((one) => one.id === `manage:${peer}`), true, id);
      await pressPerson(`manage:${id}`);
      await pressPerson(`expel:${id}`);
      await pressPerson(`expel:${id}`);
      await becomes('told', theirs, farewell, (text) => /expelled/.test(text));
      await becomes('out of VR', theirs, () => !!document.querySelector('a-scene')?.xrSession, false);
      const seen = await read(theirs, () => { const { width, height } = document.getElementById('codexrDisconnectScreen').getBoundingClientRect(); return width > 0 && height > 0; });
      assert.ok(seen, 'the page is seen');
      await press('back:', inPeopleStarting);
      assert.equal((await theirs.reload()).status(), 200, 'and comes back once let in');
    });
    await browser.close();
  }

  /** The chat beside the shared screen: `kit.mailbox` stands for two chats of this computer. */
  async function chat() {
    const { me, vr, mailbox, chats } = kit;
    const talk = () => window.CodeXRAgentChatRuntime.getState();
    const voice = () => window.CodeXRVoiceRuntime.getState();
    const inChat = (id) => {
      const { view, panel: board, design } = window.CodeXRAgentChatRuntime.__testing.state;
      const button = view?.controls.find((one) => one.id === id && one.on);
      if (!button) { return null; }
      const at = new window.AFRAME.THREE.Vector3(button.x + button.width / 2 - design.width / 2, design.height / 2 - button.y - button.height / 2, 0);
      board.plane.object3D.updateWorldMatrix(true, false);
      return board.plane.object3D.localToWorld(at);
    };
    await step('the chat is chosen, and its language', async () => {
      await becomes('two chats', me, () => window.CodeXRVoiceRuntime.getState().agents.length, 2);
      const chosen = () => window.CodeXRVoiceRuntime.getState().agent?.id || '';
      const was = await read(me, chosen);
      await press('codexrScreenChat', byId);
      await becomes('another chat', me, chosen, (id) => id && id !== was);
      for (let left = 2; left && await read(me, chosen) !== chats[0].id; left -= 1) { await press('codexrScreenChat', byId); await me.waitForTimeout(500); }
      await becomes('and the first', me, chosen, chats[0].id);
      const { lang } = await read(me, voice);
      await press('codexrScreenLanguage', byId);
      await becomes('the other language', me, () => window.CodeXRVoiceRuntime.getState().lang, lang === 'en' ? 'es' : 'en');
      await press('codexrScreenLanguage', byId);
      await becomes('and back', me, () => window.CodeXRVoiceRuntime.getState().lang, lang);
    });
    await step('the chat is read back with its arrows, and the next message', async () => {
      // Said with the voice (vr-voice.cjs); here only the answers matter.
      await me.evaluate(() => window.CodeXRVoiceRuntime.send('Tell me about the parser'));
      let said = null;
      for (const end = Date.now() + 15000; !said && Date.now() < end;) { said = await mailbox.take(chats[0].id); if (!said) { await me.waitForTimeout(200); } }
      assert.ok(said, 'the chat gets it');
      const long = Array.from({ length: 30 }, (_, line) => `${line + 1}. The parser reads the line ${line + 1} of the file and keeps what it finds in it.`).join('\n\n');
      await mailbox.reply(chats[0].id, said.id, 'First, the parser is a long story that takes a while to tell from its beginning to its end.', Date.now(), false);
      await mailbox.reply(chats[0].id, said.id, 'Second, its tests are the ones that explain it best to somebody new.', Date.now(), false);
      await becomes('one waits', me, () => window.CodeXRAgentChatRuntime.getState().controls.includes('next'), true);
      const reading = () => window.CodeXRVoiceRuntime.getState().reading;
      const now = await read(me, reading);
      await vr.lookAt(await vr.at(inChat, 'next'));
      await vr.picture(path.join(shots, 'vr-room-chat.png'));
      await press('next', inChat);
      await becomes('the second is read', me, reading, (text) => text !== now);
      await mailbox.reply(chats[0].id, said.id, long);
      await becomes('more than fits', me, () => window.CodeXRAgentChatRuntime.getState().canDown, true);
      const { scroll } = await read(me, talk);
      await press('down', inChat);
      const lower = await becomes('lower', me, () => window.CodeXRAgentChatRuntime.getState().scroll, (value) => value > scroll);
      await press('up', inChat);
      await becomes('higher', me, () => window.CodeXRAgentChatRuntime.getState().scroll, (value) => value < lower);
    });
  }

  async function screens() {
    const { me, vr } = kit;
    const sticks = !['hands', 'vision-pro'].includes(kit.device);
    // The guide is the one screen that is always there and always shows something.
    const guide = (key) => window.CodeXRGuideRuntime.getScreen().getState()[key];
    const part = (id) => [...document.querySelectorAll(`[id^="${id}"]`)].find((el) => /guide/.test(el.id));
    /** The laser on the screen brings out its buttons and its corners, and goes to one of them. */
    const reach = async (id, look = true) => {
      if (look) { await vr.lookAt(await vr.at(part, 'codexrVirtualScreenSurface')); }
      const surface = await vr.at(part, 'codexrVirtualScreenSurface');
      await vr.hand('right', surface);
      // Whoever looks and pinches has no ray until then: the pinch brings them out, and what the next one did is the check.
      if (kit.device === 'vision-pro') { await vr.click('right'); return (await vr.aimAt('right', part, id)).point; }
      let seen = await vr.aimAt('right', part, id);
      if (seen.short > 0.3) {
        // Something stands before a hand at the waist: held up, at the side of the eyes.
        const { x, y, z } = await vr.eyes();
        await vr.hand('right', surface, { x: x + 0.2, y: y - 0.05, z: z - 0.3 });
        seen = await vr.aimAt('right', part, id, { x: x + 0.2, y: y - 0.05, z: z - 0.3 });
      }
      assert.ok(!(Math.abs(seen.short) > 0.3), `the laser reaches ${id}: ${JSON.stringify(seen)}`);
      return seen.point;
    };
    const pressPart = async (id, look) => { await reach(id, look); await vr.click('right'); };
    const place = () => { const el = [...document.querySelectorAll('[id^="codexrVirtualScreenRoot"]')].find((one) => /guide/.test(one.id)); const { x, y, z } = el.object3D.position; return [x, y, z].map((value) => Math.round(value * 100) / 100); };
    await step('a screen looks at the person or not', async () => {
      const was = await read(me, guide, 'lookAtCameraEnabled');
      await pressPart('codexrHeaderLookAt');
      await both('the other way', guide, !was, 'lookAtCameraEnabled');
      await pressPart('codexrHeaderLookAt');
      await both('and back', guide, was, 'lookAtCameraEnabled');
    });
    await step('a screen follows the person and stays', async () => {
      const stood = await read(me, () => { const { x, y, z } = document.getElementById('rig').object3D.position; return { x, y, z }; });
      await pressPart('codexrHeaderFollow');
      await both('it follows', guide, true, 'follow');
      const before = await read(me, place);
      await vr.head({ yaw: 0 });
      if (sticks) { await vr.stick('left', 1, 0, 500); } else {
        await me.evaluate(() => { document.getElementById('rig').object3D.position.x += 1.2; });
      }
      await both('it went with them', place, (now) => Math.hypot(now[0] - before[0], now[2] - before[2]) > 0.3);
      // It goes with the eyes: up there nothing stands before it.
      await vr.head({ yaw: 0, pitch: 0.5 });
      await me.waitForTimeout(600);
      await pressPart('codexrHeaderFollow', false);
      await both('it stays', guide, false, 'follow');
await me.evaluate((to) => { document.getElementById('rig').object3D.position.copy(to); }, stood);
    });
    await step('a screen is brought before the person', async () => {
      const before = await read(me, place);
      await press('Guide', (name) => {
        const row = [...document.querySelectorAll('a-text')].find((el) => (el.getAttribute('value') || '').includes(name) && [...el.parentElement.children].some((one) => one.getAttribute('text')?.value === 'Bring')).parentElement;
        return [...row.children].find((one) => one.getAttribute('text')?.value === 'Bring');
      });
      const at = await both('the guide moved', place, (now) => Math.hypot(now[0] - before[0], now[2] - before[2]) > 0.5);
      const eyes = await vr.eyes();
      // The nearest free place: beside the panel of the button, which it does not cover.
      assert.ok(Math.hypot(at[0] - eyes.x, at[2] - eyes.z) < 7, `near: ${JSON.stringify([at, eyes])}`);
      await reach('codexrHeaderFollow');
      await vr.picture(path.join(shots, 'vr-room-brought.png'));
    });
    await step('a screen is made larger by its corner', async () => {
      const width = () => window.CodeXRGuideRuntime.getScreen().getState().screenWidth;
      const was = await read(me, width);
      const at = await reach('codexrResizeTopRight');
      await vr.press('right');
      const middle = await vr.at(() => [...document.querySelectorAll('[id^="codexrVirtualScreenRoot"]')].find((one) => /guide/.test(one.id)).object3D.getWorldPosition(new window.AFRAME.THREE.Vector3()));
      const out = (way) => ({ x: at.x + (at.x - middle.x) * way, y: at.y + (at.y - middle.y) * way, z: at.z + (at.z - middle.z) * way });
      await vr.hand('right', out(0.1));
      await vr.hand('right', out(0.25));
      await vr.release('right');
      await both('larger', width, (value) => Math.abs(value - was) > 0.1);
    });
  }

  async function graphSwitches() {
    const { me, vr } = kit;
    const snapshot = (key) => { const s = window.CodeXRDependencyGraphRuntime.getState().snapshot; return key.split('.').reduce((value, name) => value?.[name], s); };
    await step('the graph is on the table', async () => {
      await me.evaluate(() => window.CodeXRDependencyGraphRuntime.start());
      await me.waitForFunction(() => window.CodeXRDependencyGraphRuntime.getState().active === true, null, { timeout: 60000, polling: 300 });
      await me.waitForTimeout(3000);
    });
    for (const [label, key] of [['External: ', 'showExternal'], ['Size: ', 'mapping.size'], ['Height: ', 'mapping.height'], ['Color: ', 'mapping.color'],
      ['ON import', 'relationFilters.import'], ['Edges: ', 'edgeEncoding'], ['Flow size: ', 'flowSize'], ['Flow speed: ', 'flowSpeed']]) {
      await step(`the switch "${label.trim()}"`, async () => {
        // The panel is drawn again with each answer of the server.
        await me.waitForTimeout(700);
        const was = JSON.stringify(await read(me, snapshot, key) ?? null);
        await press(label, buttonStarting);
        await both('changed', snapshot, (value) => JSON.stringify(value ?? null) !== was, key);
      });
    }
    await step('the detail, of this device alone', async () => {
      const detail = () => window.CodeXRDependencyVisualBudgetRuntime.getSnapshot().override;
      await me.waitForTimeout(700);
      const was = await read(me, detail);
      await press('Detail: ', buttonStarting);
      await becomes('changed', me, detail, (value) => value !== was);
    });
    await step('Reset view closes the cards', async () => {
      const pinned = `[...document.querySelectorAll('*')].map((el) => el.components?.['codexr-dependency-graph']).find(Boolean)?.pinnedSelections.length ?? 0`;
      for (const point of await kit.table()) { await kit.pointAt(point); if (await read(me, pinned)) { break; } }
      await both('a card', pinned, (count) => count > 0);
      await press('Reset view');
      await both('closed', pinned, 0);
    });
    await step('a folder of the graph, and its root again', async () => {
      const inside = () => window.CodeXRDependencyGraphRuntime.getState().snapshot?.scope?.relativePath || '';
      await vr.head({ yaw: 0 });
      let action = null;
      for (const point of await kit.table()) {
        await kit.pointAt(point);
        action = await vr.at(buttonStarting, 'Open folder') || await vr.at(buttonStarting, 'Open');
        if (action) { break; }
      }
      if (!action) { console.log('    (no folder among the nodes in sight)'); return; }
      await kit.pointAt(action);
      await both('inside', inside, (value) => value !== '');
      await me.waitForTimeout(2500);
      await press('Root');
      await both('the root', inside, '');
    });
    await step('Re-analyze', async () => {
      const made = () => { const s = window.CodeXRDependencyGraphRuntime.getState().snapshot; return JSON.stringify([s?.revision, s?.generatedAt, s?.datasetRevision, s?.datasetUrl]); };
      const was = await read(me, made);
      await press('Re-analyze');
      await both('made again', made, (value) => value !== was);
    });
  }

  async function movieControls() {
    const { me, vr } = kit;
    // What its panel says: "Range: START | a -> b", "Manual: 3 selected frames.".
    const says = (start) => [...document.querySelectorAll('a-text')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return true; }).map((el) => el.getAttribute('value') || '').find((text) => text.startsWith(start)) || '';
    const movie = (key) => window.CodeXRProjectEvolutionRuntime.getState()[key];
    const row = (index) => [...document.querySelectorAll('.codexr-project-evolution-button')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.__source; })[index];
    const page = () => [...document.querySelectorAll('a-text')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return true; }).map((el) => el.getAttribute('value') || '').find((text) => /^Page \d/.test(text));
    await step('the panel of the evolution', async () => {
      await me.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('project-evolution'));
      await me.waitForTimeout(5000);
      if (await vr.at(buttonSaying, 'Change movie')) { await press('Change movie'); await me.waitForTimeout(1500); }
      await becomes('its commits', me, () => [...document.querySelectorAll('.codexr-project-evolution-button')].filter((el) => el.__source).length, (count) => count > 3);
    });
    await step('a range, picked by its two ends', async () => {
      await press('Range');
      const range = await becomes('range', me, says, (text) => !!text, 'Range:');
      await press('Pick start');
      await press(3, row);
      const start = await becomes('the start', me, says, (text) => /START/.test(text) && text !== range, 'Range:');
      await press('Pick end');
      await press(1, row);
      await becomes('the end', me, says, (text) => /END/.test(text) && text.split('->')[1] !== start.split('->')[1], 'Range:');
    });
    await step('the pages, the order and the kinds of the list', async () => {
      const first = () => [...document.querySelectorAll('.codexr-project-evolution-button')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.__source; }).map((el) => el.__source.id).join();
      const was = await read(me, first);
      if (/\/ 1$/.test(await read(me, page) || '/ 1')) { console.log('    (one page)'); } else {
        await press('>');
        await becomes('the next page', me, first, (now) => now !== was);
        await press('<');
        await becomes('the first', me, first, was);
      }
      await press('Newest');
      await becomes('oldest first', me, first, (now) => now !== was);
      await press('Oldest');
      await becomes('newest first', me, first, was);
      await press('Commits');
      await me.waitForTimeout(400);
      const kinds = await read(me, () => [...document.querySelectorAll('.codexr-project-evolution-button')].filter((el) => el.object3D.visible && el.__source).map((el) => el.__source.refType || el.__source.kind));
      assert.ok(kinds.every((kind) => kind === 'commit' || kind === 'workingCopy' || kind === undefined), JSON.stringify(kinds));
      await press('All');
    });
    await step('frames by hand, and their movie', async () => {
      await press('Manual');
      await becomes('manual', me, says, 'Manual: 0 selected frames.', 'Manual:');
      for (const nth of [1, 2, 3]) { await press(nth, row); }
      await press('>');
      await me.waitForTimeout(500);
      for (const nth of [0, 1, 2, 3]) { await press(nth, row); }
      await becomes('seven', me, says, 'Manual: 7 selected frames.', 'Manual:');
      await press('Generate movie');
      await both('its seven frames', () => window.CodeXRProjectEvolutionRuntime.getState().result?.frames?.length ?? 0, 7);
      await me.waitForTimeout(3000);
    });
    await step('the timeline goes where it is pressed', async () => {
      if (await vr.at(buttonSaying, 'Pause')) { await press('Pause'); }
      const strip = () => [...document.querySelectorAll('.codexr-project-evolution-button')].findLast((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.object3D && Math.abs(Number(el.getAttribute('height')) - 0.26) < 0.001; });
      const end = (way) => { const el = [...document.querySelectorAll('.codexr-project-evolution-button')].findLast((one) => { for (let at = one.object3D; at; at = at.parent) { if (!at.visible) { return false; } } return !!one.object3D && Math.abs(Number(one.getAttribute('height')) - 0.26) < 0.001; }); return el.object3D.localToWorld(new window.AFRAME.THREE.Vector3(Number(el.getAttribute('width')) * 0.48 * way, 0, 0)); };
      assert.ok(await vr.at(strip), 'the strip');
      const last = await read(me, () => window.CodeXRProjectEvolutionRuntime.getState().result.frames.length - 1);
      await press(1, end);
      await both('the last frame', movie, last, 'frameIndex');
      await me.waitForTimeout(1500);
      await press(-1, end);
      await both('the first', movie, 0, 'frameIndex');
    });
    await step('from one anomaly to the next', async () => {
      const found = await read(me, () => (window.CodeXRProjectEvolutionRuntime.getState().result?.anomalies || []).length);
      assert.ok(found, 'the big commit is an anomaly');
      const at = await read(me, movie, 'frameIndex');
      await me.waitForTimeout(1500);
      await press('Anomaly >');
      const there = await both('at one', movie, (index) => index !== at, 'frameIndex');
      await me.waitForTimeout(1500);
      await press('< Anomaly');
      await both('another', movie, (index) => typeof index === 'number', 'frameIndex');
      assert.ok(there >= 0);
    });
    await step('the movie is cleared', async () => {
      if (await vr.at(buttonSaying, 'Change movie')) { await press('Change movie'); await me.waitForTimeout(1500); }
      await press('Clear movie');
      await both('no movie', () => window.CodeXRProjectEvolutionRuntime.getState().result?.frames?.length ?? 0, 0);
    });
  }

  async function comparison() {
    const { me, vr } = kit;
    const chosen = () => { const { left, right } = window.CodeXRHistoricalComparisonRuntime.__testing.state.selected; return [left, right]; };
    const row = (index) => [...document.querySelectorAll('.codexr-history-button')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.__source; })[index];
    const idOf = (index) => [...document.querySelectorAll('.codexr-history-button')].filter((el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.__source; })[index].__source.id;
    await step('two versions are picked and compared', async () => {
      await me.evaluate(() => window.CodeXRHistoricalComparisonRuntime.activate());
      await me.waitForFunction(() => window.CodeXRHistoricalComparisonRuntime.__testing.state.references?.sources?.length > 2, null, { timeout: 60000, polling: 300 });
      await me.waitForTimeout(3000);
      if (await vr.at(buttonSaying, 'Change comparison')) { await press('Change comparison'); await me.waitForTimeout(1500); }
      const wanted = [await read(me, idOf, 3), await read(me, idOf, 1)];
      await press('LEFT', buttonStarting);
      await press(3, row);
      await becomes('the left', me, chosen, ([left]) => left === wanted[0]);
      await press('RIGHT', buttonStarting);
      await press(1, row);
      await becomes('the right', me, chosen, wanted);
      await vr.picture(path.join(shots, 'vr-room-picker.png'));
      await press('Compare');
      await both('both cities', () => { const { result } = window.CodeXRHistoricalComparisonRuntime.getState(); return result ? [result.left.source.id, result.right.source.id] : null; }, wanted);
      await me.waitForTimeout(3000);
      await press('Change comparison');
      await becomes('the list again', me, wordsOf, (text) => text.startsWith('LEFT'), 'LEFT');
    });
  }

  /** Another scene: the page of a project drawn in the air (launch-server.cjs, kind `dom`). */
  async function dom() {
    const { me, vr } = kit;
    const turned = () => { const { x, y, z } = document.getElementById('htmlDOM').getAttribute('rotation'); return [x, y, z]; };
    const levels = () => document.getElementById('htmlDOM').getAttribute('babia-html')?.distanceLevels;
    const boxes = () => [...document.getElementById('htmlDOM').children].filter((el) => el.tagName.toLowerCase() === 'a-box').flatMap((el, index) => (el.classList.contains('clicked') && el.permanentPlane ? [index] : []));
    for (const [button, want] of [['rotateX', [90, 0, 0]], ['rotateY', [90, 90, 0]], ['rotateZ', [90, 90, 90]]]) {
      await step(`${button} turns the page`, async () => { await press(button, byId); await both('turned', turned, want); });
    }
    await step('it is folded and unfolded', async () => {
      await press('collapse', byId);
      await both('folded', levels, 0.01);
      await press('expand', byId);
      await both('unfolded', levels, 0.7);
      await me.waitForTimeout(1500);
    });
    await step('the HTML of a box opens and closes', async () => {
      const box = (index) => [...document.getElementById('htmlDOM').children].filter((el) => el.tagName.toLowerCase() === 'a-box')[index];
      const count = await read(me, () => [...document.getElementById('htmlDOM').children].filter((el) => el.tagName.toLowerCase() === 'a-box').length);
      let opened = null;
      for (let index = 0; index < count && opened === null; index += 1) {
        const at = await vr.at(box, index);
        await vr.lookAt(at);
        await kit.pointAt(at);
        if ((await read(me, boxes)).length) { opened = index; }
      }
      assert.notEqual(opened, null, 'one opens');
      const [open] = await both('open', boxes, (list) => list.length === 1);
      await vr.picture(path.join(shots, 'vr-room-dom.png'));
      await kit.pointAt(await vr.at(box, open));
      await both('closed', boxes, []);
    });
  }

  return { administration, chat, screens, 'graph-switches': graphSwitches, 'movie-controls': movieControls, comparison, dom };
};
