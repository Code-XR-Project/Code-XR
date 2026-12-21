import { t } from '../../shared/i18n/i18n.ts';
import type { CodeXRApi } from '../../shared/api.ts';
import type { LaunchAnimation } from './launchAnimation.ts';
import { shouldPlayLaunchAnimation } from './launchGate.ts';
import codeXrLogoUrl from '../../../../vscode-extension/resources/icon.svg?url';

/**
 * When the launch animation (#403) plays, and what waits for it: the first
 * automatic analysis of the folder the IDE opened with, with
 * `workbench.startupAnimation` on. The scene is a native view drawn over the
 * page, so a scene that opens while the animation still plays is shown only
 * once the overlay is gone (`afterAnimation`).
 *
 * #518: the animation and its model load when it is about to play, not with
 * the page; what waits for it also waits while they load.
 */
export interface StartupAnimation {
    /** An analysis started; `automatic` when the folder opening started it. */
    analysisStarted(automatic: boolean): void;
    analysisFinished(ok: boolean): void;
    /** Runs `show` now, or once the animation has left the screen. */
    afterAnimation(show: () => void): void;
    /** CI12: the animation starts playing (what is on screen steps aside until `afterAnimation`). */
    onDidStart(listener: () => void): void;
}

export function createStartupAnimation(deps: {
    readonly app: Pick<CodeXRApi['app'], 'onProgress'>;
    readonly workspace: Pick<CodeXRApi['workspace'], 'current' | 'listFiles'>;
    /** The `workbench.startupAnimation` setting. */
    enabled(): boolean;
}): StartupAnimation {
    const createdAt = performance.now();
    let played = false;
    let current: LaunchAnimation | null = null;
    /** The animation's module is loading: it will play. */
    let loading = false;
    /** The analysis ended while it loaded. */
    let endedEarly: boolean | null = null;
    let pending: Array<() => void> = [];
    const started = new Set<() => void>();

    // The scene and the guided tour may both be waiting.
    const release = (): void => {
        const waiting = pending;
        pending = [];
        for (const show of waiting) {
            show();
        }
    };
    const start = (animation: LaunchAnimation): void => {
        current = animation;
        for (const listener of started) {
            listener();
        }
        if (endedEarly !== null) {
            animation.analysisEnded(endedEarly);
            endedEarly = null;
        }
        const unsubscribe = deps.app.onProgress((event) => animation.progress(event));
        void animation.done.then(() => {
            unsubscribe();
            current = null;
            release();
        });
    };

    return {
        analysisStarted(automatic: boolean): void {
            const play = shouldPlayLaunchAnimation({ enabled: deps.enabled(), automatic, sinceStartMs: performance.now() - createdAt, alreadyPlayed: played });
            if (automatic) {
                // Only the first automatic analysis of the window may play it.
                played = true;
            }
            if (!play) {
                return;
            }
            loading = true;
            void import('./launchAnimation.ts').then(({ playLaunchAnimation }) => {
                loading = false;
                start(playLaunchAnimation({
                    projectName: deps.workspace.current().then((workspace) => workspace?.name ?? t('launch.yourProject')),
                    files: deps.workspace.listFiles().then((list) => list.files, () => []),
                    logoUrl: codeXrLogoUrl,
                    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
                }));
            }, () => {
                // Not played after all: whatever waits goes on.
                loading = false;
                release();
            });
        },
        analysisFinished(ok: boolean): void {
            if (current) {
                current.analysisEnded(ok);
            } else if (loading) {
                endedEarly = ok;
            }
        },
        afterAnimation(show: () => void): void {
            if (current || loading) {
                pending.push(show);
            } else {
                show();
            }
        },
        onDidStart(listener: () => void): void {
            started.add(listener);
        },
    };
}
