import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- a script in plain JavaScript, no declarations
import { ALLOWED, findMentions } from '../scripts/legacyShellGate.mjs';

// The word is built here so this file does not trip the gate it tests.
const WORD = ['Elec', 'tron'].join('');

describe('legacy-shell gate (R13 #491)', () => {
    const files: Record<string, string> = {
        'apps/ide/src/main/a.ts': `// uses ${WORD.toLowerCase()} here\nconst ok = 1;\n`,
        'apps/ide/src/main/b.ts': 'const clean = true;\n',
        [`apps/ide/test/fixtures/${WORD.toLowerCase()}-profile/Local State`]: WORD,
        'apps/ide/src-tauri/src/migration.rs': WORD,
        [`apps/ide/scripts/${WORD}Thing.mjs`]: '',
        'apps/ide/icon.png': '\0PNG',
    };
    const read = (file: string): Buffer => Buffer.from(files[file] ?? '');

    it('reports a mention in the content and in a path, case-insensitively, outside the allowlist', () => {
        assert.deepEqual(findMentions(Object.keys(files), read), [
            `apps/ide/src/main/a.ts:1: // uses ${WORD.toLowerCase()} here`,
            `apps/ide/scripts/${WORD}Thing.mjs: the path names ${WORD}`,
        ]);
    });

    it('keeps the allowlist short and explained', () => {
        assert.ok(ALLOWED.size <= 8);
        for (const [entry, why] of ALLOWED) {
            assert.ok(entry.startsWith('apps/ide/') || entry.startsWith('.github/'), entry);
            assert.ok(typeof why === 'string' && why.length > 0, entry);
        }
    });
});
