import type { CodeXRApi, SceneRefactorEvent } from '../shared/api.ts';
import { handsRefactorPrompt, refactorLabel } from '@codexr/core/agent-prompts/handsRefactor';
import { t } from '../shared/i18n/i18n.ts';

/**
 * Refactor with your hands in the Code-XR IDE (epic #1015, HR6 #1021). The
 * person picked up a function floor in the scene, dropped it on another
 * building, saw the impact and pressed "Send to agent". The main process
 * checked the proposal (core handsRefactor.ts) and hands it in here; it goes
 * to the active chat as the person's next message, with the same prompt the
 * VS Code extension copies. The agent then asks permission for every edit
 * (diff and metric impact, #948), and the turn's checkpoint restores the
 * files if the person wants it undone. With no chat open the prompt waits,
 * unsent, in a new chat's composer.
 */
export interface SceneRefactorDeps {
    readonly api: Pick<CodeXRApi, 'analysis'>;
    sendInChat(text: string): Promise<'sent' | 'queued' | 'drafted' | false>;
    onStatus(message: string): void;
}

export function createSceneRefactorDelivery(deps: SceneRefactorDeps): () => void {
    return deps.api.analysis.onDidProposeRefactor((event: SceneRefactorEvent) => {
        if ('refused' in event) {
            deps.onStatus(t('chat.sceneRefactor.refused', { label: event.label, reason: event.refused }));
            return;
        }
        const text = handsRefactorPrompt({ ...event.proposal, preview: event.preview });
        const label = refactorLabel(event.proposal);
        deps.sendInChat(text).then((outcome) => {
            deps.onStatus(outcome === false ? t('chat.sceneRefactor.noChat', { label }) : t(`chat.sceneRefactor.${outcome}`, { label }));
        }, () => deps.onStatus(t('chat.sceneRefactor.noChat', { label })));
    });
}
