/**
 * #950 (M10): the trigger engine. One engine per open project: it keeps the
 * project's automations and their run logs, fires the scheduled ones on a
 * timer of the injected clock (tests drive a fake one), and fires the commit
 * and metric ones when the host reports that HEAD moved. The host does the
 * rest: it says whether runs may happen at all (a trusted folder), measures
 * a commit, sends the prompt to the agent and stores the state.
 *
 * Rules kept here, so every host follows them:
 * - at most one run per automation at a time: a trigger that fires while the
 *   previous run still goes is logged as skipped, not queued;
 * - a host that is blocked (the folder is not trusted) gets no run at all,
 *   only a skipped entry saying why;
 * - a paused automation never fires on its own ("Run now" still works);
 * - schedules count from when the automation was made, resumed or last
 *   fired, and runs missed while the app was closed are not made up.
 *
 * Pure: no Node, no `vscode`; times are epoch milliseconds.
 */

import { appendRun, describeTrigger, updateRun, type Automation, type AutomationRun, type AutomationTrigger, type RunOutcome } from './automations';
import { isCommitTriggered, isScheduled, nextScheduledRun } from './automationSchedule';
import { classifyHeadChange, firesCommitTriggers, type HeadMove } from './commitTrigger';
import { evaluateMetricTrigger, type CommitMetrics, type MetricFinding } from './metricTrigger';
import { fillPromptTemplate, promptValues } from './promptTemplate';

export interface EngineClock {
    now(): number;
    setTimer(callback: () => void, ms: number): unknown;
    clearTimer(handle: unknown): void;
}

/** A commit the host saw, after `classifyHeadChange` said it counts. */
export interface CommitInfo {
    readonly sha: string;
    /** The commit it is measured against: the previous HEAD. */
    readonly base: string;
    /** `commitLabel(sha, subject)`. */
    readonly label: string;
    /** Files it changed, relative to the project folder. */
    readonly files: readonly string[];
}

export interface RunRequest {
    readonly runId: string;
    readonly automation: Automation;
    /** The template with its placeholders filled. */
    readonly prompt: string;
    readonly reason: string;
}

export interface RunResult {
    readonly outcome: Exclude<RunOutcome, 'running' | 'skipped'>;
    readonly chatId?: string;
    readonly detail?: string;
}

export interface EngineHost {
    /** Why no automation may run now (e.g. the folder is not trusted), or null. */
    blocked(): string | null;
    /** Sends the prompt; `onChat` names the chat as soon as it is known (the log links it while the run goes). */
    run(request: RunRequest, onChat: (chatId: string) => void): Promise<RunResult>;
    /** Measures a commit for the metric triggers; absent, metric automations never fire. */
    measure?(commit: CommitInfo, triggers: readonly AutomationTrigger[]): Promise<CommitMetrics>;
    /** The state changed: store it and redraw. */
    changed(state: EngineState): void;
    newId(): string;
}

export interface EngineState {
    readonly automations: readonly Automation[];
    /** Per automation id, newest first. */
    readonly runs: Readonly<Record<string, readonly AutomationRun[]>>;
    /** Per automation id: when its schedule last fired or was (re)started, epoch ms. */
    readonly anchors: Readonly<Record<string, number>>;
}

export interface AutomationView {
    readonly automation: Automation;
    /** Epoch ms of the next scheduled run; null for commit triggers and paused automations. */
    readonly nextRunAt: number | null;
    readonly lastRun: AutomationRun | null;
    readonly running: boolean;
    readonly runs: readonly AutomationRun[];
}

/** The engine re-checks its schedule at least this often, so a computer waking from sleep catches up. */
const MAX_TIMER_MS = 5 * 60_000;
export const BUSY_DETAIL = 'The previous run of this automation is still going.';

export class AutomationEngine {
    private automations: Automation[];
    private runs: Record<string, AutomationRun[]>;
    private anchors: Record<string, number>;
    private readonly running = new Set<string>();
    private readonly pending = new Set<Promise<void>>();
    private timer: unknown = null;
    /** When a tick last looked: the next one fires what fell due since then, even when its timer ran late. */
    private checkedAt: number;
    private disposed = false;
    private readonly host: EngineHost;
    private readonly clock: EngineClock;

    constructor(host: EngineHost, clock: EngineClock, state?: Partial<EngineState>) {
        this.host = host;
        this.clock = clock;
        this.checkedAt = clock.now();
        this.automations = [...(state?.automations ?? [])];
        this.runs = Object.fromEntries(Object.entries(state?.runs ?? {}).map(([id, log]) => [id, [...log]]));
        this.anchors = { ...(state?.anchors ?? {}) };
        this.schedule();
    }

    get state(): EngineState {
        return { automations: this.automations, runs: this.runs, anchors: this.anchors };
    }

    list(): AutomationView[] {
        const now = this.clock.now();
        return this.automations.map((automation) => {
            const runs = this.runs[automation.id] ?? [];
            return {
                automation,
                nextRunAt: automation.paused ? null : nextScheduledRun(automation.trigger, this.anchorOf(automation), now),
                lastRun: runs[0] ?? null,
                running: this.running.has(automation.id),
                runs,
            };
        });
    }

    isRunning(id: string): boolean {
        return this.running.has(id);
    }

    /** Adds an automation or replaces the one with its id. A new or changed schedule counts from now. */
    save(automation: Automation): void {
        const index = this.automations.findIndex((entry) => entry.id === automation.id);
        const old = index >= 0 ? this.automations[index] : undefined;
        if (!old || JSON.stringify(old.trigger) !== JSON.stringify(automation.trigger) || (old.paused && !automation.paused)) {
            this.anchors[automation.id] = this.clock.now();
        }
        this.automations = index >= 0 ? this.automations.map((entry, at) => (at === index ? automation : entry)) : [...this.automations, automation];
        this.commit();
    }

    remove(id: string): void {
        this.automations = this.automations.filter((entry) => entry.id !== id);
        delete this.runs[id];
        delete this.anchors[id];
        this.commit();
    }

    setPaused(id: string, paused: boolean): void {
        const automation = this.automations.find((entry) => entry.id === id);
        if (automation && automation.paused !== paused) {
            this.save({ ...automation, paused });
        }
    }

    /** "Run now": fires once whatever the trigger, even when paused. */
    runNow(id: string): void {
        const automation = this.automations.find((entry) => entry.id === id);
        if (automation) {
            this.fire(automation, 'Run now', {});
        }
    }

    /**
     * HEAD moved. Fires the commit automations and, after measuring the
     * commit once for all of them, the metric automations whose threshold it
     * crossed. Resolves once every run it fired has started.
     */
    async headMoved(move: HeadMove, commit: CommitInfo): Promise<void> {
        if (this.disposed || !firesCommitTriggers(classifyHeadChange(move))) {
            return;
        }
        const active = this.automations.filter((automation) => !automation.paused && isCommitTriggered(automation.trigger));
        if (active.length === 0) {
            return;
        }
        const reason = `Commit ${commit.label}`;
        for (const automation of active.filter((entry) => entry.trigger.kind === 'commit')) {
            this.fire(automation, reason, { commit: commit.label, files: commit.files });
        }
        const metric = active.filter((entry) => entry.trigger.kind === 'metric');
        if (metric.length > 0) {
            await this.fireMetric(metric, commit, reason);
        }
    }

    /** Measures the commit once for every metric automation, then fires those whose threshold it crossed. */
    private async fireMetric(metric: readonly Automation[], commit: CommitInfo, reason: string): Promise<void> {
        if (this.host.blocked()) {
            for (const automation of metric) {
                this.fire(automation, reason, {});
            }
            return;
        }
        const metrics = await this.measureOrSkip(metric, commit, reason);
        if (!metrics || this.disposed) {
            return;
        }
        for (const automation of metric) {
            // Re-read: it may have been paused or deleted while the commit was measured.
            const current = this.automations.find((entry) => entry.id === automation.id);
            const finding = current && !current.paused ? evaluateMetricTrigger(current.trigger, metrics) : null;
            if (current && finding) {
                this.fire(current, `${reason}: ${finding.description}`, { commit: commit.label, finding });
            }
        }
    }

    /** Measures the commit; on failure logs a skip for each automation and returns null. */
    private async measureOrSkip(metric: readonly Automation[], commit: CommitInfo, reason: string): Promise<CommitMetrics | null> {
        try {
            if (!this.host.measure) {
                throw new Error('This host cannot measure commits.');
            }
            return await this.host.measure(commit, metric.map((entry) => entry.trigger));
        } catch (error) {
            const detail = `Could not measure the commit: ${error instanceof Error ? error.message : String(error)}`;
            for (const automation of metric) {
                this.log(automation.id, { id: this.host.newId(), automationId: automation.id, startedAt: this.iso(), reason, outcome: 'skipped', detail });
            }
            this.commit();
            return null;
        }
    }

    /** Resolves once every run started so far has ended (tests, and a host that stops). */
    async settled(): Promise<void> {
        while (this.pending.size > 0) {
            await Promise.all([...this.pending]);
        }
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer !== null) {
            this.clock.clearTimer(this.timer);
            this.timer = null;
        }
    }

    // ---- internals -----------------------------------------------------------

    private anchorOf(automation: Automation): number {
        return this.anchors[automation.id] ?? (Date.parse(automation.createdAt) || this.clock.now());
    }

    private iso(): string {
        return new Date(this.clock.now()).toISOString();
    }

    private log(id: string, run: AutomationRun): void {
        this.runs[id] = appendRun(this.runs[id] ?? [], run);
    }

    private replace(id: string, run: AutomationRun): void {
        this.runs[id] = updateRun(this.runs[id] ?? [], run);
    }

    private commit(): void {
        this.schedule();
        this.host.changed(this.state);
    }

    private fire(automation: Automation, reason: string, context: { readonly commit?: string; readonly files?: readonly string[]; readonly finding?: MetricFinding }): void {
        if (this.disposed) {
            return;
        }
        const startedAt = this.iso();
        const blocked = this.host.blocked();
        if (blocked || this.running.has(automation.id)) {
            this.log(automation.id, { id: this.host.newId(), automationId: automation.id, startedAt, reason, outcome: 'skipped', detail: blocked ?? BUSY_DETAIL });
            this.commit();
            return;
        }
        let run: AutomationRun = { id: this.host.newId(), automationId: automation.id, startedAt, reason, outcome: 'running' };
        this.running.add(automation.id);
        this.log(automation.id, run);
        this.commit();
        const prompt = fillPromptTemplate(automation.prompt, promptValues(context));
        const task = (async () => {
            let result: RunResult;
            try {
                result = await this.host.run({ runId: run.id, automation, prompt, reason }, (chatId) => {
                    run = { ...run, chatId };
                    this.replace(automation.id, run);
                    this.commit();
                });
            } catch (error) {
                result = { outcome: 'failed', detail: error instanceof Error ? error.message : String(error) };
            }
            const chatId = result.chatId ?? run.chatId;
            run = { ...run, outcome: result.outcome, endedAt: this.iso(), ...(chatId ? { chatId } : {}), ...(result.detail ? { detail: result.detail.slice(0, 500) } : {}) };
            this.running.delete(automation.id);
            this.replace(automation.id, run);
            if (!this.disposed) {
                this.commit();
            }
        })();
        this.pending.add(task);
        void task.finally(() => this.pending.delete(task));
    }

    private schedule(): void {
        if (this.timer !== null) {
            this.clock.clearTimer(this.timer);
            this.timer = null;
        }
        if (this.disposed) {
            return;
        }
        const now = this.clock.now();
        let soonest = Number.POSITIVE_INFINITY;
        for (const automation of this.automations) {
            if (!automation.paused && isScheduled(automation.trigger)) {
                soonest = Math.min(soonest, nextScheduledRun(automation.trigger, this.anchorOf(automation), Math.min(this.checkedAt, now)) ?? Number.POSITIVE_INFINITY);
            }
        }
        if (soonest === Number.POSITIVE_INFINITY) {
            return;
        }
        this.timer = this.clock.setTimer(() => {
            this.timer = null;
            this.tick();
        }, Math.min(Math.max(0, soonest - now), MAX_TIMER_MS));
    }

    private tick(): void {
        const now = this.clock.now();
        const since = Math.min(this.checkedAt, now);
        const due = this.automations.filter((automation) => !automation.paused && isScheduled(automation.trigger)
            && (nextScheduledRun(automation.trigger, this.anchorOf(automation), since) ?? Number.POSITIVE_INFINITY) <= now);
        this.checkedAt = now;
        for (const automation of due) {
            this.anchors[automation.id] = now;
        }
        for (const automation of due) {
            this.fire(automation, describeTrigger(automation.trigger), {});
        }
        this.schedule();
    }
}
