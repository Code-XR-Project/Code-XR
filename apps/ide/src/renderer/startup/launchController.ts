import { t } from '../../shared/i18n/i18n.ts';
import type { CodeXRApi } from '../../shared/api.ts';
import { playLaunchAnimation, type LaunchAnimation } from './launchAnimation.ts';
import { shouldPlayLaunchAnimation } from './launchModel.ts';
import codeXrLogoUrl from '../../../../vscode-extension/resources/icon.svg?url';

/**
 * When the launch animation (#403) plays, and what waits for it: the first
 * automatic analysis of the folder the IDE opened with, with
 * `workbench.startupAnimation` on. The scene is a native view drawn over the
 * page, so a scene that opens while the animation still plays is shown only
 * once the overlay is gone (`afterAnimation`).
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
    let pending: Array<() => void> = [];
    const started = new Set<() => void>();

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
            const animation = playLaunchAnimation({
                projectName: deps.workspace.current().then((workspace) => workspace?.name ?? t('launch.yourProject')),
                files: deps.workspace.listFiles().then((list) => list.files, () => []),
                logoUrl: codeXrLogoUrl,
                reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
            });
            current = animation;
            for (const listener of started) {
                listener();
            }
            const unsubscribe = deps.app.onProgress((event) => animation.progress(event));
            void animation.done.then(() => {
                unsubscribe();
                current = null;
                // The scene and the guided tour may both be waiting.
                const waiting = pending;
                pending = [];
                for (const show of waiting) {
                    show();
                }
            });
        },
        analysisFinished(ok: boolean): void {
            current?.analysisEnded(ok);
        },
        afterAnimation(show: () => void): void {
            if (current) {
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
