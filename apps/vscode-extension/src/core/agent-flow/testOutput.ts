/**
 * The result of a test run that the exit code of its line does not say
 * (`npm test | tail`, `npm test; echo done`: the code is that of the last
 * command). It is read from what the runner printed, when the summary is
 * there; without it nobody knows. Pure.
 */
import type { AgentFlowStep } from './agentFlowModels';
import type { AgentFlowTestResult } from './agentFlowTurnSummaryTypes';
import { exitCodeSaysTests, isTestCommand, stepCommand } from './testCommands';

/** The last lines are the ones with the summary. */
const OUTPUT_CHARS = 100_000;
const COLORS = /\u001b\[[\d;]*m/g;

/** What each runner prints of the tests that failed. A pattern never crosses a line end: a long output has thousands. */
const FAILED = [
    /^[ \t]*(?:#|ℹ) (?:fail|cancelled) [1-9]/m, // node --test, tap
    /^[ \t]*(?:Tests|Test Suites|Test Files):?[ \t].*\b[1-9]\d* failed/m, // jest, vitest
    /^[ \t]*Errors[ \t]+[1-9]\d* error/m, // vitest
    /^[ \t]*[1-9]\d* failing\b/m, // mocha
    /^(?:=+ )?(?:\d+ \w+, )*[1-9]\d* (?:failed|errors?)\b.* in [\d.]+s/m, // pytest
    /^(?:test result: FAILED|error: \d+ targets? failed|error: test failed)/m, // cargo
    /^(?:--- FAIL:|FAIL[ \t]*$|FAIL[ \t]+\S+[ \t]+(?:[\d.]+s|\[))/m, // go
    /^FAILED \((?:failures|errors)=/m, // unittest
    /^[ \t]*Failed![ \t]+-/m, // dotnet
    /^npm (?:ERR!|error) (?:Test failed|Lifecycle script `(?!compile|build|lint|format|type|clean)[^`]*test)/m,
];
/** And of a run in which all of them passed. */
const PASSED = [
    /^[ \t]*(?:#|ℹ) fail 0\b/m,
    /^[ \t]*Tests:?[ \t].*\b[1-9]\d* passed/m,
    /^[ \t]*[1-9]\d* passing\b/m,
    /^(?:=+ )?(?:\d+ \w+, )*[1-9]\d* passed\b.* in [\d.]+s/m,
    /^test result: ok/m,
    /^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))/m,
    /^OK(?: \(.*\))?[ \t]*$/m,
    /^[ \t]*Passed![ \t]+-/m,
];

function summaryIn(output: string): 'pass' | 'fail' | undefined {
    const text = output.slice(-OUTPUT_CHARS).replace(COLORS, '').replace(/\r/g, '');
    if (FAILED.some((pattern) => pattern.test(text))) { return 'fail'; }
    return PASSED.some((pattern) => pattern.test(text)) ? 'pass' : undefined;
}

/** For the event of a command that ended: what its output says of its tests, when its exit code does not. */
export function printedResult(command: string | undefined, output: string): { printed?: 'pass' | 'fail' } {
    if (!command || !output || !isTestCommand(command) || exitCodeSaysTests(command, 0) && exitCodeSaysTests(command, 1)) { return {}; }
    const printed = summaryIn(output);
    return printed ? { printed } : {};
}

type EndedStep = Pick<AgentFlowStep, 'kind' | 'command' | 'title' | 'status' | 'exitCode' | 'printed'>;

function hasEnded(step: EndedStep): boolean {
    return typeof step.exitCode === 'number' || step.status === 'done' || step.status === 'failed';
}

/** A test step's result: `none` until it ends, `unknown` when nothing says it. */
export function testResultOf(step: EndedStep): AgentFlowTestResult {
    if (!hasEnded(step)) { return 'none'; }
    if (step.printed === 'unknown') { return 'unknown'; }
    const failed = step.status === 'failed' || Boolean(step.exitCode);
    if (exitCodeSaysTests(stepCommand(step) ?? '', failed ? 1 : 0)) { return failed ? 'fail' : 'pass'; }
    return step.printed ?? 'unknown';
}
