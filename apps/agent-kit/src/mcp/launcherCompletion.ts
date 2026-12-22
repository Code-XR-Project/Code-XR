import { KIT_SETTINGS, type KitSettings } from '../settings/kitSettings';
import { showValue } from './launcherConfig';
import { COMMANDS } from './launcherReports';

/**
 * What can be typed after `/code-xr` (#1158), for plugin/hooks/completion.js,
 * which shows it dim while the person types. Shown to the person only.
 */

interface Completion {
    readonly name: string;
    readonly does: string;
    /** What goes after it, as `help` writes it: `<file>`, `[n]`. */
    readonly takes?: string;
}

export interface CompletionTable {
    readonly commands: readonly Completion[];
    readonly settings: readonly (Completion & { readonly values: readonly string[]; readonly now: string })[];
    /** The files `focus` and `metrics` know: those of the open scene. */
    readonly files: readonly string[];
}

export function completionTable(settings: KitSettings, files: readonly string[]): CompletionTable {
    const commands = COMMANDS.flatMap(([usage, does]) => {
        const [, name, ...takes] = usage.split(' ');
        return name ? [{ name, does, ...(takes.length ? { takes: takes.join(' ') } : {}) }] : [];
    });
    return {
        commands: [...commands, { name: 'help', does: 'all the commands' }],
        settings: [
            ...KIT_SETTINGS.map((setting) => ({
                name: setting.key,
                does: setting.description,
                values: setting.type === 'boolean' ? ['on', 'off'] : setting.options ?? [],
                now: showValue(settings[setting.key]),
                ...(setting.type === 'boolean' || setting.options ? {} : { takes: `<${setting.type === 'number' ? 'number' : 'text'}>` }),
            })),
            { name: 'reset', does: 'every setting back to its default', values: [], now: '' },
        ],
        // The word at the cursor ends at a space, so a path with one could not be completed.
        files: files.filter((file) => !/\s/.test(file)),
    };
}
