import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatLogLine, LOG_FILES, LOG_MAX_BYTES, RotatingLogFile, rotatedName } from '../src/main/logFile.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-log-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

describe('RotatingLogFile (#506)', () => {
    it('keeps two files of 2 MB by default', () => {
        assert.equal(LOG_MAX_BYTES, 2 * 1024 * 1024);
        assert.equal(LOG_FILES, 2);
        assert.equal(rotatedName('sidecar.log', 0), 'sidecar.log');
        assert.equal(rotatedName('sidecar.log', 1), 'sidecar.1.log');
    });

    it('creates its folder and appends to what an earlier run left', () => {
        const dir = path.join(base, 'append', 'logs');
        const first = new RotatingLogFile(dir);
        assert.ok(first.write('one'));
        first.close();
        const second = new RotatingLogFile(dir);
        assert.ok(second.write('two'));
        second.close();
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.log'), 'utf8'), 'one\ntwo\n');
    });

    it('rotates before a line would pass the limit and keeps only the configured files', () => {
        const dir = path.join(base, 'rotate');
        const log = new RotatingLogFile(dir, 'sidecar.log', { maxBytes: 20, files: 2 });
        for (const line of ['aaaaaaaaa', 'bbbbbbbbb', 'ccccccccc', 'ddddddddd', 'eeeeeeeee']) {
            log.write(line);
        }
        log.close();
        assert.deepEqual(fs.readdirSync(dir).sort(), ['sidecar.1.log', 'sidecar.log']);
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.1.log'), 'utf8'), 'ccccccccc\nddddddddd\n');
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.log'), 'utf8'), 'eeeeeeeee\n');
        for (const name of fs.readdirSync(dir)) {
            assert.ok(fs.statSync(path.join(dir, name)).size <= 20);
        }
    });

    it('writes a line longer than the limit into a file of its own', () => {
        const dir = path.join(base, 'long');
        const log = new RotatingLogFile(dir, 'sidecar.log', { maxBytes: 10, files: 3 });
        log.write('short');
        log.write('x'.repeat(30));
        log.write('next');
        log.close();
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.2.log'), 'utf8'), 'short\n');
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.1.log'), 'utf8'), `${'x'.repeat(30)}\n`);
        assert.equal(fs.readFileSync(path.join(dir, 'sidecar.log'), 'utf8'), 'next\n');
    });

    it('turns itself off when the folder cannot be written, without throwing', () => {
        const blocker = path.join(base, 'blocker');
        fs.writeFileSync(blocker, '');
        const log = new RotatingLogFile(path.join(blocker, 'logs'));
        assert.equal(log.write('lost'), false);
        assert.equal(log.write('lost too'), false);
    });

    it('formats time, level and channel', () => {
        assert.equal(formatLogLine(new Date(Date.UTC(2026, 11, 5, 21, 0, 0)), 'warn', 'ide', 'hello'), '2026-12-05T21:00:00.000Z WARN  [ide] hello');
    });
});
