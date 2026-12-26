/**
 * #682: the VS Code adapter of `CodeXRHost.interpretWithAi`. The request and
 * the check of the answer are the shared core's (core/voice); this only picks
 * the AI and returns its text.
 *
 * Order: the person's own Claude Code (`claude` on PATH, the same path the
 * Code-XR IDE uses), else VS Code's language model API (`vscode.lm`, for
 * example GitHub Copilot), which asks the person itself the first time an
 * extension uses a model. With neither, the scene says no AI is available.
 */
import * as vscode from 'vscode';
import type { HostAiAnswer, HostAiRequest } from '../../core/host/codeXRHost';
import { claudeOnPath, type ClaudeCodeLaunch } from '../../core/agent-cli/claudeCli';
import { interpretWithClaudeCode } from '../../core/voice/claudeCodeInterpreter';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('VOICE_AI');

const NO_AI = 'install Claude Code (the claude command) or a VS Code chat model such as GitHub Copilot';

/** The part of `vscode.lm` this adapter uses, so a test can pass a fake. */
export interface LanguageModelApi {
    selectChatModels(selector?: vscode.LanguageModelChatSelector): Thenable<readonly vscode.LanguageModelChat[]>;
}

async function interpretWithLanguageModel(lm: LanguageModelApi | undefined, request: HostAiRequest): Promise<HostAiAnswer> {
    if (!lm || typeof lm.selectChatModels !== 'function' || typeof vscode.LanguageModelChatMessage?.User !== 'function') {
        return { ok: false, reason: 'unavailable', detail: NO_AI };
    }
    const models = await lm.selectChatModels();
    const model = models[0];
    if (!model) {
        return { ok: false, reason: 'unavailable', detail: NO_AI };
    }
    const cancellation = new vscode.CancellationTokenSource();
    const timer = setTimeout(() => cancellation.cancel(), request.timeoutMs);
    try {
        const response = await model.sendRequest(
            [vscode.LanguageModelChatMessage.User(`${request.system}\n\n${request.prompt}`)],
            { justification: 'Code-XR asks the AI to word an answer about your code (building talk, the newcomer tour, alternative futures), only after you allowed it.' },
            cancellation.token,
        );
        let text = '';
        for await (const fragment of response.text) {
            text += fragment;
        }
        if (cancellation.token.isCancellationRequested) {
            return { ok: false, reason: 'timeout', detail: `${model.name} did not answer in time` };
        }
        return { ok: true, text, provider: `vscode-lm:${model.vendor}/${model.family}` };
    } catch (error) {
        if (cancellation.token.isCancellationRequested) {
            return { ok: false, reason: 'timeout', detail: `${model.name} did not answer in time` };
        }
        const detail = error instanceof Error ? error.message : String(error);
        return { ok: false, reason: 'failed', detail: detail.slice(0, 200) };
    } finally {
        clearTimeout(timer);
        cancellation.dispose();
    }
}

export interface VSCodeAiOptions {
    readonly findClaude?: () => ClaudeCodeLaunch | null;
    readonly runClaude?: typeof interpretWithClaudeCode;
    readonly lm?: LanguageModelApi | undefined;
}

/** Claude Code first; on any failure but a timeout, the editor's language model. */
export async function interpretInVSCode(request: HostAiRequest, options: VSCodeAiOptions = {}): Promise<HostAiAnswer> {
    const launch = (options.findClaude ?? claudeOnPath)();
    const started = Date.now();
    let claudeFailure: HostAiAnswer | null = null;
    if (launch) {
        const answer = await (options.runClaude ?? interpretWithClaudeCode)(launch, request);
        if (answer.ok || answer.reason === 'timeout') {
            return answer;
        }
        logger.info(`Claude Code could not interpret the command (${answer.detail}); trying the editor's language model.`);
        claudeFailure = answer;
    }
    const left = Math.max(1_000, request.timeoutMs - (Date.now() - started));
    const lm = 'lm' in options ? options.lm : (vscode as { lm?: LanguageModelApi }).lm;
    const fallback = await interpretWithLanguageModel(lm, { ...request, timeoutMs: left });
    // No language model either: the Claude Code error says more than "none available".
    return !fallback.ok && fallback.reason === 'unavailable' && claudeFailure ? claudeFailure : fallback;
}
