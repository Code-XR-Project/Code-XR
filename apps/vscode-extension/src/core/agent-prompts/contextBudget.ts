/**
 * #588: how much of an agent's context window is left, and when that is
 * little enough to warn the person (so they can start a fresh chat before the
 * agent compacts its context and forgets details). Fed by ACP
 * `usage_update` (`used` tokens of a `size`-token window).
 *
 * Pure: no `vscode`, no Node, no DOM and no runtime imports, so the Code-XR
 * IDE loads it in its sandboxed renderer and the VS Code extension's chat
 * (#216) can reuse it as is.
 */

/** The share of the window left at or below which the context meter warns. */
export const CONTEXT_LOW_THRESHOLD = 0.2;

/**
 * The share of the context window still free, from 0 to 1, or undefined when
 * the figures are not usable (no window size, not finite numbers). A window
 * used beyond its size has 0 left.
 */
export function contextLeftRatio(used: number, size: number): number | undefined {
    if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0 || used < 0) {
        return undefined;
    }
    return Math.min(1, Math.max(0, (size - used) / size));
}

/**
 * True when `threshold` (a share, 0.2 = 20 %) or less of the context window
 * is left. False when the figures are not usable: no warning without a
 * known window.
 */
export function isContextLow(used: number, size: number, threshold: number = CONTEXT_LOW_THRESHOLD): boolean {
    const left = contextLeftRatio(used, size);
    return left !== undefined && Number.isFinite(threshold) && left <= threshold;
}

/** The percentage of the window left, rounded down to a whole number (0-100), for the meter's text. */
export function contextLeftPercent(used: number, size: number): number | undefined {
    const left = contextLeftRatio(used, size);
    return left === undefined ? undefined : Math.floor(left * 100);
}
