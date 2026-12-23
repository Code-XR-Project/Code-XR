import { DEFAULT_KIT_SETTINGS, findSetting, KIT_SETTINGS, parseSetting, type KitSetting, type KitSettings, type SettingApplies, type SettingValue } from '../settings/kitSettings';
import { table } from './launcherReports';

/** `/code-xr config` (#1154): what it prints and which settings it changes. Pure. */

export interface ConfigAnswer {
    readonly text: string;
    /** Settings to store in Claude Code. */
    readonly set?: Readonly<Record<string, SettingValue>>;
}

const WHEN: Readonly<Record<SettingApplies, string>> = {
    launch: 'An open scene takes it the next time you type /code-xr.',
    now: 'An open scene takes it at once.',
    page: 'An open scene takes it when you reload its page.',
    command: 'It counts from the next /code-xr or /code-xr share.',
};

export function showValue(value: SettingValue | undefined): string {
    return typeof value === 'boolean' ? (value ? 'on' : 'off') : value === '' || value === undefined ? '(none)' : String(value);
}

function accepts(setting: KitSetting): string {
    if (setting.type === 'boolean') {
        return 'on, off';
    }
    return setting.options?.join(', ') ?? (setting.type === 'number' ? `a number from ${setting.min} to ${setting.max}` : setting.expects ?? 'text');
}

function listText(settings: KitSettings): string {
    // One table, so the values line up from group to group.
    const lines = table(KIT_SETTINGS.map((setting) => [
        `  ${setting.key}`, showValue(settings[setting.key]), settings[setting.key] === setting.default ? '' : `(default: ${showValue(setting.default)})`,
    ])).split('\n');
    const groups = [...new Set(KIT_SETTINGS.map((setting) => setting.group))];
    return [
        'Code-XR settings, for all your projects:',
        ...groups.flatMap((group) => [group, ...lines.filter((_, index) => KIT_SETTINGS[index]?.group === group)]),
        'Change one: /code-xr config <setting> <value>, or search Code-XR in /config.',
        'See its values: /code-xr config <setting>. All back to the start: /code-xr config reset.',
    ].join('\n');
}

export function runConfig(rest: string, settings: KitSettings): ConfigAnswer {
    const [, word = '', typed = ''] = /^([^\s=]*)[\s=]*([^]*)$/.exec(rest.trim()) ?? [];
    if (!word) {
        return { text: listText(settings) };
    }
    if (word.toLowerCase() === 'reset' && !typed) {
        const changed = KIT_SETTINGS.filter((setting) => settings[setting.key] !== setting.default);
        return changed.length
            ? { text: `Back to the default: ${changed.map((setting) => setting.key).join(', ')}. An open scene takes it all the next time you type /code-xr.`, set: Object.fromEntries(changed.map((setting) => [setting.key, setting.default])) }
            : { text: 'Every setting already has its default.' };
    }
    const setting = findSetting(word);
    if (!setting) {
        return { text: `There is no setting "${word}". They are: ${KIT_SETTINGS.map(({ key }) => key).join(', ')}.` };
    }
    const now = showValue(settings[setting.key]);
    if (!typed) {
        return { text: `${setting.key}: ${now}${settings[setting.key] === setting.default ? '' : ` (default: ${showValue(setting.default)})`}\n${setting.description}\nValues: ${accepts(setting)}\n${WHEN[setting.applies]}` };
    }
    const bare = typed.trim().replace(/^(["'])(.*)\1$/, '$2');
    // "default" is also the name of an environment, its default.
    const value = bare.toLowerCase() === 'default' ? DEFAULT_KIT_SETTINGS[setting.key] : parseSetting(setting, bare);
    if (value === undefined) {
        return { text: `"${bare}" is not a value of ${setting.key}. Values: ${accepts(setting)}.` };
    }
    return value === settings[setting.key]
        ? { text: `${setting.key} is already ${now}.` }
        : { text: `${setting.key}: ${now} -> ${showValue(value)}. ${WHEN[setting.applies]}`, set: { [setting.key]: value } };
}
