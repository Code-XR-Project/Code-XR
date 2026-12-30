'use strict';
/* global window -- evaluated in the IDE's page */
// Every place that opens a scene, for shared-interactions.cjs (#1177). Each
// opener starts the real thing on a folder or a file and answers:
//   { url, lan, invite(), code() , stop() }
// `lan` is the address for another device of the network and `invite` a link
// through the stand-in tunnel (tunnel-proxy.cjs), or null where that place
// has none; `code` is the pairing code its person is shown.
//   extension  the extension's core without VS Code (launch-server.cjs)
//   claude     the Claude Code plugin's MCP server, asked for /code-xr as its hooks do
//   codex      the MCP server of the Codex CLI config, asked by its tools
//   gemini     the MCP server of the Gemini extension, asked by its tools
//   ide        the real IDE window (npm run ide:build; see acceptance/)
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ctl, LOCAL, LAN_HOST } = require('./lib.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const KIT = path.join(REPO, 'apps', 'agent-kit', 'dist');
const VENV = process.env.CODEXR_VENV || path.join(REPO, 'backend', 'artifacts', 'analysis-test-venv');
const children = [];

function start(script, args, ready, env, work) {
  const child = spawn(process.execPath, [path.join(__dirname, script), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const log = fs.createWriteStream(path.join(work, script + '.log'), { flags: 'a' });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(script + ' did not start, see ' + work)), 90000);
    const read = (chunk) => { log.write(chunk); if (String(chunk).includes(ready)) { clearTimeout(timer); resolve(child); } };
    child.stdout.on('data', read); child.stderr.on('data', read);
  });
}

/** A `cloudflared` for PATH: it gives an address and starts the stand-in tunnel to the port it is asked for. */
function standInCloudflared(work) {
  const bin = path.join(work, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'cloudflared'), `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('cloudflared version 0'); process.exit(0); }
const origin = new URL(process.argv[process.argv.indexOf('--url') + 1]);
Object.assign(process.env, { ORIGIN_PORT: origin.port, ORIGIN_PROTOCOL: origin.protocol, LATENCY_MS: '80' });
require(${JSON.stringify(path.join(__dirname, 'tunnel-proxy.cjs'))});
console.error('INF |  https://test-abc.trycloudflare.com  |');
`, { mode: 0o755 });
  return `${bin}${path.delimiter}${process.env.PATH}`;
}

/** Waits for a value: `read` until it answers something. */
async function until(what, read, timeout = 120000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) { return value; }
    if (Date.now() > end) { throw new Error('no ' + what); }
    await new Promise((resolve) => { setTimeout(resolve, 300); });
  }
}

async function extension({ target, kind, work }) {
  const server = await start('launch-server.cjs', [target, kind], 'CONTROL', { CLAUDE_CONFIG_DIR: path.join(work, 'claude') }, work);
  const tunnel = await start('tunnel-proxy.cjs', [], 'TUNNEL', { LATENCY_MS: '80' }, work);
  return {
    url: LOCAL + '/',
    lan: `https://${LAN_HOST}:3000/`,
    invite: async () => (await ctl('/invite')).url,
    code: async () => (await ctl('/code'))?.code,
    async stop() {
      await Promise.all([server, tunnel].map((child) => new Promise((resolve) => { child.once('exit', resolve); child.kill(); })));
    },
  };
}

/** The Agent Kit's server as one of its clients starts it; the clients differ in the build they ship and in who asks. */
async function kit({ target, work }, build, args) {
  const { startMcp, textOf } = require(path.join(REPO, 'apps', 'agent-kit', 'test', 'helpers', 'mcpClient.cjs'));
  const home = path.join(work, 'kit-home-' + build);
  fs.mkdirSync(path.join(home, 'python-env'), { recursive: true });
  if (!fs.existsSync(path.join(home, 'python-env', 'venv'))) { fs.symlinkSync(VENV, path.join(home, 'python-env', 'venv'), 'dir'); }
  // The record a finished set-up leaves: without it the kit takes the environment for a half-made one.
  fs.writeFileSync(path.join(home, 'python-env', 'state.json'), '{}');
  const client = startMcp({
    root: target, args, bin: path.join(KIT, build, 'lib', 'codexr.js'),
    env: { CODEXR_HOME: home, CLAUDE_CONFIG_DIR: path.join(work, 'claude'), PATH: standInCloudflared(work) },
  });
  children.push(client.child);
  await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: build, version: '1' } });
  const ask = async (name, input) => {
    const answer = await client.call(name, input);
    if (!answer || answer.isError) { throw new Error(`${name}: ${textOf(answer)}`); }
    return answer;
  };
  return { ask, textOf, client };
}

async function claude(options) {
  if (options.kind !== 'directory-deep') { return null; }
  const { ask, textOf, client } = await kit(options, 'claude-plugin', ['--launcher']);
  const { result: { tools } } = await client.request('tools/list', {});
  const launcher = tools.find((tool) => tool.title === 'Run /code-xr').name;
  const events = tools.find((tool) => tool.title === 'Code-XR plugin event').name;
  const run = async (args, confirmed) => JSON.parse(textOf(await ask(launcher, { args, confirmed: !!confirmed, session: 'shared-demo', reply: 'answer' })));
  const opened = await run('');
  if (options.name) { await run('config name ' + options.name); }
  const urls = opened.text.match(/https?:\/\/[^\s)]+/g) || [];
  const url = urls.find((value) => /127\.0\.0\.1|localhost/.test(value));
  if (!url) { throw new Error('/code-xr: ' + opened.text); }
  let news = '';
  return {
    url, lan: urls.find((value) => !/127\.0\.0\.1|localhost/.test(value)) || null,
    async invite() {
      const shared = await run('share internet on', true);
      const link = shared.text.match(/https:\/\/test-abc\.trycloudflare\.com\/\S+/);
      if (!link) { throw new Error('/code-xr share internet on: ' + shared.text); }
      return link[0];
    },
    shareChat: (word) => run('share chat ' + word, word === 'on'),
    async code() {
      news += textOf(await ask(events, { event: 'share', wait_ms: 500 }));
      return news.match(/\b\d{6}\b/g)?.pop() || null;
    },
    stop: () => client.close(),
  };
}

const byTools = (build) => async (options) => {
  if (options.kind !== 'directory-deep') { return null; }
  const { ask, client } = await kit(options, build, []);
  const { structuredContent } = await ask('analyze_project', { open: false });
  // These chats have no command that opens the scene to other devices.
  return { url: structuredContent.url, lan: null, invite: null, code: null, stop: () => client.close() };
};

async function ide({ target, kind, folder, work }) {
  const { IdeDriver } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'lib', 'ideDriver.mjs')).href);
  const PATH = standInCloudflared(work);
  const window_ = await IdeDriver.launch({ folder, profile: path.join(work, 'ide-profile-' + kind), env: { PATH, CLAUDE_CONFIG_DIR: path.join(work, 'claude'), CODEXR_ACCEPTANCE_XVFB: '1' } });
  try {
    await window_.exec(() => { window.__scene = null; window.codexr.analysis.onDidOpenScene((scene) => { window.__scene = scene; }); });
    await window_.waitFor(async () => (await window.codexr.python.status()).state === 'ready', { timeout: 240000, interval: 2000, what: 'the IDE\'s Python environment' });
    const ideKind = { 'directory-deep': 'project-xr-deep', directory: 'project-xr', file: 'file-xr', dom: 'dom' }[kind];
    const inside = path.relative(folder, target).split(path.sep).join('/');
    await window_.exec(() => { window.__scene = null; });
    const started = await window_.exec((what, where) => window.codexr.analysis.analyse(what, where), ideKind, inside);
    if (!started.ok) { throw new Error('the IDE: ' + started.message); }
    const scene = await window_.waitFor((what) => (window.__scene?.kind === what ? window.__scene : null), { timeout: 120000, what: 'the scene', args: [ideKind] });
    return {
      url: scene.url, lan: null,
      async invite() {
        const state = await window_.exec(() => window.codexr.analysis.shareScene());
        if (state.status !== 'shared') { throw new Error('the IDE does not share: ' + JSON.stringify(state)); }
        return until('invitation of the IDE', () => window_.exec(() => window.codexr.analysis.headsetLink()));
      },
// The IDE asks with a window of the system, which no page can read; its log says the same.
      code: async () => window_.log.join('').match(/emporary code: (\d{6})/g)?.pop().slice(-6) || null,
      shot: (file) => window_.screenshotScreen(file),
      stop: () => window_.close(),
    };
  } catch (error) {
    await window_.screenshotScreen(path.join(work, 'ide-failure.png')).catch(() => {});
    await window_.close();
    throw error;
  }
}

module.exports = {
  openers: { extension, claude, codex: byTools('codex'), gemini: byTools('gemini-extension'), ide },
  stopEverything() { children.forEach((child) => child.kill()); },
  until,
};
