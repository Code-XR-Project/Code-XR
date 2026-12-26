import type { CodeXRApi, SceneInfo } from '../shared/api.ts';
import { ANALYSIS_KIND_INFO } from '../shared/analysisKinds.ts';
import { SCENE_HIGHLIGHT_BLOCK_KEYS, sceneHighlightBlock, type SceneHighlightBlock, type SceneHighlightFile, type SceneHighlightResult } from '../shared/sceneHighlight.ts';
import { t, type MessageKey } from '../shared/i18n/i18n.ts';
import { errorText } from '../shared/errorText.ts';

/**
 * #541 (O38): the window's side of "Show in scene": which scene is open and
 * which analysis it shows (so a turn's button can say why it is off), whether
 * a highlight is up (so "Clear highlight" shows, and the next turn clears it),
 * and the calls to the main process. main.ts feeds it the scene's lifecycle;
 * the chat view and the palette commands read it.
 */
export interface TurnSceneHighlight {
    /** Why a turn with `fileCount` edited files cannot be shown now, or null. */
    block(fileCount: number): SceneHighlightBlock | null;
    /** Whether a highlight this window asked for is up. */
    readonly active: boolean;
    show(files: readonly SceneHighlightFile[]): Promise<void>;
    clear(): Promise<void>;
    /** A new turn started (in any chat): a highlight that is up goes away. */
    turnStarted(): void;
    onDidChange(listener: () => void): () => void;
}

export interface SceneHighlightStore extends TurnSceneHighlight {
    sceneOpened(scene: SceneInfo): void;
    sceneClosed(): void;
}

const RESULT_KEYS: Readonly<Record<Exclude<SceneHighlightResult, { ok: true }>['reason'], MessageKey>> = {
    'no-scene': 'chat.sceneHighlight.noScene',
    unsupported: 'chat.sceneHighlight.otherAnalysis',
    'no-match': 'chat.sceneHighlight.noMatch',
};

export function createSceneHighlightStore(api: Pick<CodeXRApi, 'analysis' | 'codexr'>, onStatus: (message: string) => void): SceneHighlightStore {
    let scene: SceneInfo | null = null;
    let activeAnalysis: string | null = null;
    let active = false;
    let modeRequest = 0;
    const listeners = new Set<() => void>();
    const changed = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };

    function loadMode(): void {
        const asked = ++modeRequest;
        api.codexr.sceneModes().then((modes) => {
            if (asked === modeRequest && scene) {
                activeAnalysis = modes?.active ?? null;
                changed();
            }
        }, () => undefined);
    }

    api.codexr.onDidChangeSceneMode((event) => {
        if (scene && event.url === scene.url) {
            activeAnalysis = event.active;
            // The scene drops its outlines when it switches analysis (sceneHighlight.js).
            active = false;
            changed();
        }
    });

    const store: SceneHighlightStore = {
        block: (fileCount) => sceneHighlightBlock(scene ? { mode: ANALYSIS_KIND_INFO[scene.kind].mode, activeAnalysis } : null, fileCount),
        get active() {
            return active;
        },
        async show(files) {
            const blocked = store.block(files.length);
            if (blocked) {
                onStatus(t(SCENE_HIGHLIGHT_BLOCK_KEYS[blocked]));
                return;
            }
            try {
                const result = await api.analysis.highlightInScene({ files });
                if (!result.ok) {
                    onStatus(t(RESULT_KEYS[result.reason]));
                    return;
                }
                active = true;
                onStatus(files.length === 1 ? t('chat.sceneHighlight.shownOne') : t('chat.sceneHighlight.shownMany', { count: files.length }));
                changed();
            } catch (error) {
                onStatus(errorText(error));
            }
        },
        async clear() {
            const wasActive = active;
            active = false;
            if (wasActive) {
                changed();
            }
            await api.analysis.clearSceneHighlight().catch(() => undefined);
        },
        turnStarted() {
            if (active) {
                void store.clear();
            }
        },
        onDidChange(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        sceneOpened(next) {
            const other = scene?.url !== next.url;
            scene = next;
            if (other) {
                activeAnalysis = null;
                active = false;
            }
            changed();
            loadMode();
        },
        sceneClosed() {
            scene = null;
            activeAnalysis = null;
            active = false;
            modeRequest += 1;
            changed();
        },
    };
    return store;
}
