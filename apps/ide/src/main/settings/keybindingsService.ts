import { cleanUserKeybindings, formatKeybindingsFile, isKeybindingsJson, KEYBINDINGS_FILE_TEMPLATE, MAX_KEYBINDINGS_FILE_LENGTH, parseKeybindingsFile } from '../../shared/keybindings.ts';
import type { KeybindingsReport, KeybindingsText } from '../../shared/api.ts';
import { errorText } from '../../shared/errorText.ts';
import type { SettingsStorage } from './settingsService.ts';

/**
 * The user's keybinding rules (#18, part 3): `keybindings.json` in the IDE's
 * user-data folder (shared/keybindings.ts holds the format). Read on every
 * request, so a hand edit takes effect the next time the IDE asks; written
 * through the same temporary-file and rename as the settings. The Keyboard
 * Shortcuts editor writes only rules that pass validation; the JSON tab
 * (CI14, #406) writes the text as typed, like VS Code, and a rule that
 * cannot be read is reported and skipped.
 */
export class KeybindingsService {
    private readonly storage: SettingsStorage;
    private readonly file: string | null;

    constructor(storage: SettingsStorage, file: string | null) {
        this.storage = storage;
        this.file = file;
    }

    async snapshot(): Promise<KeybindingsReport> {
        const { entries, errors } = await this.storage.read().then(parseKeybindingsFile, (error: unknown) => ({
            entries: [], errors: [`The keybindings file could not be read: ${errorText(error)}`],
        }));
        return { entries, errors, file: this.file };
    }

    /**
     * Replaces every rule. A malformed rule rejects the whole change: nothing is written. So does a file
     * that cannot be read or is not JSON: the editor shows no rules for it, and saving would lose them.
     */
    async update(entries: unknown): Promise<KeybindingsReport> {
        const cleaned = cleanUserKeybindings(entries);
        if (cleaned.errors.length > 0) {
            throw new Error(cleaned.errors[0]);
        }
        const text = await this.storage.read();
        if (text !== null && !isKeybindingsJson(text)) {
            throw new Error('The keybindings file is not valid JSON. Fix it in the JSON tab first.');
        }
        await this.storage.write(formatKeybindingsFile(cleaned.entries));
        return { entries: cleaned.entries, errors: [], file: this.file };
    }

    /** CI14: the file's text, or a commented template when it does not exist yet. */
    async text(): Promise<KeybindingsText> {
        const text = await this.storage.read();
        return { text: text === null || text.trim() === '' ? KEYBINDINGS_FILE_TEMPLATE : text, file: this.file };
    }

    /** CI14: writes the text as typed; what it holds is reported like a hand edit. */
    async writeText(text: unknown): Promise<KeybindingsReport> {
        if (typeof text !== 'string' || text.length > MAX_KEYBINDINGS_FILE_LENGTH) {
            throw new Error('The keybindings file must be text of at most 1 MB.');
        }
        await this.storage.write(text);
        const { entries, errors } = parseKeybindingsFile(text);
        return { entries, errors, file: this.file };
    }
}
