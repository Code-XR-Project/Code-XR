import { getHost } from '../../host/hostRegistry';
import type { CodeXRHost } from '../../host/codeXRHost';
import type { CoreContext } from '../../host/hostPaths';
import { ExecutePython } from '../../analysis/python/executePython';
import { getLogger } from '../../../platform/logging/sink';
import { isFeaturePaused, pausedFeatureMessage } from '../../analysis/launch/pausedFeatures';
import { BUILDING_ANSWER_MESSAGE, askBuilding, parseBuildingAskRequest, type BuildingAskRequest, type BuildingTalkResult } from '../../agent-context/building-talk/buildingTalk';

/** The room message this bridge answers (re-exported for the server's dispatch). */
export { BUILDING_ASK_MESSAGE } from '../../agent-context/building-talk/buildingTalk';

const logger = getLogger('BUILDING_TALK');

/**
 * Talk to the buildings (#1000, epic #994): a scene asks one building a
 * question over the collaboration room (`building-ask` { requestId, path,
 * question, lang, ai, turns }) and the server answers that peer only with
 * `building-answer` { requestId, ok, stage, answer, facts, ... }: first the
 * local answer (stage 'local', when the AI will follow), then the final one.
 * Shared by every host, like agent-voice (agentVoiceBridge.ts); the
 * host's part is `CodeXRHost.interpretWithAi`.
 *
 * Only a peer on this machine may ask: the answer carries author names and
 * commit subjects, and the AI runs on the host's account. One question at a
 * time per peer.
 */

export interface BuildingTalkSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
}

export interface BuildingTalkRoots {
    /** The analysis folder (data.json, forecast/, dependency-graph.json). */
    readonly analysisRoot: string | null;
    /** The analysed folder (Git runs there). */
    readonly folder: string | null;
    /** Measures one file's functions (the backend's functions mode), so answers name them; optional. */
    readonly measureFunctions?: (absolutePath: string, folder: string) => Promise<unknown>;
}

const inFlight = new Set<string>();

/** The backend's functions mode on one file, for the host whose server this is (undefined without a context). */
export function pythonFunctionsMeasure(context: CoreContext | undefined): BuildingTalkRoots['measureFunctions'] {
    return context ? (absolutePath, folder) => new ExecutePython(context).executeFunctionMetrics(absolutePath, 'file', folder) : undefined;
}

function reply(sender: BuildingTalkSender, requestId: string, payload: Record<string, unknown>): void {
    sender.send({ type: BUILDING_ANSWER_MESSAGE, payload: { requestId, ...payload } });
}

function payloadOf(result: BuildingTalkResult): Record<string, unknown> {
    return { ...result };
}

/** Why a request cannot be answered now (and the id to answer it under), or null when it can. */
function refusalOf(sender: BuildingTalkSender, payload: unknown, roots: BuildingTalkRoots): { readonly id: string; readonly reply: Record<string, unknown> } | { readonly request: BuildingAskRequest } {
    const rawId = payload && typeof payload === 'object' ? (payload as Record<string, unknown>)['requestId'] : undefined;
    const echoId = typeof rawId === 'string' ? rawId.slice(0, 64) : '';
    if (!sender.local) {
        logger.warn('building-ask refused: the sender is not on this machine');
        return { id: echoId, reply: { ok: false, reason: 'refused', detail: 'Only a scene on this computer can talk to the buildings.' } };
    }
    if (isFeaturePaused('buildingTalk')) {
        return { id: echoId, reply: { ok: false, reason: 'paused', detail: pausedFeatureMessage('buildingTalk') } };
    }
    const request = parseBuildingAskRequest(payload);
    if (!request) {
        return { id: echoId, reply: { ok: false, reason: 'failed', detail: 'malformed request' } };
    }
    if (!roots.analysisRoot) {
        return { id: request.requestId, reply: { ok: false, reason: 'no-analysis', detail: 'This scene has no analysis on disk to answer from.' } };
    }
    if (inFlight.has(sender.peerId)) {
        return { id: request.requestId, reply: { ok: false, reason: 'busy', detail: 'Still answering the previous question.' } };
    }
    return { request };
}

/** Answers one `building-ask` room message. Always returns true: the message is ours. */
export async function handleBuildingAskMessage(sender: BuildingTalkSender, payload: unknown, roots: BuildingTalkRoots, givenHost?: CodeXRHost): Promise<boolean> {
    const checked = refusalOf(sender, payload, roots);
    if (!('request' in checked)) {
        reply(sender, checked.id, checked.reply);
        return true;
    }
    const { request } = checked;
    inFlight.add(sender.peerId);
    try {
        const host = givenHost ?? getHost();
        const result = await askBuilding({
            analysisRoot: roots.analysisRoot as string,
            folder: roots.folder,
            request,
            measureFunctions: roots.measureFunctions,
            interpretWithAi: host.interpretWithAi?.bind(host),
            onLocal: (local) => reply(sender, request.requestId, payloadOf(local)),
        });
        reply(sender, request.requestId, payloadOf(result));
    } catch (error) {
        logger.warn('building-ask failed:', error);
        reply(sender, request.requestId, { ok: false, reason: 'failed', detail: 'The building could not answer.' });
    } finally {
        inFlight.delete(sender.peerId);
    }
    return true;
}
