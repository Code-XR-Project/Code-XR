import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_COLLABORATION_PROFILE, COLLABORATION_AVATARS, sanitizeCollaborationName } from '@codexr/core/collaboration/collaborationProfile';
import { CHART_PALETTES, DEFAULT_VISUALIZATION_SETTINGS, ENVIRONMENT_PRESETS, isValidHexColor } from '@codexr/core/charts/settings/settingsModel';
import { chartTemplates } from '@codexr/core/charts/templateCharts';
import { parseExcludedFolders } from '@codexr/core/analysis/watchers/excludedFolders';
import { unquote } from '../cli/typedText';
import { SCENE_PREFERENCES } from '../../../../packages/user-preferences/src/scenePreferences.js';

/**
 * The settings of Code-XR in Claude Code (#1154), defined once: the rows of
 * its `/config` menu (`userConfig` in plugin/.claude-plugin/plugin.json), the
 * environment the MCP server starts with (plugin/.mcp.json) and
 * `/code-xr config` all come from this list; test/settings.test.cjs keeps the
 * two manifests equal to it. Claude Code stores the values, per person.
 * applySettings.ts hands them to the core.
 */

export type SettingValue = string | number | boolean;
export type KitSettings = Readonly<Record<string, SettingValue>>;

/** When a change is seen. */
export type SettingApplies =
    /** The open scene is made again the next time `/code-xr` is typed. */
    | 'launch'
    /** At once, in the open scene too. */
    | 'now'
    /** The next `/code-xr`. */
    | 'command';

export interface KitSetting {
    readonly key: string;
    readonly group: string;
    /** The row's title in `/config`, after "Code-XR: ". */
    readonly title: string;
    readonly description: string;
    readonly type: 'string' | 'number' | 'boolean';
    readonly default: SettingValue;
    readonly options?: readonly string[];
    readonly min?: number;
    readonly max?: number;
    readonly applies: SettingApplies;
    /** For free text: the value as stored, or undefined when it is not valid. */
    readonly parse?: (text: string) => string | undefined;
    /** What a valid free text looks like. */
    readonly expects?: string;
}

/** Metrics a dimension of the city can show, by the name the person picks. */
export const METRIC_FIELDS: Readonly<Record<string, string>> = {
    'total-lines': 'totalLines',
    'code-lines': 'codeLines',
    functions: 'functionCount',
    classes: 'classCount',
    'mean-complexity': 'cyclomaticComplexityNumber',
    'max-complexity': 'maxComplexity',
    'complex-functions': 'highComplexityFunctions',
    'cognitive-complexity': 'maxCognitiveComplexity',
    maintainability: 'averageMaintainabilityIndex',
    'recent-commits': 'recentCommits',
    heat: 'heat',
    language: 'language',
};
const NUMERIC_METRICS = Object.keys(METRIC_FIELDS).filter((name) => name !== 'language');

/** `/code-xr config` and `/config` name an avatar by its color. */
export const AVATAR_IDS: Readonly<Record<string, string>> = {
    auto: DEFAULT_COLLABORATION_PROFILE.avatarId,
    ...Object.fromEntries(COLLABORATION_AVATARS.map((avatar) => [avatar.label.toLowerCase(), avatar.id])),
};

/** How long after a save the project is measured again, by the core's names. */
export const REFRESH_DELAYS = { instant: 'RealTime', '1s': '1s', '3s': '3s', '5s': '5s', '10s': '10s' } as const;

const parseColor = (text: string): string | undefined => {
    const color = `#${text.replace(/^#/, '')}`.toUpperCase();
    return isValidHexColor(color) ? color : undefined;
};
/** A whole path: these hold for all projects, so there is no folder to start from. */
const parseFile = (text: string): string | undefined => {
    const file = unquote(text.trim()).replace(/^~(?=[\\/])/, os.homedir());
    return !file || path.isAbsolute(file) ? file : undefined;
};
const CITY = 'The city view (Code analysis), not the one of Agent Flow.';

/** The key a shared preference has here, and back (`agentFlow.realTime` is `realTime`). */
const SHARED_KEYS: Readonly<Record<string, string>> = {
    'agentFlow.realTime': 'realTime',
    'agentFlow.speed': 'speed',
    'agentFlow.director': 'director',
    'agentFlow.seeThrough': 'seeThrough',
    'agentFlow.heat': 'flowHeat',
    'agentFlow.aiFace': 'aiFace',
    'agentFlow.aiRobot': 'aiRobot',
    'voice.enabled': 'voice',
    'voice.language': 'voiceLanguage',
    'voice.readAloud': 'readAloud',
    // #1215: what Claude may ask Code-XR for.
    'agentData.sceneSelection': 'claudeSeesSelection',
    'agentData.agentTurns': 'claudeSeesTurns',
    'agentData.metrics': 'claudeSeesMetrics',
};
/** Claude Code shows the values themselves: `2x`, not `2`. */
const NAMED_BY_LABEL = new Set(['agentFlow.speed']);
const valueNames = (preference: Extract<(typeof SCENE_PREFERENCES)[number], { type: 'enum' }>): readonly string[] => (NAMED_BY_LABEL.has(preference.key) ? preference.optionLabels : preference.options);

const isAboutTheAi = (key: string): boolean => key.startsWith('voice.') || key.startsWith('agentFlow.ai');
const groupOf = (key: string): string => (key.startsWith('agentData.') ? 'Data for Claude' : isAboutTheAi(key) ? 'Your AI' : 'Agent Flow');

/** #1215: in Claude Code the AI chat is Claude, and turning one on reaches it in the next chat. The voice's leaves out the Code-XR IDE (#1532). */
const CLAUDE_WORDING: Readonly<Record<string, { readonly title: string; readonly description: string }>> = {
    'voice.enabled': {
        title: 'Talk to your AI chat',
        description: 'Talk to the AI chat you have open from XR scenes: the microphone button and the typed box send what you say to that chat, and its answer comes back to the scene. They only appear while such a chat is open for the project. Off hides them; nothing is ever recorded until you press the button or hold V.',
    },
    'agentData.sceneSelection': {
        title: 'Claude Sees What You Select',
        description: 'Claude may ask Code-XR which building, function or record you last clicked in the scene, so "this one" means the same to both of you. Off, the scene keeps your clicks to itself. Turning it on reaches Claude in the next chat.',
    },
    'agentData.agentTurns': {
        title: 'Claude Sees What Its Turns Changed',
        description: 'Claude may ask Code-XR which files each of its turns created, edited or deleted, with the lines and functions, and whether its tests passed (from Agent Flow). A starting point: Claude still reads the code. Turning it on reaches Claude in the next chat.',
    },
    'agentData.metrics': {
        title: 'Claude Sees Metrics and Hot Spots',
        description: 'Claude may ask Code-XR for the complexity hot spots of the project and the metrics of a file or folder, the numbers the city is built from. Turning it on reaches Claude in the next chat.',
    },
};

const sharedSettings: KitSetting[] = SCENE_PREFERENCES.filter((preference) => preference.key in SHARED_KEYS).map((preference) => {
    const base = { key: SHARED_KEYS[preference.key] ?? preference.key, group: groupOf(preference.key), title: CLAUDE_WORDING[preference.key]?.title ?? preference.title, description: CLAUDE_WORDING[preference.key]?.description ?? preference.description, applies: 'now' as const };
    return preference.type === 'boolean'
        ? { ...base, type: 'boolean', default: preference.default }
        : { ...base, type: 'string', options: valueNames(preference), default: valueNames(preference)[preference.options.indexOf(preference.default)] ?? preference.default };
});
const sharedOf = (group: string): KitSetting[] => sharedSettings.filter((setting) => setting.group === group);

/** The shared preference's value for one of these settings, as `scenePreferencesPayload` reads it. */
export function sharedPreference(settings: KitSettings, key: string): unknown {
    const preference = SCENE_PREFERENCES.find((entry) => entry.key === key);
    const value = settings[SHARED_KEYS[key] ?? ''];
    return preference?.type === 'enum' ? preference.options[valueNames(preference).indexOf(String(value))] : value;
}

export const KIT_SETTINGS: readonly KitSetting[] = [
    {
        key: 'environment', group: 'Look', title: 'Environment', type: 'string', applies: 'launch',
        description: 'The landscape around the scene.',
        options: ENVIRONMENT_PRESETS.map((preset) => preset.value), default: DEFAULT_VISUALIZATION_SETTINGS.environmentPreset,
    },
    {
        key: 'palette', group: 'Look', title: 'Palette', type: 'string', applies: 'launch',
        description: `The colors of the buildings. ${CITY}`,
        options: CHART_PALETTES.map((palette) => palette.value), default: DEFAULT_VISUALIZATION_SETTINGS.chartPalette,
    },
    {
        key: 'backgroundColor', group: 'Look', title: 'Background Color', type: 'string', applies: 'launch',
        description: 'The color of the sky, like #87CEEB.',
        default: DEFAULT_VISUALIZATION_SETTINGS.backgroundColor, parse: parseColor, expects: 'a color like #87CEEB',
    },
    {
        key: 'groundColor', group: 'Look', title: 'Ground Color', type: 'string', applies: 'launch',
        description: 'The color of the ground, like #445566.',
        default: DEFAULT_VISUALIZATION_SETTINGS.groundColor, parse: parseColor, expects: 'a color like #445566',
    },
    {
        key: 'chart', group: 'City', title: 'Chart', type: 'string', applies: 'launch',
        description: `How the files are drawn: city is the Code-XR city, boats the one of BabiaXR. ${CITY}`,
        options: chartTemplates.map((chart) => chart.id), default: 'city',
    },
    {
        key: 'height', group: 'City', title: 'Building Height', type: 'string', applies: 'launch',
        description: `The metric a building is as tall as. ${CITY}`,
        options: NUMERIC_METRICS, default: 'total-lines',
    },
    {
        key: 'area', group: 'City', title: 'Building Size', type: 'string', applies: 'launch',
        description: `The metric a building is as wide as. ${CITY}`,
        options: NUMERIC_METRICS, default: 'functions',
    },
    {
        key: 'color', group: 'City', title: 'Building Color', type: 'string', applies: 'launch',
        description: `What gives a building its color. ${CITY}`,
        options: Object.keys(METRIC_FIELDS), default: 'mean-complexity',
    },
    {
        key: 'autoRefresh', group: 'Analysis', title: 'Measure Again on Save', type: 'boolean', applies: 'now',
        description: 'The open scene follows the files as they change. Off, /code-xr refresh does it.', default: true,
    },
    {
        key: 'refreshDelay', group: 'Analysis', title: 'Wait Before Measuring', type: 'string', applies: 'now',
        description: 'How long after a file changes the project is measured again. Longer is lighter on a big project.',
        options: Object.keys(REFRESH_DELAYS), default: 'instant',
    },
    {
        key: 'excludedFolders', group: 'Analysis', title: 'Folders to Leave Out', type: 'string', applies: 'launch',
        description: 'Folders the analysis skips wherever they are, by name, like vendor, docs. The usual ones (node_modules, dist, build and the like) are always skipped.',
        default: '', parse: (text) => parseExcludedFolders(text)?.join(', '), expects: 'folder names separated by commas, like vendor, docs',
    },
    {
        key: 'openBrowser', group: 'Opening', title: 'Open the Browser', type: 'boolean', applies: 'command',
        description: '/code-xr opens the scene in the browser. Off, it only prints the address.', default: true,
    },
    {
        key: 'firstView', group: 'Opening', title: 'First View', type: 'string', applies: 'command',
        description: 'What a new scene shows first: Agent Flow following the chat, or the city.',
        options: ['agent-flow', 'city'], default: 'agent-flow',
    },
    {
        key: 'port', group: 'Opening', title: 'Port', type: 'number', applies: 'launch',
        description: 'The port of the scene on this computer. When it is busy, the next free one is used.',
        default: 3000, min: 1024, max: 65535,
    },
    {
        key: 'network', group: 'Network', title: 'Open to Your Network', type: 'boolean', applies: 'command',
        description: '/code-xr also opens the scene to your local network, with a link and a QR code for a headset, a phone or another computer. Off, only this computer opens it.', default: true,
    },
    {
        key: 'certificate', group: 'Network', title: 'Certificate', type: 'string', applies: 'command',
        description: 'What the scene is served to your network with. code-xr: a certificate made here, browsers warn about it once. own: your two files below. none: no HTTPS, and then a headset cannot enter VR. This computer always uses http, without a warning.',
        options: ['code-xr', 'own', 'none'], default: 'code-xr',
    },
    {
        key: 'certificateFile', group: 'Network', title: 'Your Certificate', type: 'string', applies: 'command',
        description: 'The file of your certificate, for certificate own. PEM, with its whole path.',
        default: '', parse: parseFile, expects: 'the whole path of a file',
    },
    {
        key: 'certificateKey', group: 'Network', title: 'Key of Your Certificate', type: 'string', applies: 'command',
        description: 'The file of the private key of your certificate, for certificate own. PEM, with its whole path and no password. Only the path is stored.',
        default: '', parse: parseFile, expects: 'the whole path of a file',
    },
    ...sharedOf('Agent Flow'),
    ...sharedOf('Your AI'),
    {
        key: 'pointing', group: 'Your AI', title: 'Claude Points at Buildings', type: 'boolean', applies: 'now',
        description: 'When an answer is mainly about one file, Claude lights its building up in the open scene. Off, only you move the scene, with /code-xr focus.', default: true,
    },
    ...sharedOf('Data for Claude'),
    {
        key: 'name', group: 'You', title: 'Your Name', type: 'string', applies: 'now',
        description: 'Your name for others in the same scene, 2 to 32 characters. Empty: User1, User2...',
        default: '', parse: (text) => (text.trim() ? sanitizeCollaborationName(text) || undefined : ''), expects: 'a name of 2 to 32 characters',
    },
    {
        key: 'avatar', group: 'You', title: 'Your Avatar', type: 'string', applies: 'now',
        description: 'The color of your robot. auto picks one nobody else has.',
        options: Object.keys(AVATAR_IDS), default: 'auto',
    },
];

const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9.#]/g, '');

export const findSetting = (typed: string): KitSetting | undefined => KIT_SETTINGS.find((setting) => plain(setting.key) === plain(typed));

const YES = new Set(['on', 'true', 'yes']);
const NO = new Set(['off', 'false', 'no']);

/** A typed or stored value as the setting keeps it; undefined when it is not one of its values. */
export function parseSetting(setting: KitSetting, given: unknown): SettingValue | undefined {
    // Claude Code leaves the placeholder of a field it has no value for.
    if (!['string', 'number', 'boolean'].includes(typeof given) || String(given).startsWith('${')) {
        return undefined;
    }
    const text = String(given).trim();
    if (setting.type === 'boolean') {
        return YES.has(text.toLowerCase()) ? true : NO.has(text.toLowerCase()) ? false : undefined;
    }
    if (setting.type === 'number') {
        const value = text ? Number(text) : NaN;
        return Number.isInteger(value) && value >= (setting.min ?? -Infinity) && value <= (setting.max ?? Infinity) ? value : undefined;
    }
    return setting.options ? setting.options.find((option) => plain(option) === plain(text) || plain(option) === `${plain(text)}x`) : setting.parse?.(text);
}

export const DEFAULT_KIT_SETTINGS: KitSettings = Object.fromEntries(KIT_SETTINGS.map((setting) => [setting.key, setting.default]));

/** Every setting with a valid value: the default for what is missing or malformed. */
export function normalizeSettings(raw: unknown): KitSettings {
    const given = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    return Object.fromEntries(KIT_SETTINGS.map((setting) => [setting.key, parseSetting(setting, given[setting.key]) ?? setting.default]));
}

/** The MCP server's environment variable of a setting (plugin/.mcp.json). */
export const settingVariable = (key: string): string => `CODEXR_SETTING_${key}`;

/** What Claude Code gave the server when it started; null when something else started it. */
export function settingsFromEnv(env: NodeJS.ProcessEnv): KitSettings | null {
    const given = KIT_SETTINGS.filter((setting) => env[settingVariable(setting.key)] !== undefined);
    return given.length ? normalizeSettings(Object.fromEntries(given.map((setting) => [setting.key, env[settingVariable(setting.key)]]))) : null;
}

/** `userConfig` of plugin.json: the rows of `/config`. */
export function userConfigManifest(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(KIT_SETTINGS.map((setting) => [setting.key, {
        type: setting.type,
        title: `Code-XR: ${setting.title}`,
        description: setting.description,
        ...(setting.options ? { options: setting.options } : {}),
        ...(setting.min === undefined ? {} : { min: setting.min, max: setting.max }),
        default: setting.default,
    }]));
}

/** `env` of the server in .mcp.json. */
export const serverEnvironment = (): Record<string, string> => Object.fromEntries(KIT_SETTINGS.map(({ key }) => [settingVariable(key), `\${user_config.${key}}`]));

export const sameSettings = (a: KitSettings, b: KitSettings): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The settings of `settings` that are not as in `from`. */
export const differing = (settings: KitSettings, from: KitSettings): Record<string, KitSettings[string]> =>
    Object.fromEntries(Object.entries(settings).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(from[key])));

/** The values a scene is made with: when they change, the open one is out of date. */
export const launchFingerprint = (settings: KitSettings): string => JSON.stringify(KIT_SETTINGS.filter((setting) => setting.applies === 'launch').map(({ key }) => settings[key]));
