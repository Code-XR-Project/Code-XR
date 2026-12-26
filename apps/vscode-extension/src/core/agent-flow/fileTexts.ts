/**
 * How many lines an edit changed when its result has no patch: the transcript
 * of a sub-agent keeps the text of each answer and no `toolUseResult`. The
 * file is followed from what the agent read and wrote (Claude Code only lets
 * it change a file that it has read); without it, the two texts of the edit
 * are compared. Pure: no fs.
 */
import type { JsonRecord as Json } from '../common/jsonRecord';
import { asRecord } from '../common/jsonRecord';
import { changedLineCounts } from './stepLines';

export interface LineCounts { added: number; removed: number }

/** Files remembered at once, the last ones used. */
const MAX_FILES = 100;
/** A Read of Claude Code could stop here without a word: so many lines may be only a part. */
const READ_LINES_CUT = 2000;

/** How the answer to a Write that made a new file starts. */
export const CREATED = 'File created successfully';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

interface TextEdit { before: string; after: string; everywhere: boolean }

/** The edits of an Edit or MultiEdit call; none for any other tool. */
function editsOf(name: string, input: Json): TextEdit[] {
    const edits = name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : name === 'Edit' ? [input] : [];
    return edits.map((raw) => {
        const edit = asRecord(raw) ?? {};
        return { before: text(edit.old_string), after: text(edit.new_string), everywhere: edit.replace_all === true };
    });
}

/** The lines an Edit or MultiEdit changes, from its own texts: those that both have are context. */
export function editedLineCounts(name: string, input: Json): LineCounts | null {
    const edits = editsOf(name, input);
    if (edits.length === 0) { return null; }
    return edits.map(({ before, after }) => changedLineCounts(before, after))
        .reduce((sum, one) => ({ added: sum.added + one.added, removed: sum.removed + one.removed }));
}

/** The whole file a Read printed (`12<tab>text` per line); null when it shows a part of it, or no text. */
function printedFile(input: Json, printed: string): string | null {
    if (input.offset !== undefined || input.limit !== undefined) { return null; }
    const lines = printed.replace(/\n+<system-reminder>[\s\S]*$/, '').split('\n').map((line) => /^ *(\d+)(?:\t|→)([\s\S]*)$/.exec(line));
    if (lines.length === READ_LINES_CUT || !lines.every((line, i) => line !== null && Number(line[1]) === i + 1)) { return null; }
    return lines.map((line) => line?.[2] ?? '').join('\n');
}

/** What an edit takes out: with nothing put in its place, Claude Code takes the end of the last line as well. */
function takenOut(file: string, { before, after }: TextEdit): string {
    return after === '' && !before.endsWith('\n') && file.includes(`${before}\n`) ? `${before}\n` : before;
}

/** `file` after the edits; null when one of them names a text that is not there. */
function edited(file: string, edits: readonly TextEdit[]): string | null {
    let now = file;
    for (const edit of edits) {
        const { after, everywhere } = edit;
        const before = takenOut(now, edit);
        const at = before ? now.indexOf(before) : -1;
        if (at < 0) { return null; }
        now = everywhere ? now.split(before).join(after) : now.slice(0, at) + after + now.slice(at + before.length);
    }
    return now;
}

export class FileTexts {
    private readonly files = new Map<string, string>();

    private keep(path: string, content: string | null): void {
        this.files.delete(path);
        if (content === null) { return; }
        this.files.set(path, content);
        if (this.files.size > MAX_FILES) { this.files.delete([...this.files.keys()][0]); }
    }

    /** A call on `path` ended well and answered `answer`: what it changed, when it changed something and that can be told. */
    public done(name: string, path: string, input: Json, answer: string): LineCounts | null {
        // A file that the call creates was removed since the agent last saw it: nothing of the old one is left.
        const before = answer.startsWith(CREATED) ? undefined : this.files.get(path);
        if (name === 'Read') {
            const whole = printedFile(input, answer);
            if (whole !== null) { this.keep(path, whole); }
            return null;
        }
        const after = this.after(name, input, before);
        if (after === undefined) { return null; }
        this.keep(path, after);
        return before === undefined || after === null ? null : changedLineCounts(before, after);
    }

    /** What the call left in the file; undefined for a tool that writes no text, null when it cannot be told. */
    private after(name: string, input: Json, before: string | undefined): string | null | undefined {
        if (name === 'Write') { return text(input.content); }
        const edits = editsOf(name, input);
        if (edits.length === 0) { return undefined; }
        return before === undefined ? null : edited(before, edits);
    }
}
