'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { chromium } = require('playwright');
// The LAN guest opens the server on this machine's network address.
const LAN_HOST = process.env.LAN_HOST || Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address || '127.0.0.1';
const TUNNEL = 'https://test-abc.trycloudflare.com:4443';
const LOCAL = 'https://localhost:3000';
/** `sound: 'click'`: as people have it, a page with no sound until somebody does something in it. */
async function launch({ sound = 'always' } = {}) {
  return chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: ['--no-proxy-server', '--host-resolver-rules=MAP test-abc.trycloudflare.com:443 127.0.0.1:4443, MAP test-abc.trycloudflare.com 127.0.0.1', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', ...(sound === 'always' ? ['--autoplay-policy=no-user-gesture-required'] : []), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
}
const VENDOR = path.resolve(__dirname, '..', '..', 'vendor', 'scene-libraries') + path.sep;
const LIBS = [[/aframe\.io\/releases\/1\.7\.1\/aframe/, 'aframe-1.7.1.min.js'], [/aframe-babia-components@1\.5\.0\//, 'aframe-babia-components-1.5.0.min.js'], [/aframe-extras@v?7\.5\.4\//, 'aframe-extras-7.5.4.min.js'], [/aframe-environment-component@1\.5\.0\//, 'aframe-environment-component-1.5.0.min.js'], [/aframe-geometry-merger-component@2\.0\.1\//, 'aframe-geometry-merger-component-2.0.1.min.js'], [/html2canvas/, 'html2canvas-1.4.1.min.js'], [/Roboto-msdf\.json/, 'fonts/Roboto-msdf.json'], [/Roboto-msdf\.png/, 'fonts/Roboto-msdf.png']];
const MINE = new RegExp('^(https?|wss?)://(localhost|127\\.0\\.0\\.1|' + LAN_HOST.replace(/\./g, '\\.') + '|test-abc\\.trycloudflare\\.com)(:\\d+)?/');
async function routeLibs(ctx) { await ctx.route((u) => !MINE.test(u.href) && /^https?:/.test(u.href), (route) => { const url = route.request().url(); const hit = LIBS.find(([re]) => re.test(url)); if (hit) {return route.fulfill({ path: VENDOR + hit[1], contentType: hit[1].endsWith('.json') ? 'application/json' : hit[1].endsWith('.png') ? 'image/png' : 'application/javascript' });} return route.abort('blockedbyclient'); }); }
async function ctl(p) { const r = await fetch('http://127.0.0.1:3999' + p); return r.json(); }
function watch(page, tag, logs) {
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || m.type() === 'warning' || /collab|broadcast|relay|room|live/i.test(t)) {logs.push(`[${tag}] ${m.type()}: ${t.slice(0, 300)}${/status of 4/.test(t) ? ' ' + m.location().url : ''}`);} });
  page.on('pageerror', (e) => logs.push(`[${tag}] PAGEERROR ${e.stack || e.message}`));
  page.on('websocket', (ws) => { logs.push(`[${tag}] WS open ${ws.url()}`); if (/broadcast/.test(ws.url())) { ws.on('framesent', (f) => { if (typeof f.payload !== 'string') { const k = f.payload[3] & 15; (global.__kinds ||= {})[tag] ||= {}; global.__kinds[tag]['s' + k] = (global.__kinds[tag]['s' + k] || 0) + 1; } if (typeof f.payload === 'string') {logs.push(`[${tag}] >> ${f.payload.slice(0, 220)}`);} }); ws.on('framereceived', (f) => { if (typeof f.payload !== 'string') { const k = f.payload[3] & 15; (global.__kinds ||= {})[tag] ||= {}; global.__kinds[tag]['r' + k] = (global.__kinds[tag]['r' + k] || 0) + 1; } if (typeof f.payload === 'string') {logs.push(`[${tag}] << ${f.payload.slice(0, 220)}`);} }); }
    ws.on('close', () => logs.push(`[${tag}] WS close ${ws.url()}`)); ws.on('socketerror', (e) => logs.push(`[${tag}] WS error ${ws.url()} ${e}`)); });
}
/** Logs whatever reaches a guest that says one of `private_` (where the project is on this computer): the answers and the room's messages. */
function watchPrivate(page, tag, logs, private_) {
  if (!private_) { return; }
  const check = (text, where) => { const at = Math.max(...private_.map((words) => String(text).indexOf(words))); if (at >= 0) { logs.push(`[${tag}] PRIVATE ${where}: ...${String(text).slice(Math.max(0, at - 80), at + 60)}`); } };
  page.on('response', (response) => { if (MINE.test(response.url())) { response.text().then((text) => check(text, response.url()), () => {}); } });
  page.on('websocket', (ws) => ws.on('framereceived', (frame) => { if (typeof frame.payload === 'string') { check(frame.payload, ws.url()); } }));
}
async function host(browser, logs, tag = 'host', url = LOCAL + '/') {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 700 } });
  await routeLibs(ctx); const page = await ctx.newPage(); watch(page, tag, logs);
  await page.goto(url, { waitUntil: 'load' });
  return page;
}
let guestN = 10;
/** `scene` says where the invitation and the code come from (openers.cjs); without it, launch-server.cjs. */
async function tunnelGuest(browser, logs, tag = 'guest', scene = null) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 700 }, extraHTTPHeaders: { 'x-guest-ip': '198.51.100.' + (guestN++) } });
  await routeLibs(ctx); const page = await ctx.newPage(); watch(page, tag, logs); watchPrivate(page, tag, logs, scene?.private);
  const url = scene ? await scene.invite() : (await ctl('/invite')).url;
  await page.goto(url);
  await page.waitForFunction(() => !document.getElementById('request').disabled, null, { timeout: 15000 });
  await page.click('#request');
  let code = null;
  for (let i = 0; i < 50 && !code; i++) { await page.waitForTimeout(200); const c = scene ? await scene.code() : (await ctl('/code'))?.code; if (c && !tunnelGuest.used?.has(c)) {code = c;} }
  (tunnelGuest.used ||= new Set()).add(code);
  await page.waitForFunction(() => !document.getElementById('code').disabled, null, { timeout: 15000 });
  await page.fill('#code', code);
  await page.click('#confirm');
  await page.waitForURL((u) => !u.pathname.startsWith('/join') && !u.pathname.startsWith('/api'), { timeout: 20000 });
  await page.waitForLoadState('load');
  return page;
}
/** Answers the page that asks a visitor's name, if that is what is open. */
async function enterAs(page, name) {
  if (!await page.locator('#visitor').count()) { return; }
  if (name) { await page.fill('#name', name); await page.click('#enter'); } else { await page.click('#anonymous'); }
  await page.waitForFunction(() => !document.getElementById('visitor') && document.readyState === 'complete', null, { timeout: 30000 });
}
/** Another device of the network: asked its name (#1203) before the scene. */
async function lanGuest(browser, logs, tag = 'lan', url = 'https://' + LAN_HOST + ':3000/', private_ = null, name = 'Leia') {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1000, height: 700 } });
  await routeLibs(ctx); const page = await ctx.newPage(); watch(page, tag, logs); watchPrivate(page, tag, logs, private_);
  await page.goto(url, { waitUntil: 'load' });
  await enterAs(page, name);
  return page;
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(what, check, timeout = 40000) {
  for (const end = Date.now() + timeout; ;) {
    const value = await check();
    if (value) { console.log('ok  ' + what); return value; }
    if (Date.now() > end) { assert.fail(what); }
    await sleep(150);
  }
}
/** Listens to what the page sends to the loudspeakers: `__level` is its loudness now, `__peak` the most since somebody set it to 0. */
function tapLoudspeakers() {
  const connect = window.AudioNode.prototype.connect;
  const taps = new Map();
  window.AudioNode.prototype.connect = function (to, ...rest) {
    if (to === this.context.destination) {
      if (!taps.has(this.context)) { taps.set(this.context, this.context.createAnalyser()); }
      connect.call(this, taps.get(this.context));
    }
    return connect.call(this, to, ...rest);
  };
  window.__peak = 0;
  window.setInterval(() => {
    window.__level = 0;
    taps.forEach((tap) => { const wave = new Float32Array(tap.fftSize); tap.getFloatTimeDomainData(wave); window.__level = Math.max(window.__level, ...wave.map(Math.abs)); });
    window.__peak = Math.max(window.__peak, window.__level);
  }, 30);
}
/** The Claude Code chat that Agent Flow draws. */
function writeChat(work, demo, id) {
  const dir = path.join(work, 'claude', 'projects', demo.replace(/[^A-Za-z0-9]/g, '-'));
  const file = path.join(demo, 'backend', 'services', 'reports.py');
  const say_ = (role, content) => ({ type: role, message: { role, content } });
  const records = [
    say_('user', 'words of the terminal'),
    say_('assistant', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }]),
    say_('user', [{ type: 'tool_result', tool_use_id: 't1', content: '...' }]),
    say_('assistant', [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'a\nb' } }]),
    say_('user', [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }]),
  ];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.jsonl'), records.map((record, index) => JSON.stringify({ sessionId: id, cwd: demo, uuid: 'u' + index, timestamp: new Date(Date.now() - 60000 + index * 1500).toISOString(), ...record })).join('\n') + '\n');
}
module.exports = { sleep, until, routeLibs, tapLoudspeakers, writeChat, launch, watch, ctl, host, tunnelGuest, lanGuest, enterAs, TUNNEL, LOCAL, LAN_HOST };
