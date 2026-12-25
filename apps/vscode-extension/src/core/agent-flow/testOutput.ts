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

/** What each runner prints of the tests that failed. */
const FAILED = [
    /^\s*(?:#|ℹ) fail [1-9]/m, // node --test, tap
    /^\s*(?:Tests|Test Suites|Test Files):?\s.*\b[1-9]\d* failed/m, // jest, vitest
    /^\s*[1-9]\d* failing\b/m, // mocha
    /^(?:=+ )?.*\b[1-9]\d* (?:failed|errors?)\b.* in [\d.]+s/m, // pytest
    /^test result: FAILED/m, // cargo
    /^(?:--- FAIL:|FAIL\s+\S+\s+(?:[\d.]+s|\[))/m, // go
    /^FAILED \((?:failures|errors)=/m, // unittest
    /^\s*Failed!\s+-/m, // dotnet
    /^npm (?:ERR!|error) (?:Test failed|Lifecycle script `[^`]*test)/m,
];
/** And of a run in which all of them passed. */
const PASSED = [
    /^\s*(?:#|ℹ) fail 0\b/m,
    /^\s*Tests:?\s.*\b[1-9]\d* passed/m,
    /^\s*[1-9]\d* passing\b/m,
    /^(?:=+ )?.*\b[1-9]\d* passed\b.* in [\d.]+s/m,
    /^test result: ok/m,
    /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/m,
    /^OK(?: \(.*\))?\s*$/m,
    /^\s*Passed!\s+-/m,
];

function summaryIn(output: string): 'pass' | 'fail' | undefined {
    const text = output.slice(-OUTPUT_CHARS).replace(COLORS, '');
    if (FAILED.some((pattern) => pattern.test(text))) { return 'fail'; }
    return PASSED.some((pattern) => pattern.test(text)) ? 'pass' : undefined;
}

/** For the event of a command that ended: what its output says of its tests, when its exit code does not. */
export function printedResult(command: string | undefined, output: string): { printed?: 'pass' | 'fail' } {
    if (!command || !output || !isTestCommand(command) || exitCodeSaysTests(command, 0)) { return {}; }
    const printed = summaryIn(output);
    return printed ? { printed } : {};
}

/** A test step's result: `none` until it ends, `unknown` when nothing says it. */
export function testResultOf(step: Pick<AgentFlowStep, 'kind' | 'command' | 'title' | 'status' | 'exitCode' | 'printed'>): AgentFlowTestResult {
    const ended = typeof step.exitCode === 'number' || step.status === 'done' || step.status === 'failed';
    if (!ended) { return 'none'; }
    const failed = step.status === 'failed' || Boolean(step.exitCode);
    if (exitCodeSaysTests(stepCommand(step) ?? '', failed ? 1 : 0)) { return failed ? 'fail' : 'pass'; }
    return step.printed ?? 'unknown';
}
