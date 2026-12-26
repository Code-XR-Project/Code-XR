import {
    DEFAULT_HOTSPOT_INTENT, functionAtLine, functionForProblem, HOTSPOT_INTENTS, hotspotPrompt, hotspotTarget, topHotspot,
    type HotspotIntent, type HotspotTarget,
} from '@codexr/core/agent-prompts/hotspotPrompt';
import type { FunctionMetric, FunctionMetricsSnapshot, MetricThresholds, Problem } from '../../shared/problems.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { CommandDefinition } from '../commands/commandRegistry.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #514 (O12): "Ask the agent about a hotspot", from the live analysis. The
 * metric CodeLens, the metric rows of the Problems panel, the editor's
 * context menu and the palette's "top hotspot" command all end here: the
 * function is looked up in the window's measured functions, a prompt is
 * drafted from the core's template (core/agent-prompts, shared with the VS
 * Code extension) and put in the active chat's composer, or a new chat's.
 * It is never sent: the person reads it, edits it and presses Send.
 *
 * No DOM here: the chat is reached through `draft` (agentWorkbench), so the
 * module is unit-tested in Node.
 */

export interface AskAgentDeps {
    /** The window's measured functions (null before any analysis). */
    snapshot(): FunctionMetricsSnapshot | null;
    /** The Problems limits, quoted beside the measurements (null when unknown). */
    thresholds(): MetricThresholds | null;
    /** Inserts the text in the active (or a new) chat without sending it; false when no chat opened. */
    draft(text: string): Promise<boolean>;
    onStatus(message: string): void;
}

export interface AskAgent {
    /** The measured function a line of `path` belongs to (the innermost), or null. */
    functionAt(path: string, line: number): FunctionMetric | null;
    aboutFunction(path: string, fn: FunctionMetric, intent?: HotspotIntent): Promise<boolean>;
    /** The function at a line (the editor's cursor). */
    aboutLine(path: string, line: number, intent?: HotspotIntent): Promise<boolean>;
    /** A metric problem's function. */
    aboutProblem(problem: Problem, intent?: HotspotIntent): Promise<boolean>;
    /** The project's most complex measured function. */
    aboutTopHotspot(intent?: HotspotIntent): Promise<boolean>;
}

export { DEFAULT_HOTSPOT_INTENT, HOTSPOT_INTENTS, type HotspotIntent };

const INTENT_LABELS: Readonly<Record<HotspotIntent, MessageKey>> = {
    explain: 'askAgent.intent.explain',
    refactor: 'askAgent.intent.refactor',
    tests: 'askAgent.intent.tests',
};

/** A sub-action's label: "Refactor to Reduce Complexity", "Explain", "Add Tests". */
export function intentLabel(intent: HotspotIntent): string {
    return t(INTENT_LABELS[intent]);
}

/** Whether a Problems row is one of the metric checks the agent can be asked about. */
export function canAskAbout(problem: Problem): boolean {
    return problem.origin === 'metrics';
}

export function createAskAgent(deps: AskAgentDeps): AskAgent {
    const files = (): FunctionMetricsSnapshot['files'] => deps.snapshot()?.files ?? [];

    async function send(target: HotspotTarget, intent: HotspotIntent): Promise<boolean> {
        let drafted = false;
        try {
            drafted = await deps.draft(hotspotPrompt(target, intent, deps.thresholds() ?? undefined));
        } catch (error) {
            deps.onStatus(errorText(error));
        }
        if (drafted) {
            deps.onStatus(t('askAgent.drafted', { name: target.name }));
        }
        return drafted;
    }

    function functionAt(path: string, line: number): FunctionMetric | null {
        const file = files().find((candidate) => candidate.path === path);
        return file ? functionAtLine(file.functions, line) : null;
    }

    return {
        functionAt,
        aboutFunction: (path, fn, intent = DEFAULT_HOTSPOT_INTENT) => send(hotspotTarget(path, fn), intent),
        async aboutLine(path, line, intent = DEFAULT_HOTSPOT_INTENT) {
            const fn = functionAt(path, line);
            if (!fn) {
                deps.onStatus(t('askAgent.noFunction'));
                return false;
            }
            return send(hotspotTarget(path, fn), intent);
        },
        async aboutProblem(problem, intent = DEFAULT_HOTSPOT_INTENT) {
            const target = canAskAbout(problem) ? functionForProblem(files(), problem.path, problem.startLine) : null;
            if (!target) {
                deps.onStatus(t('askAgent.noFunction'));
                return false;
            }
            return send(target, intent);
        },
        async aboutTopHotspot(intent = DEFAULT_HOTSPOT_INTENT) {
            const target = topHotspot(files());
            if (!target) {
                deps.onStatus(t('askAgent.noHotspot'));
                return false;
            }
            return send(target, intent);
        },
    };
}

/** The palette's commands: `chat.askAboutHotspot` (refactor), and one per other intent. */
export function askAgentCommands(ask: AskAgent): CommandDefinition[] {
    return HOTSPOT_INTENTS.map((intent): CommandDefinition => ({
        id: intent === DEFAULT_HOTSPOT_INTENT ? 'chat.askAboutHotspot' : `chat.askAboutHotspot.${intent}`,
        category: t('category.chat'),
        title: t('askAgent.command', { action: intentLabel(intent) }),
        run: () => void ask.aboutTopHotspot(intent),
    }));
}
