/**
 * #519: reads the page makes several times while it starts, shared while one
 * is in flight. At start-up several views ask for the same thing in the same
 * moments (settings:get three times, agent-sessions:list-projects four times,
 * extensions:list, agents:list-providers and debug:configurations twice): each
 * is a sidecar round trip and the same work there. A call to one of these
 * channels, with no arguments, made while an identical one is still pending
 * gets that call's answer instead of a call of its own; once it settles, the
 * next call asks again. Nothing is cached beyond the round trip.
 *
 * A shared answer is never older than the caller could expect, because a
 * pending read is dropped (the next caller makes a call of its own) on:
 * - a call of its own family (`codexr:settings:update` drops
 *   `codexr:settings:get`: same prefix up to the last `:`), or one of the
 *   other calls its rule names (a file written, for the debug configurations);
 * - an event saying its data changed, or one that changes everything (the
 *   folder). The core hands calls on in the order they were made (#497), so a
 *   read made after a write is answered after it.
 * The callers after the first get a structured clone, so one that changes
 * its answer in place cannot change another's.
 */
export interface SharedReadsAdapter {
    invoke(channel: string, ...args: unknown[]): Promise<any>;
    on<T>(channel: string, listener: (payload: T) => void): () => void;
}

export interface SharedRead {
    /** Calls outside the read's family that change its answer. */
    readonly calls?: readonly string[];
    /** Events that say its answer changed. */
    readonly events?: readonly string[];
}

export interface SharedReadRules {
    readonly reads: Readonly<Record<string, SharedRead>>;
    /** Events that make every pending answer stale (the folder changed). */
    readonly dropAllOn: readonly string[];
}

/** `codexr:settings:get` → `codexr:settings:`. */
export function channelFamily(channel: string): string {
    return channel.slice(0, channel.lastIndexOf(':') + 1);
}

export function shareInFlightReads<T extends SharedReadsAdapter>(ipc: T, rules: SharedReadRules, clone: <V>(value: V) => V = structuredClone): T {
    const pending = new Map<string, Promise<unknown>>();
    const reads = Object.entries(rules.reads);
    const dropAll = new Set(rules.dropAllOn);
    const drop = (stale: (read: string, rule: SharedRead) => boolean): void => {
        for (const [read, rule] of reads) {
            if (stale(read, rule)) {
                pending.delete(read);
            }
        }
    };
    const shared: SharedReadsAdapter = {
        invoke(channel: string, ...args: unknown[]): Promise<any> {
            if (!Object.hasOwn(rules.reads, channel) || args.length > 0) {
                drop((read, rule) => (read !== channel && channelFamily(read) === channelFamily(channel)) || rule.calls?.includes(channel) === true);
                return ipc.invoke(channel, ...args);
            }
            const inFlight = pending.get(channel);
            if (inFlight) {
                return inFlight.then((value) => clone(value));
            }
            const call = ipc.invoke(channel);
            pending.set(channel, call);
            const settle = (): void => {
                if (pending.get(channel) === call) {
                    pending.delete(channel);
                }
            };
            call.then(settle, settle);
            return call;
        },
        on<V>(event: string, listener: (payload: V) => void): () => void {
            return ipc.on<V>(event, (payload) => {
                if (dropAll.has(event)) {
                    pending.clear();
                } else {
                    drop((_read, rule) => rule.events?.includes(event) === true);
                }
                listener(payload);
            });
        },
    };
    return { ...ipc, invoke: shared.invoke, on: shared.on };
}
