import { answerSourceLine, askBuilding, type AskBuildingOptions, type BuildingTalkResult } from '@codexr/core/agent-context/building-talk/buildingTalk';
import type { AskFileRequest, AskFileResult } from '../../shared/askFile.ts';

/**
 * #1005: "Code-XR: Ask This File..." in the Code-XR IDE. The answer is the
 * shared core's (the XR scene's speech bubble and VS Code's command ask the
 * same `askBuilding`): the file's numbered facts from the window's analysis
 * and its Git log, a local answer, and only with the tab's "Use my AI" on,
 * the IDE's AI (Claude Code) checked against the facts it cites. This module
 * only turns the result into the plain data the renderer shows.
 */

export interface AskFileLocation {
    readonly analysisDir: string;
    /** The analysed folder (Git runs there). */
    readonly folder: string;
    /** The file, relative to `folder`, forward slashes. */
    readonly relativePath: string;
}

/** The core's result as the "Ask" tab shows it: cited facts first, then the rest. */
export function toAskFileResult(result: BuildingTalkResult): AskFileResult {
    if (!result.ok) {
        return { ok: false, reason: result.reason, detail: result.detail };
    }
    const cited = new Set(result.answer.cites);
    return {
        ok: true,
        path: result.path,
        name: result.name,
        answer: result.answer.text,
        source: result.answer.source,
        sourceLine: answerSourceLine(result.answer),
        cited: result.facts.filter((fact) => cited.has(fact.id)),
        otherFacts: result.facts.filter((fact) => !cited.has(fact.id)),
        missing: [...result.missing],
        suggestions: [...result.answer.suggestions],
    };
}

/** Asks one file of the window's analysis; never throws. */
export async function askFile(
    location: AskFileLocation | null,
    request: AskFileRequest,
    interpretWithAi?: AskBuildingOptions['interpretWithAi'],
    /** The file's functions (the window's metrics, else one backend run), so answers can name them. */
    functions?: AskBuildingOptions['functions'],
): Promise<AskFileResult> {
    if (!location) {
        return {
            ok: false,
            reason: 'no-analysis',
            detail: request.lang === 'es'
                ? 'Ningún análisis de esta ventana contiene este archivo: analiza la carpeta en una escena XR y mantenla abierta.'
                : 'No analysis of this window holds this file: analyse the folder in an XR scene and keep it open.',
        };
    }
    return toAskFileResult(await askBuilding({
        analysisRoot: location.analysisDir,
        folder: location.folder,
        request: { path: location.relativePath, question: request.question, lang: request.lang, ai: request.ai, turns: request.turns },
        ...(request.ai && interpretWithAi ? { interpretWithAi } : {}),
        ...(functions ? { functions } : {}),
    }));
}
