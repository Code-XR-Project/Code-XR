/**
 * #527 (O25): "Ask to simplify". The prompt a host drafts when an agent turn
 * pushed functions over the Problems limits (`functionRegressions` in
 * core/metrics/functionMetricsDelta.ts): which functions, where, what each
 * measured before and after, against which limit, and how to simplify them.
 *
 * Pure and host-neutral like hotspotPrompt.ts: English Markdown addressed to
 * the agent, never sent by the host (the person reads it and presses Send).
 */

import type { MetricThresholds } from '../metrics/functionMetrics';
import {
    measureValue, regressionLimit, type FunctionRegression, type RegressionMetric,
} from '../metrics/functionMetricsDelta';
import { codeSpan } from './hotspotPrompt';

const LABELS: Readonly<Record<RegressionMetric, string>> = {
    complexity: 'CCN',
    lines: 'NLOC',
    parameters: 'parameters',
};

/** "CCN 9 -> 13 (limit 10)", or "CCN 13 (limit 10)" for a new function. */
function crossing(regression: FunctionRegression, metric: RegressionMetric, thresholds: MetricThresholds): string {
    const { before, after } = regression.delta;
    const now = after ? measureValue(metric, after) : 0;
    const was = before ? `${measureValue(metric, before)} -> ` : '';
    return `${LABELS[metric]} ${was}${now} (limit ${regressionLimit(metric, thresholds)})`;
}

/** One Markdown bullet per function: where it is and every limit it crossed. */
export function regressionLines(regressions: readonly FunctionRegression[], thresholds: MetricThresholds): string[] {
    return regressions.map((regression) => {
        const { delta } = regression;
        const where = `${codeSpan(delta.path)} (line ${delta.lineStart}${delta.before ? '' : ', new'})`;
        return `- ${codeSpan(delta.name)} in ${where}: ${regression.crossed.map((metric) => crossing(regression, metric, thresholds)).join('; ')}`;
    });
}

/** The draft asking the agent to bring the functions back under the limits. */
export function regressionPrompt(regressions: readonly FunctionRegression[], thresholds: MetricThresholds): string {
    const one = regressions.length === 1;
    return [
        `Your last changes pushed ${one ? 'this function' : 'these functions'} over the project's Code-XR limits. Simplify ${one ? 'it' : 'them'} to bring ${one ? 'it' : 'them'} back under the limits:`,
        '',
        ...regressionLines(regressions, thresholds),
        '',
        'Keep the behaviour and the public signatures unchanged. Split long functions into smaller, well-named ones, flatten nested conditions and remove duplication where that helps.',
        'Explain each change, and run the project\'s existing tests afterwards if there are any.',
    ].join('\n');
}
