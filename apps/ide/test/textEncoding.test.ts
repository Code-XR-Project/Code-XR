import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeText, encodeTextLike } from '../src/main/workspace/textEncoding.ts';
import { Workspace } from '../src/main/workspace/workspace.ts';

/** The Rust twin runs the same cases (src-tauri/src/text_encoding.rs). */
describe('text files that are not UTF-8', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-encoding-'));
    after(() => fs.rmSync(root, { recursive: true, force: true }));

    it('gives every byte a character and gets it back', () => {
        const all = Buffer.from(Array.from({ length: 255 }, (_, i) => i + 1));
        const text = decodeText(all);
        assert.equal(text.length, 255);
        assert.deepEqual(encodeTextLike(text, all), all);
        assert.equal(decodeText(Buffer.from('// a\u00f1o \u0080', 'latin1')), '// año €');
    });

    it('leaves UTF-8 as it is, its byte order mark too', () => {
        const text = '\uFEFFaño 日';
        assert.equal(decodeText(Buffer.from(text)), text);
        assert.deepEqual(encodeTextLike('año', Buffer.from(text)), Buffer.from('año'));
        assert.deepEqual(encodeTextLike('año', null), Buffer.from('año'));
    });

    it('turns the file into UTF-8 when a character does not fit, so nothing typed is lost', () => {
        assert.deepEqual(encodeTextLike('ñ日', Buffer.from('ñ', 'latin1')), Buffer.from('ñ日'));
    });

    it('opens and saves a Latin-1 file without destroying its accents', async () => {
        const file = path.join(root, 'old.c');
        fs.writeFileSync(file, Buffer.from('// año\n', 'latin1'));
        const workspace = await Workspace.open(root);
        const content = await workspace.readFile('old.c');
        assert.ok(content.kind === 'text');
        assert.equal(content.text, '// año\n');
        await workspace.writeFile('old.c', `${content.text}int x;\n`, content.mtimeMs);
        assert.deepEqual(fs.readFileSync(file), Buffer.from('// año\nint x;\n', 'latin1'));
    });
});
