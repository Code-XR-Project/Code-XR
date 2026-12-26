/** Reads the body of an apply_patch call (Codex): the files it names and how many lines it changes. Pure. */

/**
 * The files an apply_patch body touches (`*** Update File: a/b.ts`, `*** Add
 * File:`, `*** Delete File:`), and the lines it adds/removes.
 */
type ApplyPatchFiles = { updated: string[]; added: string[]; deleted: string[]; moved: Array<[string, string]>; plus: number; minus: number };

/** A `*** Update|Add|Delete File:` or `*** Move to:` header; false when the line is not one. */
function applyPatchHeader(line: string, result: ApplyPatchFiles): boolean {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
    if (header) {
        const target = header[2].trim();
        const list = { Update: result.updated, Add: result.added, Delete: result.deleted }[header[1] as 'Update' | 'Add' | 'Delete'];
        list.push(target);
        return true;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (!move) { return false; }
    // The updated file is renamed: its old path goes away.
    const from = result.updated.pop();
    if (from !== undefined) { result.deleted.push(from); result.moved.push([from, move[1].trim()]); }
    result.added.push(move[1].trim());
    return true;
}

export function parseApplyPatch(patch: string): ApplyPatchFiles {
    const result: ApplyPatchFiles = { updated: [], added: [], deleted: [], moved: [], plus: 0, minus: 0 };
    for (const line of patch.split(/\r?\n/)) {
        if (applyPatchHeader(line, result)) { continue; }
        if (line.startsWith('+') && !line.startsWith('+++')) { result.plus += 1; }
        else if (line.startsWith('-') && !line.startsWith('---')) { result.minus += 1; }
    }
    return result;
}
