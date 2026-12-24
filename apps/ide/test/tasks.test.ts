import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    findProgram, interpreterFor, makeTargets, makeTasks, matchersFor, npmTasks, packageManagerOf, shellCommand, shellKind,
    USER_TASKS_TEMPLATE, userTasks,
} from '../src/shared/tasks.ts';
import { matchProblems, workspacePath } from '../src/main/tasks/problemMatchers.ts';

describe('Task detection (#176)', () => {
    it('lists package.json scripts with the folder\'s package manager, without lifecycle hooks', () => {
        const json = JSON.stringify({ scripts: { build: 'tsc -p .', prebuild: 'rimraf dist', lint: 'eslint src', test: 'node --test', 'postinstall-like': 'x', bad: 3 } });
        const tasks = npmTasks(json, 'npm', '/bin/bash');
        assert.deepEqual(tasks.map((task) => task.id), ['npm:build', 'npm:lint', 'npm:test', 'npm:postinstall-like']);
        assert.equal(tasks[0]?.command, 'npm run build');
        assert.deepEqual(tasks[0]?.problemMatchers, ['tsc']);
        assert.deepEqual(tasks[1]?.problemMatchers, ['eslint']);
        assert.deepEqual(tasks[2]?.problemMatchers, []);
        assert.equal(npmTasks(json, 'pnpm', '/bin/bash')[0]?.label, 'pnpm: build');
        assert.equal(npmTasks('{"scripts":{"a b":"x"}}', 'npm', '/bin/bash')[0]?.command, "npm run 'a b'");
        assert.deepEqual(npmTasks('{}', 'npm', '/bin/bash'), []);
        assert.throws(() => npmTasks('{', 'npm', '/bin/bash'), /not valid JSON/);
    });

    it('picks the package manager by lock file', () => {
        assert.equal(packageManagerOf(new Set(['package.json'])), 'npm');
        assert.equal(packageManagerOf(new Set(['pnpm-lock.yaml'])), 'pnpm');
        assert.equal(packageManagerOf(new Set(['yarn.lock'])), 'yarn');
        assert.equal(packageManagerOf(new Set(['bun.lock'])), 'bun');
    });

    it('finds the explicit targets of a Makefile', () => {
        const makefile = [
            'CC := gcc', 'VERSION = 1', '.PHONY: all clean', 'all: build', 'build test: deps', '\tgcc -o x x.c', '%.o: %.c', 'clean:', 'docs/site:', 'x ::= y', '# comment:',
        ].join('\n');
        assert.deepEqual(makeTargets(makefile), ['all', 'build', 'test', 'clean', 'docs/site']);
        assert.equal(makeTasks('all:\n', 'cmd.exe')[0]?.command, 'make all');
    });

    it('reads user tasks, with comments, trailing commas and named matchers', () => {
        const text = `{
            // the person's own
            "tasks": [
                { "label": "Typecheck", "command": "npx tsc --noEmit", },
                { "label": "Lint", "command": "npm run lint", "problemMatchers": ["eslint", "nope"] },
                { "label": "Quiet", "command": "npx tsc", "problemMatchers": [] },
                { "label": "Typecheck", "command": "duplicate" },
                { "label": "", "command": "no label" },
                { "label": "No command" },
                "junk",
            ],
        }`;
        const tasks = userTasks(text);
        assert.deepEqual(tasks.map((task) => [task.id, task.command, task.problemMatchers]), [
            ['user:Typecheck', 'npx tsc --noEmit', ['tsc']],
            ['user:Lint', 'npm run lint', ['eslint']],
            ['user:Quiet', 'npx tsc', []],
        ]);
        assert.deepEqual(userTasks(USER_TASKS_TEMPLATE).length, 1);
        assert.throws(() => userTasks('{ "tasks": [ }'), /not valid JSON/);
        const [task] = userTasks('{"tasks": [{"label": "//not a comment", /* x */ "command": "echo [a,] {b, }", "problemMatchers": [],}, // last\n]}');
        assert.deepEqual([task?.label, task?.command], ['//not a comment', 'echo [a,] {b, }'], 'a comma before a bracket inside a string stays (IDE-B1)');
    });

    it('attaches matchers by what a command runs', () => {
        assert.deepEqual(matchersFor('tsc -p tsconfig.json && eslint .'), ['tsc', 'eslint']);
        assert.deepEqual(matchersFor('node_modules/.bin/tsc'), ['tsc']);
        assert.deepEqual(matchersFor('vue-tsc --noEmit'), ['tsc']);
        assert.deepEqual(matchersFor('echo tscx; eslintrc'), []);
    });
});

describe('Run Current File (#176)', () => {
    it('chooses the interpreter by extension, with the configured ones first', () => {
        assert.deepEqual(interpreterFor('/p/a.py', 'linux', {}), { program: 'python3', args: [], setting: 'run.pythonInterpreter' });
        assert.equal(interpreterFor('C:\\p\\a.py', 'win32', {})?.program, 'python');
        assert.equal(interpreterFor('/p/a.py', 'darwin', { 'run.pythonInterpreter': ' /p/.venv/bin/python ' })?.program, '/p/.venv/bin/python');
        assert.equal(interpreterFor('/p/a.ts', 'linux', {})?.program, 'node');
        assert.equal(interpreterFor('/p/a.MJS', 'linux', { 'run.nodeInterpreter': 'bun' })?.program, 'bun');
        assert.deepEqual(interpreterFor('/p/main.go', 'linux', {}), { program: 'go', args: ['run'] });
        assert.equal(interpreterFor('/p/notes.txt', 'linux', {}), null);
        assert.equal(interpreterFor('/p/Makefile', 'linux', {}), null);
    });

    it('finds a program on PATH, with PATHEXT on Windows', async () => {
        const posix = new Set(['/usr/bin/python3', '/opt/py/bin/python']);
        const exists = (file: string): Promise<boolean> => Promise.resolve(posix.has(file) || windows.has(file));
        const windows = new Set(['C:\\Python\\python.EXE'.toLowerCase(), 'C:\\Python\\python.exe']);
        assert.equal(await findProgram('python3', { PATH: '/bin:/usr/bin' }, 'linux', exists), '/usr/bin/python3');
        assert.equal(await findProgram('/opt/py/bin/python', { PATH: '' }, 'linux', exists), '/opt/py/bin/python');
        assert.equal(await findProgram('ruby', { PATH: '/bin:/usr/bin' }, 'linux', exists), null);
        assert.equal(await findProgram('python', { Path: 'C:\\Windows;C:\\Python\\', PATHEXT: '.COM;.EXE' }, 'win32', exists), 'C:\\Python\\python.exe');
    });

    it('quotes a command line for the shell it runs in', () => {
        assert.equal(shellKind('/usr/bin/zsh'), 'posix');
        assert.equal(shellKind('C:\\Windows\\System32\\cmd.exe'), 'cmd');
        assert.equal(shellKind('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'powershell');
        assert.equal(shellCommand('/bin/bash', ['/usr/bin/python3', "/p/it's here.py"]), `/usr/bin/python3 '/p/it'\\''s here.py'`);
        assert.equal(shellCommand('cmd.exe', ['C:\\Python\\python.exe', 'C:\\My Code\\a.py']), 'C:\\Python\\python.exe "C:\\My Code\\a.py"');
        assert.throws(() => shellCommand('cmd.exe', ['C:\\a%PATH%.py']), /safely/);
        assert.equal(shellCommand('pwsh', ['C:\\Program Files\\Python\\python.exe', "C:\\it's.py"]), "& 'C:\\Program Files\\Python\\python.exe' 'C:\\it''s.py'");
        assert.equal(shellCommand('pwsh', ['npm', 'run', 'build']), 'npm run build');
    });
});

describe('Problem matchers (#176)', () => {
    const root = '/work/proj';

    it('reads tsc output, plain and pretty, coloured or not', () => {
        const output = [
            'src/a.ts(3,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
            '\u001b[96msrc/b.ts\u001b[0m:\u001b[93m10\u001b[0m:\u001b[93m2\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2304: \u001b[0mCannot find name \'x\'.',
            '/elsewhere/c.ts(1,1): error TS1: outside',
            'Found 2 errors.',
        ].join('\r\n');
        const problems = matchProblems(output, ['tsc'], root, 'linux');
        assert.deepEqual(problems.map((p) => [p.path, p.startLine, p.startColumn, p.severity, p.code, p.source, p.origin]), [
            ['src/a.ts', 3, 7, 'error', 'TS2322', 'tsc', 'task'],
            ['src/b.ts', 10, 2, 'error', 'TS2304', 'tsc', 'task'],
        ]);
        assert.equal(problems[1]?.message, 'Cannot find name \'x\'.');
    });

    it('reads ESLint\'s stylish report', () => {
        const output = [
            '',
            '/work/proj/src/a.js',
            '   1:10  error    \'x\' is defined but never used  no-unused-vars',
            '  12:3   warning  Unexpected console statement    no-console',
            '',
            '/work/proj/src/b.js',
            '  4:1  error  Parsing error: Unexpected token',
            '',
            '\u2716 3 problems (2 errors, 1 warning)',
        ].join('\n');
        const problems = matchProblems(output, ['eslint'], root, 'linux');
        assert.deepEqual(problems.map((p) => [p.path, p.startLine, p.startColumn, p.severity, p.code]), [
            ['src/a.js', 1, 10, 'error', 'no-unused-vars'],
            ['src/a.js', 12, 3, 'warning', 'no-console'],
            ['src/b.js', 4, 1, 'error', undefined],
        ]);
        assert.equal(problems[0]?.message, '\'x\' is defined but never used');
        assert.deepEqual(matchProblems(output, ['tsc'], root, 'linux'), [], 'only the named matchers run');
    });

    it('keeps paths inside the folder, on both path styles', () => {
        assert.equal(workspacePath('src\\a.ts', 'C:\\work', 'win32'), 'src/a.ts');
        assert.equal(workspacePath('C:\\work\\src\\a.ts', 'C:\\work', 'win32'), 'src/a.ts');
        assert.equal(workspacePath('D:\\x.ts', 'C:\\work', 'win32'), null);
        assert.equal(workspacePath('../x.ts', '/work', 'linux'), null);
        assert.equal(workspacePath('/work', '/work', 'linux'), null);
    });
});
