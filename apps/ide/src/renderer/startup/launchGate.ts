/**
 * When the launch animation (#403) plays. #518: apart from launchModel.ts and
 * launchAnimation.ts, which load only when it does (launchController.ts).
 */

/** The animation plays for the first automatic analysis that starts this long after the window opened, at most. */
export const LAUNCH_WINDOW_MS = 45_000;

export interface LaunchGate {
    /** The `workbench.startupAnimation` setting. */
    readonly enabled: boolean;
    /** The analysis was started by the folder opening, not by the person. */
    readonly automatic: boolean;
    /** Milliseconds since the window's renderer started. */
    readonly sinceStartMs: number;
    readonly alreadyPlayed: boolean;
}

/** Only once per window, only for the analysis of the folder the IDE opened with. */
export function shouldPlayLaunchAnimation(gate: LaunchGate): boolean {
    return gate.enabled && gate.automatic && !gate.alreadyPlayed && gate.sinceStartMs >= 0 && gate.sinceStartMs <= LAUNCH_WINDOW_MS;
}
