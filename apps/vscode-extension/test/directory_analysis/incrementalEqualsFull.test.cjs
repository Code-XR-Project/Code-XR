'use strict';

/**
 * Whatever is saved, created, deleted, moved or replaced in a project, the
 * data.json the watcher keeps must be the one a new analysis would write: same
 * files, same numbers, same heat, same order. Random edits on a git repository,
 * with the real Python backend.
 *
 * CODEXR_DIFF_SEED repeats a run (the seed is in every failure message) and
 * CODEXR_DIFF_ROUNDS makes it longer. It needs an interpreter: CODEXR_PYTHON,
 * or python3 / python on the PATH.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

const { withLiveSession, skipFolderReplacedAtOnce } = require('../helpers/liveSession.cjs');

const python = [process.env.CODEXR_PYTHON, 'python3', 'python'].filter(Boolean)
    .map((command) => spawnSync(command, ['-c', 'import sys; assert sys.version_info >= (3, 9); print(sys.executable)'], { encoding: 'utf8' }))
    .find((run) => run.status === 0)?.stdout.trim();

function randomFrom(seed) {
    let state = seed >>> 0;
    return (below) => {
        state = (state + 0x6D2B79F5) >>> 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
    };
}

const SNIPPETS = {
    py: (n) => `# note ${n}\nclass C${n}:\n    def m(self, a, b):\n        if a and b:\n            return ${n}\n        return 0\n\n`,
    ts: (n) => `// note ${n}\nexport class C${n} { m(a: number) { for (const x of [a]) { if (x > ${n}) { return x; } } return 0; } }\n\n`,
    go: (n) => `// note ${n}\nfunc F${n}(a int) int {\n\tif a > ${n} {\n\t\treturn a\n\t}\n\treturn 0\n}\n\n`,
    css: (n) => `.c${n} { color: red; }\n`,
    txt: (n) => `${n}\n`,
};
const FOLDERS = ['', 'src/', 'src/deep/er/', 'con espacios/', 'año/', 'log/', 'node_modules/x/', 'Pkg.lib/', 'src-2/', '.hidden/'];

/** Saving the same text again moves the date of the file and measures nothing: the watcher skips it on purpose. */
const withoutDates = ({ timestamp: _t, modifiedAtMs: _ms, modifiedAtIso: _iso, ...entry }) => entry;

async function compareAfterRandomEdits(seed, rounds) {
    const random = randomFrom(seed);
    const pick = (list) => list[random(list.length)];
    const text = (name) => Array.from({ length: random(5) }, () => SNIPPETS[name.split('.').pop()](random(50))).join('');
    const newName = () => `${pick(FOLDERS)}${pick(['a', 'b', 'Zeta', 'm_1', 'niño'])}${random(4)}.${pick(['py', 'py', 'ts', 'go', 'txt'])}`;
    const files = { 'style.css': 'a {}\n', 'src/view.jsx': 'const a = 1;\n' };
    for (let index = 0; index < 25; index += 1) {
        const name = newName();
        files[name] = text(name);
    }
    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });

    await withLiveSession({
        files, python, delayMs: 40,
        prepare: (root) => {
            git(root, 'init', '-q');
            git(root, 'add', '-A');
            git(root, 'commit', '-qm', 'first');
        },
    }, async ({ root, at, write, settle, until, data, fullAnalysis }) => {
        // The paths that are ignored by both would hide nothing: they are part of the draw on purpose.
        const existing = () => execFileSync('git', ['ls-files', '-co', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')
            .filter((name) => name && /\.(py|ts|go|txt)$/.test(name) && fs.existsSync(at(name)));
        const steps = {
            edit: () => { const name = pick(existing()); write(name, text(name)); return name; },
            touch: () => { const name = pick(existing()); fs.utimesSync(at(name), new Date(), new Date()); return name; },
            create: () => { const name = newName(); write(name, text(name)); return name; },
            remove: () => { const name = pick(existing()); fs.rmSync(at(name)); return name; },
            replace: () => { const name = pick(existing()); write(`${name}.tmp`, text(name)); fs.renameSync(at(`${name}.tmp`), at(name)); return name; },
            move: () => { const name = pick(existing()); const to = newName(); write(to, ''); fs.renameSync(at(name), at(to)); return `${name} -> ${to}`; },
            moveFolder: () => {
                const [from, to] = random(2) ? ['src', 'moved'] : ['moved', 'src'];
                if (!fs.existsSync(at(from)) || fs.existsSync(at(to))) { return 'none'; }
                fs.renameSync(at(from), at(to));
                return `${from}/ -> ${to}/`;
            },
            replaceFolder: () => {
                const names = existing().filter((name) => name.startsWith('src/'));
                const texts = names.map((name) => fs.readFileSync(at(name), 'utf8') + SNIPPETS[name.split('.').pop()](1));
                fs.rmSync(at('src'), { recursive: true, force: true });
                names.forEach((name, index) => write(name, texts[index]));
                return `src/ (${names.length})`;
            },
        };
        const kinds = ['edit', 'edit', 'edit', 'touch', 'create', 'create', 'remove', 'replace', 'move', ...(skipFolderReplacedAtOnce ? [] : ['moveFolder', 'replaceFolder'])];
        const log = [];
        for (let round = 1; round <= rounds; round += 1) {
            const count = 1 + random(6);
            for (let index = 0; index < count && existing().length > 3; index += 1) {
                const kind = pick(kinds);
                log.push(`${round} ${kind} ${steps[kind]()}`);
            }
            await settle(450);
            // On a busy machine an event may come after the quiet time: what counts is that the data gets there.
            const full = (await fullAnalysis()).map(withoutDates);
            await until(() => isDeepStrictEqual(data().map(withoutDates), full));
            assert.deepEqual(data().map(withoutDates), full, `seed ${seed}, round ${round}:\n${log.slice(-12).join('\n')}`);
        }
    });
}

test('after random edits the live data.json is the one of a new analysis', { skip: python ? false : 'no Python interpreter' }, async () => {
    const seed = Number(process.env.CODEXR_DIFF_SEED) || 1249;
    await compareAfterRandomEdits(seed, Number(process.env.CODEXR_DIFF_ROUNDS) || 6);
});
