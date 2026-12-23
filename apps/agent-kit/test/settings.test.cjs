'use strict';

/**
 * The settings of Code-XR in Claude Code (#1154): one list behind the
 * plugin's `/config` rows, the server's environment and `/code-xr config`,
 * and what they become in the core.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');
const { startMcp, textOf, KIT_BIN } = require('./helpers/mcpClient.cjs');

const settings = loadTs('settings/kitSettings.ts');
const { cityMapping } = loadTs('settings/applySettings.ts');
const { runConfig } = loadTs('mcp/launcherConfig.ts');
const { DEFAULT_KIT_SETTINGS: defaults, KIT_SETTINGS, METRIC_FIELDS } = settings;
const PLUGIN = path.resolve(__dirname, '..', 'plugin');
const json = (...file) => JSON.parse(fs.readFileSync(path.join(PLUGIN, ...file), 'utf8'));

test('plugin.json and .mcp.json carry exactly the settings of the list', () => {
    assert.deepEqual(json('.claude-plugin', 'plugin.json').userConfig, settings.userConfigManifest());
    assert.deepEqual(json('.mcp.json').mcpServers['code-xr'].env, settings.serverEnvironment());
    for (const setting of KIT_SETTINGS) {
        assert.equal(settings.parseSetting(setting, setting.default), setting.default, `${setting.key}: its default is one of its values`);
    }
});

test('every metric and chart exists in the analysis, and the defaults are the core\'s own', () => {
    const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'backend', 'src', 'utils', 'xr_field_schema.py'), 'utf8');
    const directory = schema.slice(schema.indexOf('FILE_METRIC_FIELDS:')).replace(/XR_FILE_FIELDS:[^]*?\n\]/, '');
    for (const field of Object.values(METRIC_FIELDS)) {
        assert.match(directory, new RegExp(`_(numeric|text)_field\\("${field}"`), field);
    }
    assert.deepEqual(cityMapping(defaults), {
        area: 'functionCount', height: 'totalLines', color: 'cyclomaticComplexityNumber', windows: 'highComplexityFunctions', glow: 'heat',
    });
});

test('another chart gets a whole mapping, with the metrics the person chose where it has them', () => {
    assert.deepEqual(cityMapping({ ...defaults, chart: 'cyls', height: 'heat', color: 'language' }), {
        x_axis: 'fileName', height: 'heat', radius: 'cyclomaticComplexityNumber',
    });
    assert.equal(cityMapping({ ...defaults, chart: 'pie', area: 'recent-commits' }).size, 'recentCommits');
});

test('stored values: what is missing, malformed or left as a placeholder is the default', () => {
    const env = { CODEXR_SETTING_palette: 'sunset', CODEXR_SETTING_port: '4555', CODEXR_SETTING_openBrowser: 'false', CODEXR_SETTING_name: '${user_config.name}', CODEXR_SETTING_speed: '9x' };
    assert.deepEqual(settings.settingsFromEnv(env), { ...defaults, palette: 'sunset', port: 4555, openBrowser: false });
    assert.equal(settings.settingsFromEnv({ PATH: '/bin' }), null);
    assert.equal(settings.sharedPreference({ ...defaults, speed: '2x' }, 'agentFlow.speed'), '2');
    assert.equal(settings.sharedPreference({ ...defaults, flowHeat: true }, 'agentFlow.heat'), true);
    assert.equal(settings.sharedPreference({ ...defaults, readAloud: 'answer' }, 'voice.readAloud'), 'answer');
    assert.equal(settings.sharedPreference({ ...defaults, voice: false }, 'voice.enabled'), false);
});

test('/code-xr config lists, explains, changes and resets', () => {
    const list = runConfig('', { ...defaults, palette: 'sunset' }).text;
    for (const setting of KIT_SETTINGS) {
        assert.match(list, new RegExp(`^  ${setting.key} `, 'm'));
    }
    assert.match(list, /palette +sunset +\(default: ubuntu\)/);
    assert.match(runConfig('Refresh-Delay', defaults).text, /^refreshDelay: instant\n[^]+Values: instant, 1s, 3s, 5s, 10s\n/);
    const set = (typed, from = defaults) => runConfig(typed, from).set;
    assert.deepEqual(set('height total lines', { ...defaults, height: 'heat' }), { height: 'total-lines' });
    assert.deepEqual(set('director=on'), { director: true });
    assert.deepEqual(set('speed 2'), { speed: '2x' });
    assert.deepEqual(set('ground-color 445566'), { groundColor: '#445566' });
    assert.deepEqual(set('name "Ada Lovelace"'), { name: 'Ada Lovelace' });
    assert.deepEqual(set('voice off'), { voice: false });
    assert.deepEqual(set('ai-robot Violet'), { aiRobot: 'violet' });
    assert.deepEqual(set('excluded-folders vendor, docs/'), { excludedFolders: 'vendor, docs' });
    assert.deepEqual(set('excludedFolders default', { ...defaults, excludedFolders: 'vendor' }), { excludedFolders: '' });
    assert.deepEqual(set('name default', { ...defaults, name: 'Ada' }), { name: '' });
    assert.deepEqual(set('reset', { ...defaults, port: 4000 }), { port: 3000 });
    for (const typed of ['port 80', 'palette pink', 'groundColor red', 'name x', 'colour red', 'director maybe', 'excludedFolders src/vendor', 'readAloud loud', 'palette ubuntu', 'reset']) {
        assert.equal(set(typed), undefined, typed);
    }
    // A file of the person's: a whole path, spaces and quotes included.
    const file = path.resolve('/my certs/desk.pem');
    assert.deepEqual(set(`certificate-file "${file}"`), { certificateFile: file });
    assert.deepEqual(set(`certificateKey ${file}`), { certificateKey: file });
    assert.deepEqual(set('certificateKey ~/desk.key'), { certificateKey: `${os.homedir()}/desk.key` });
    assert.deepEqual(set('certificate None'), { certificate: 'none' });
    assert.equal(set('certificateFile desk.pem'), undefined);
    assert.match(runConfig('palette pink', defaults).text, /^"pink" is not a value of palette\. Values: ubuntu, blues/);
});

const skip = fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built (npm run build)';

test('the server starts with the settings, takes changes while it runs, and hands them to the core', { skip }, async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-settings-'));
    const root = path.join(base, 'shop');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const home = path.join(base, 'home');
    const stored = (...file) => JSON.parse(fs.readFileSync(path.join(home, ...file), 'utf8'));
    const client = startMcp({ root, args: ['--launcher'], env: { CODEXR_HOME: home, CODEXR_SETTING_palette: 'foxy', CODEXR_SETTING_port: '4555' } });
    const run = async (args) => JSON.parse(textOf(await client.call('run_command', args)));
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        assert.equal((await run({ args: 'config palette' })).text.split('\n')[0], 'palette: foxy (default: ubuntu)');
        const answer = await run({ args: 'config refreshDelay 5s' });
        assert.deepEqual(answer.set, { refreshDelay: '5s' });
        const visualization = ['visualization-configuration', 'visualization-settings.json'];
        assert.equal(stored(...visualization).palette, 'foxy');
        assert.equal(stored('server-settings.json').defaultPort, 4555);
        assert.deepEqual(stored('codexr_analysis', 'configuration_analysis.json').configuration.autoAnalysisDelay, { type: '5s', autoAnalysisEnabled: true });
        // Changed in /config: the hooks module tells the server.
        assert.deepEqual(JSON.parse(textOf(await client.call('plugin_event', { event: 'settings', settings: { palette: 'sunset', name: 'Ada' } }))), {});
        assert.equal(stored(...visualization).palette, 'sunset');
        assert.equal(stored('collaboration', 'profile.v1.json').customName, 'Ada');
        assert.equal(stored('claude-code-settings.json').palette, 'sunset', 'for codexr in a terminal');
        // #1168: pointing off, Claude is told not to insist; it is not a failure.
        await client.call('plugin_event', { event: 'settings', settings: { pointing: false } });
        const point = await client.call('focus_file', { path: 'a.py' });
        assert.equal(point.isError, undefined);
        assert.match(textOf(point), /turned pointing off/);
        // Without the hooks module nobody can store it: the answer says how.
        assert.match((await run({ args: 'config chart bars', reply: 'hook' })).reason, /To keep it, type:\n\/config code-xr\.chart=bars$/);
    } finally {
        await client.close();
    }
});
