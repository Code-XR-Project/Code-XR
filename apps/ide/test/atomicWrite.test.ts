import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../src/main/workspace/atomicWrite.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-atomic-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

function folder(name: string): string {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

const leftovers = (dir: string): string[] => fs.readdirSync(dir).filter((name) => name.startsWith('.codexr-save-'));

describe('writeFileAtomic (#507)', () => {
    it('replaces a file through a temporary one and leaves nothing behind', async () => {
        const dir = folder('replace');
        const file = path.join(dir, 'a.txt');
        fs.writeFileSync(file, 'old content that is longer');
        assert.equal(await writeFileAtomic(file, 'new'), 'replaced');
        assert.equal(fs.readFileSync(file, 'utf8'), 'new');
        assert.equal(await writeFileAtomic(path.join(dir, 'b.txt'), 'fresh'), 'replaced');
        assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'fresh');
        assert.deepEqual(leftovers(dir), []);
    });

    it('keeps the old file whole when the write fails', async () => {
        const dir = folder('fail');
        const taken = path.join(dir, 'taken');
        fs.mkdirSync(taken);
        fs.writeFileSync(path.join(taken, 'inside.txt'), 'kept');
        await assert.rejects(writeFileAtomic(taken, 'x'));
        assert.equal(fs.readFileSync(path.join(taken, 'inside.txt'), 'utf8'), 'kept');
        assert.deepEqual(leftovers(dir), []);
        await assert.rejects(writeFileAtomic(path.join(dir, 'missing', 'a.txt'), 'x'));
    });

    it('keeps the permissions', { skip: process.platform === 'win32' }, async () => {
        const dir = folder('mode');
        const file = path.join(dir, 'run.sh');
        fs.writeFileSync(file, '#!/bin/sh\n');
        fs.chmodSync(file, 0o750);
        assert.equal(await writeFileAtomic(file, '#!/bin/sh\necho hi\n'), 'replaced');
        assert.equal(fs.statSync(file).mode & 0o777, 0o750);
    });

    it('writes a hard link in place, so every name sees the new text', async () => {
        const dir = folder('hard');
        const file = path.join(dir, 'a.txt');
        fs.writeFileSync(file, 'old');
        fs.linkSync(file, path.join(dir, 'b.txt'));
        assert.equal(await writeFileAtomic(file, 'both'), 'in-place');
        assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'both');
    });

    it('writes through a symlink in place, keeping the link', { skip: process.platform === 'win32' }, async () => {
        const dir = folder('symlink');
        const target = path.join(dir, 'target.txt');
        fs.writeFileSync(target, 'old');
        const link = path.join(dir, 'link.txt');
        fs.symlinkSync(target, link);
        assert.equal(await writeFileAtomic(link, 'via link'), 'in-place');
        assert.ok(fs.lstatSync(link).isSymbolicLink());
        assert.equal(fs.readFileSync(target, 'utf8'), 'via link');
    });
});
