import * as childProcess from 'child_process';
import * as vscode from 'vscode';
import { AutomationEngine, type EngineClock, type RunRequest, type RunResult } from '../../core/automations/automationEngine';
import { describeTrigger, readStoredAutomation, type Automation } from '../../core/automations/automations';
import { commitLabel } from '../../core/automations/commitTrigger';
import { changedFiles, dependencyCycles, measureCommit, type GitRun } from '../../core/automations/commitMeasure';
import { DEFAULT_PROMPTS } from '../../core/automations/promptTemplate';
import { ExecutePython } from '../../core/analysis/python/executePython';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('AUTOMATIONS');

/**
 * #950 (M10): metric-threshold automations in VS Code. The extension has no
 * agent chat of its own yet (#216), so a fired automation does what the
 * Code-XR IDE does up to the send: the shared core's engine
 * (core/automations) decides on the same commits, measures them the same way
 * (core/automations/commitMeasure, the backend's functions and dependencies
 * modes) and fills the same prompt template; then a notification offers
 * "Copy prompt" and, when the Claude Code extension is installed, "Open in
 * Claude Code chat" (the prompt is copied first, to paste there). Nothing is
 * sent anywhere on its own.
 *
 * Automations come from the `codeXR.automations.metricThresholds` setting; HEAD
 * comes from VS Code's built-in Git extension. Only in a trusted workspace,
 * and only while VS Code is open.
 */

export const SETTING = 'codeXR.automations.metricThresholds';
/** Claude Code's commands that open its chat, newest first (the extension renamed them over time). */
export const CLAUDE_CODE_COMMANDS = ['claude-vscode.editor.open', 'claude-vscode.sidebar.open', 'claude-vscode.focus', 'claude-code.runClaude'] as const;

interface GitRepository {
    readonly rootUri: vscode.Uri;
    readonly state: { readonly HEAD?: { readonly commit?: string } | undefined; onDidChange: vscode.Event<void> };
}
interface GitApi {
    readonly repositories: readonly GitRepository[];
    onDidOpenRepository: vscode.Event<GitRepository>;
}
interface GitExtensionExports { getAPI(version: 1): GitApi }

const gitRun: GitRun = (cwd, args) => new Promise((resolve, reject) => {
    childProcess.execFile('git', ['-c', 'core.quotepath=false', '--no-pager', ...args], { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 30_000, windowsHide: true, encoding: 'utf8' },
        (error, stdout) => (error ? reject(error) : resolve({ stdout })));
});

/** The automations a setting value describes; entries that do not check out are dropped (and logged). */
export function automationsFromSetting(value: unknown): Automation[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.flatMap((entry, index) => {
        const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const name = typeof record.name === 'string' && record.name.trim() ? record.name : `Automation ${index + 1}`;
        const automation = readStoredAutomation({
            id: `setting-${index}`,
            createdAt: new Date(0).toISOString(),
            name,
            trigger: { kind: 'metric', metric: record.metric, threshold: record.threshold },
            agentRef: 'claude-code',
            target: { kind: 'new-chat' },
            prompt: typeof record.prompt === 'string' && record.prompt.trim() ? record.prompt : DEFAULT_PROMPTS.metric,
        });
        if (!automation) {
            logger.warn(`${SETTING}[${index}] is not a valid automation (metric: complexity, file-lines or dependency-cycle; threshold: a whole number).`);
        }
        return automation ? [automation] : [];
    });
}

/** Which of Claude Code's chat commands this VS Code has, or null. */
export function claudeChatCommand(available: readonly string[]): string | null {
    return CLAUDE_CODE_COMMANDS.find((id) => available.includes(id)) ?? null;
}

const clock: EngineClock = {
    now: () => Date.now(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

class RepositoryAutomations implements vscode.Disposable {
    private readonly engine: AutomationEngine;
    private head: string | undefined;
    private cycles: string[][] | null;
    private readonly subscription: vscode.Disposable;
    private readonly root: string;

    constructor(private readonly repository: GitRepository, private readonly context: vscode.ExtensionContext, private readonly python: ExecutePython) {
        this.root = repository.rootUri.fsPath;
        this.head = repository.state.HEAD?.commit;
        this.cycles = context.workspaceState.get<string[][]>(this.cyclesKey()) ?? null;
        this.engine = new AutomationEngine({
            blocked: () => (vscode.workspace.isTrusted ? null : 'The workspace is not trusted.'),
            run: (request) => this.notify(request),
            measure: async (commit, triggers) => {
                const metrics = await measureCommit({
                    git: gitRun,
                    functionMetrics: (target, kind, root) => this.python.executeFunctionMetrics(target, kind, root),
                    dependencyGraph: (root) => this.python.executeDependencyAnalysis(root, 'directory', true),
                }, { root: this.root, from: commit.base, to: commit.sha, files: commit.files, triggers, cyclesBefore: this.cycles });
                if (metrics.cyclesAfter) {
                    this.cycles = metrics.cyclesAfter.map((cycle) => [...cycle]);
                    void this.context.workspaceState.update(this.cyclesKey(), this.cycles);
                }
                return metrics;
            },
            changed: () => undefined,
            newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        }, clock);
        this.load();
        this.subscription = repository.state.onDidChange(() => void this.headChanged());
    }

    load(): void {
        const wanted = automationsFromSetting(vscode.workspace.getConfiguration().get(SETTING));
        for (const old of this.engine.state.automations) {
            this.engine.remove(old.id);
        }
        for (const automation of wanted) {
            this.engine.save(automation);
        }
        if (!this.cycles && wanted.some((automation) => automation.trigger.kind === 'metric' && automation.trigger.metric === 'dependency-cycle') && vscode.workspace.isTrusted) {
            dependencyCycles({ dependencyGraph: (root) => this.python.executeDependencyAnalysis(root, 'directory', true) }, this.root)
                .then((cycles) => {
                    this.cycles ??= cycles;
                    void this.context.workspaceState.update(this.cyclesKey(), this.cycles);
                })
                .catch((error: unknown) => logger.info(`No dependency baseline yet: ${String(error)}`));
        }
    }

    private cyclesKey(): string {
        return `codeXR.automations.cycles:${this.root}`;
    }

    private async headChanged(): Promise<void> {
        const current = this.repository.state.HEAD?.commit;
        const previous = this.head;
        if (!current || current === previous) {
            return;
        }
        this.head = current;
        if (!previous || this.engine.state.automations.length === 0) {
            return;
        }
        try {
            const parents = async (sha: string): Promise<string[]> => (await gitRun(this.root, ['rev-list', '--parents', '-n', '1', sha])).stdout.trim().split(/\s+/).slice(1);
            const [currentParents, previousParents, subject, files] = await Promise.all([
                parents(current),
                parents(previous).catch(() => []),
                gitRun(this.root, ['log', '-1', '--format=%s', current]).then((result) => result.stdout.trim(), () => ''),
                changedFiles(gitRun, this.root, previous, current).catch(() => []),
            ]);
            await this.engine.headMoved({ previous, current, currentParents, previousParents }, { sha: current, base: previous, label: commitLabel(current, subject), files });
        } catch (error) {
            logger.warn(`Automations: could not read commit ${current}: ${String(error)}`);
        }
    }

    private async notify(request: RunRequest): Promise<RunResult> {
        const command = claudeChatCommand(await vscode.commands.getCommands(true));
        const copy = 'Copy prompt';
        const open = 'Open in Claude Code chat';
        const actions = command ? [copy, open] : [copy];
        const choice = await vscode.window.showWarningMessage(`Code-XR automation "${request.automation.name}": ${request.reason.replace(/^Commit /, 'commit ')}.`, ...actions);
        if (choice === copy || choice === open) {
            await vscode.env.clipboard.writeText(request.prompt);
        }
        if (choice === open && command) {
            await vscode.commands.executeCommand(command);
            void vscode.window.showInformationMessage('The prompt is on the clipboard: paste it in the Claude Code chat.');
        }
        return { outcome: choice ? 'done' : 'cancelled' };
    }

    dispose(): void {
        this.subscription.dispose();
        this.engine.dispose();
    }
}

async function gitApi(): Promise<GitApi | null> {
    const extension = vscode.extensions.getExtension<GitExtensionExports>('vscode.git');
    if (!extension) {
        return null;
    }
    try {
        const exports = extension.isActive ? extension.exports : await extension.activate();
        return exports?.getAPI(1) ?? null;
    } catch {
        return null;
    }
}

/** Watches every repository of the workspace once the setting has an automation. */
export function registerCommitAutomations(context: vscode.ExtensionContext): void {
    const python = new ExecutePython(context);
    const repositories = new Map<string, RepositoryAutomations>();
    let api: GitApi | null = null;
    let listening = false;
    const watch = (repository: GitRepository): void => {
        const key = repository.rootUri.fsPath;
        if (!repositories.has(key)) {
            repositories.set(key, new RepositoryAutomations(repository, context, python));
        }
    };
    const start = async (): Promise<void> => {
        if (automationsFromSetting(vscode.workspace.getConfiguration().get(SETTING)).length === 0) {
            return;
        }
        api ??= await gitApi();
        if (!api) {
            logger.info('Automations need VS Code\'s built-in Git extension.');
            return;
        }
        api.repositories.forEach(watch);
        if (!listening) {
            listening = true;
            context.subscriptions.push(api.onDidOpenRepository(watch));
        }
        logger.info(`Automations: ${automationsFromSetting(vscode.workspace.getConfiguration().get(SETTING)).map((automation) => `${automation.name} (${describeTrigger(automation.trigger)})`).join(', ')}`);
    };
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration(SETTING)) {
                repositories.forEach((entry) => entry.load());
                void start();
            }
        }),
        { dispose: () => repositories.forEach((entry) => entry.dispose()) },
    );
    void start();
}
