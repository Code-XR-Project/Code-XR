/**
 * Which shell commands run tests: the test runs of a turn summary (#1127) and
 * of the session report. Pure.
 */
import type { AgentFlowStep } from './agentFlowModels';
import { pathsFrom } from './shellFolders';
import { type SimpleCommand, simpleCommands } from './shellWords';

/** Test runners that are a test run on their own (`pytest -k x`, `jest src`). */
const TEST_RUNNERS = new Set([
    'jest', 'vitest', 'mocha', 'ava', 'tap', 'jasmine', 'karma', 'pytest', 'py.test', 'nosetests', 'tox', 'nox',
    'rspec', 'phpunit', 'pest', 'ctest', 'bats', 'busted', 'prove',
]);
/** Runners that do more than run tests (`playwright install`), and the subcommands that run them. */
const BROWSER_RUNNERS = new Map([['playwright', ['test']], ['cypress', ['run', 'open']]]);
/** Tools that run another command inside an environment (`uv run pytest`, `docker compose exec app npm test`). */
const ENVIRONMENT_TOOLS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye', 'bundle', 'docker', 'docker-compose', 'podman']);
/** Build tools that take several tasks at once, `check` and `verify` among those that run the tests. */
const TASK_TOOLS = new Set(['mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'just']);
/** Package scripts and task names that run tests: `test`, `test:unit`, `unit-test`, `e2e`, `check:tests`. */
const TEST_SCRIPT = /^(test|tests|e2e|spec|unit|integration)([:\-_.].*)?$|^[\w.-]*[:\-_](test|tests|spec|e2e)([:\-_.].*)?$/i;
/** And those that only prepare or check them: `compile-tests`, `lint:tests`. */
const NO_TEST_SCRIPT = /^(compile|build|lint|format|type-?check|clean)[:\-_]/i;
/** Build tools whose `test` subcommand runs the tests (`go test ./...`, `cargo test`, `mvn test`). */
const TEST_SUBCOMMAND_TOOLS = new Set(['go', 'cargo', 'dotnet', 'deno', 'bun', 'swift', 'mix', 'zig', 'flutter', 'dart', 'stack', 'cabal', 'sbt', 'lein', 'rake', 'nx', 'turbo']);
/** Package managers whose scripts (`npm run test:unit`, `yarn test`) may be test scripts. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx']);

/** Commands that run the one that follows (`cross-env CI=1 jest`, `c8 mocha`, `xvfb-run -a npm test`, `find . | xargs jest`). */
const COMMAND_WRAPPERS = new Set(['cross-env', 'dotenv', 'c8', 'nyc', 'xvfb-run', 'xargs', 'watch']);

function wrappedRunsTests(words: string[]): boolean {
    const at = words.findIndex((word, i) => i > 0 && !/^(-|\d+$|\w+=)/.test(word));
    return at > 0 && segmentRunsTests(words.slice(at));
}

/** `node --test`, `python -m pytest`, `coverage run -m unittest`. */
function interpreterRunsTests(words: string[]): boolean {
    const module = words.indexOf('-m');
    return words.includes('--test') || module >= 0 && ['pytest', 'unittest', 'nose', 'tox'].includes((words[module + 1] || '').toLowerCase());
}

/** `npm test`, `npm run test:unit`, `yarn jest`, `npx jest`, `pnpm --filter x test`. */
function packageScriptRunsTests(args: string[]): boolean {
    const at = ['run', 'run-script', 'exec', 'dlx', 'x'].includes(args[0]) ? 1 : 0;
    const script = args[at];
    if (!script) { return false; }
    if (COMMAND_WRAPPERS.has(script)) { return wrappedRunsTests(args.slice(at)); }
    if (NO_TEST_SCRIPT.test(script)) { return false; }
    return runnerRunsTests(script.toLowerCase(), args.slice(at + 1)) || TEST_SCRIPT.test(script) || script === 't';
}

/** A test runner called by its own name (`jest src`, `playwright test`). */
function runnerRunsTests(name: string, args: string[]): boolean {
    return TEST_RUNNERS.has(name) || (BROWSER_RUNNERS.get(name)?.includes(args[0]) ?? false);
}

/** `gradle :app:test`, `mvn clean verify`, `make -j4 check`. */
function taskRunsTests(task: string): boolean {
    const name = task.replace(/^.*:/, '');
    return TEST_SCRIPT.test(name) || /^(check|verify|\w+Test)$/.test(name);
}

/** The command after `uv run` or `docker exec app`, wherever its options end. */
function environmentRunsTests(words: string[]): boolean {
    const run = words.findIndex((word) => word === 'run' || word === 'exec');
    return run > 0 && words.some((_, i) => i > run && segmentRunsTests(words.slice(i)));
}

/** A command that runs another one: what matters is the other one. */
function innerRunsTests(name: string, words: string[]): boolean {
    return COMMAND_WRAPPERS.has(name) ? wrappedRunsTests(words) : environmentRunsTests(words);
}

/** True when one simple command (its words) runs tests. */
function segmentRunsTests(words: string[]): boolean {
    const [first = '', ...rest] = words;
    const name = first.replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
    const args = rest.filter((word) => !word.startsWith('-'));
    if (runnerRunsTests(name, args)) { return true; }
    if (COMMAND_WRAPPERS.has(name) || ENVIRONMENT_TOOLS.has(name)) { return innerRunsTests(name, words); }
    if (TASK_TOOLS.has(name)) { return args.some(taskRunsTests); }
    if (/^(node|py(thon[\d.]*)?|coverage)$/.test(name)) { return interpreterRunsTests(words); }
    if (PACKAGE_MANAGERS.has(name)) { return packageScriptRunsTests(args); }
    return TEST_SUBCOMMAND_TOOLS.has(name) && TEST_SCRIPT.test(args[0] ?? '');
}

/**
 * True when a shell command runs tests (any of its simple commands): the
 * test runs a turn summary lists. Best effort over the common runners of
 * JS/TS, Python, Go, Rust, JVM, .NET, Ruby and PHP; `npm run lint` or a
 * build is not a test.
 */
export function isTestCommand(command: string | undefined | null): boolean {
    if (!command) { return false; }
    return simpleCommands(command).some((part) => segmentRunsTests(part.words));
}

/** `set -o pipefail`, `set -euo pipefail`: a pipe fails with any of its commands. */
function setsPipefail(words: string[]): boolean {
    return words[0] === 'set' && words.includes('pipefail');
}

/** Commands that nearly never are the one that failed in a line. */
export const QUIET_COMMANDS = new Set(['cd', 'pushd', 'popd', 'echo', 'export', 'set', 'pwd', 'true', 'sleep', 'mkdir', 'clear', 'source', '.', 'nvm', undefined]);

/**
 * Whether the exit code of a line is that of its tests. After a pipe it is
 * that of the last command (`npm test | tail`), and after `;` too
 * (`npm test; echo done`). A zero says that all went well up to the end of
 * an `a && b`; another code does not say which one failed
 * (`npm run build && npm test`, `npm test && npm run lint`).
 */
export function exitCodeSaysTests(command: string, code: number): boolean {
    let tested = false;
    let pipefail = false;
    let mayHaveFailed = false;
    for (const part of simpleCommands(command).filter(({ words }) => words.length > 0)) {
        pipefail ||= setsPipefail(part.words);
        const isTest = segmentRunsTests(part.words);
        mayHaveFailed &&= part.needsPrevious === true;
        const alike = isTest || QUIET_COMMANDS.has(part.words[0]);
        if (isTest && code !== 0 && mayHaveFailed || tested && !endsAsBefore(part, code, alike, pipefail)) { return false; }
        tested ||= isTest;
        mayHaveFailed ||= !alike;
    }
    return true;
}

/** After the tests, a command that leaves their result as the code of the line. */
function endsAsBefore(part: SimpleCommand, code: number, alike: boolean, pipefail: boolean): boolean {
    if (part.piped) { return pipefail; }
    return part.needsPrevious === true && (code === 0 || alike) || code !== 0 && part.otherwise === true;
}

/** The command a step ran: its own field, or an execute step's title (the IDE's ACP chats). */
export function stepCommand(step: Pick<AgentFlowStep, 'kind' | 'command' | 'title'>): string | undefined {
    return step.command || (step.kind === 'execute' ? step.title : undefined);
}

/** What a shell line can be drawn as (a permission wait carries a command too, and runs nothing). */
const SHELL_KINDS = new Set<AgentFlowStep['kind']>(['execute', 'write', 'read', 'search']);

/** A step that ran tests, also one that read or changed files in the same line (`rm old.ts && npm test`). A rejected one never ran. */
export function isTestStep(step: Pick<AgentFlowStep, 'kind' | 'command' | 'title' | 'notRun'>): boolean {
    return SHELL_KINDS.has(step.kind) && !step.notRun && isTestCommand(stepCommand(step));
}

/**
 * The commands of a line without where its tests' output goes, and the files
 * it goes to, also through a pipe: the log of a test run is a file of the
 * step, not an edit. A command after `&&` or `;` writes files of its own.
 */
export function separateTestLogs(commands: SimpleCommand[]): { commands: SimpleCommand[]; logs: string[] } {
    const logs: string[] = [];
    let afterTests = false;
    const rest = commands.flatMap((command) => {
        const [name = '', ...args] = command.words;
        afterTests = segmentRunsTests(command.words) || (afterTests && command.piped === true);
        if (!afterTests) { return [command]; }
        logs.push(...command.outputs, ...(name === 'tee' ? pathsFrom(command.dir, args.filter((word) => !word.startsWith('-'))) : []));
        return name === 'tee' ? [] : [{ ...command, outputs: [] }];
    });
    return { commands: rest, logs };
}
