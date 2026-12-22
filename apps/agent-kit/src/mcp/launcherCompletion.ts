import { KIT_SETTINGS, type KitSettings } from '../settings/kitSettings';
import { showValue } from './launcherConfig';
import { COMMANDS } from './launcherReports';
import { SHARE_WORDS } from './launcherShare';

/**
 * What can be typed after `/code-xr` (#1158), for plugin/hooks/completion.js,
 * which shows it dim while the person types. Shown to the person only.
 */

interface Completion {
    readonly name: string;
    readonly does: string;
    /** What goes after it, as `help` writes it: `<file>`, `[n]`. */
    readonly takes?: string;
    /** The words that can follow it, when they are fixed. */
    readonly words?: readonly Completion[];
}

export interface CompletionTable {
    readonly commands: readonly Completion[];
    readonly settings: readonly (Completion & { readonly values: readonly string[]; readonly now: string })[];
    /** The files `focus` and `metrics` know: those of the open scene. */
    readonly files: readonly string[];
}

const WORD_DOES: Readonly<Record<string, string>> = { on: 'turn it on', off: 'turn it off' };

/** `[on|off]`: the words themselves can follow; `[n]` or `<file>` only say what goes there. */
function wordsOf(takes: string): Pick<Completion, 'words'> {
    const words = /^\[(\w+(?:\|\w+)+)\]$/.exec(takes)?.[1]?.split('|');
    return words ? { words: words.map((name) => ({ name, does: WORD_DOES[name] ?? '' })) } : {};
}

/** `guests`: who is inside a shared scene, for `share kick`. */
export function completionTable(settings: KitSettings, files: readonly string[], guests: readonly string[] = []): CompletionTable {
    // One word is completed at a time, and `kick` takes a part of the name.
    const kick = [...new Set(guests.map((name) => name.split(/\s/)[0] ?? ''))].filter(Boolean).map((name) => ({ name, does: 'inside now' }));
    const share = SHARE_WORDS.map(([name, does, takes]) => ({ name, does, ...(takes ? { takes } : {}), ...(name === 'kick' && kick.length ? { words: kick } : {}) }));
    const commands = COMMANDS.flatMap(([usage, does]) => {
        const [, name, ...takes] = usage.split(' ');
        return name ? [{ name, does, ...(takes.length ? { takes: takes.join(' ') } : {}), ...(name === 'share' ? { words: share } : wordsOf(takes.join(' '))) }] : [];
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
