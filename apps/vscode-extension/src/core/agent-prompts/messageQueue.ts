/**
 * #943 (M2): the messages a person writes while the agent is still working.
 * Pure and host-neutral (no `vscode`, no Node, no DOM): the Code-XR IDE draws
 * the queue as cards above its chat composer; the VS Code extension has no
 * agent chat yet (#216) and gets the same rules when it does.
 *
 * The rules:
 * - Enter while a turn runs queues the message at the end; the queue drains
 *   in order, one message per turn, once the turn has ended.
 * - A queued message can be edited in place (it keeps its position) or
 *   removed. Editing it to nothing removes it.
 * - "Send now" takes one message out of the waiting order. When the agent
 *   can steer (it takes a message into the running turn without stopping it,
 *   advertised by the agent) the message goes into the turn and leaves the
 *   queue. Otherwise the turn is interrupted (ACP `session/cancel`) and the
 *   message is sent first once it has stopped. Several "Send now" presses go
 *   out in the order they were pressed, before everything still waiting; the
 *   rest keeps its order.
 */

export interface QueuedMessage<Payload = unknown> {
    /** Stable for the message's life in the queue (cards, edits, removal). */
    readonly id: string;
    readonly text: string;
    /** What the host sends with the text (attachments...); the rules never look inside. */
    readonly payload: Payload;
    /** Picked with "Send now" and waiting for the interrupted turn to stop. */
    readonly now?: boolean;
}

/** How "Send now" reaches the agent. */
export type SendNowStrategy =
    /** Nothing runs: an ordinary send. */
    | 'send'
    /** Into the running turn, without stopping it (the agent advertises steering). */
    | 'steer'
    /** Stop the running turn, then send it first. */
    | 'interrupt';

export function sendNowStrategy(input: { readonly running: boolean; readonly canSteer: boolean }): SendNowStrategy {
    if (!input.running) {
        return 'send';
    }
    return input.canSteer ? 'steer' : 'interrupt';
}

/** Adds a message at the end of the queue. */
export function enqueue<P>(queue: readonly QueuedMessage<P>[], message: QueuedMessage<P>): QueuedMessage<P>[] {
    return [...queue.filter((item) => item.id !== message.id), message];
}

/** Replaces a message's text, in place; an empty text removes it. Unknown ids leave the queue as it is. */
export function editQueued<P>(queue: readonly QueuedMessage<P>[], id: string, text: string): QueuedMessage<P>[] {
    if (!text.trim()) {
        return removeQueued(queue, id);
    }
    return queue.map((item) => (item.id === id ? { ...item, text } : item));
}

export function removeQueued<P>(queue: readonly QueuedMessage<P>[], id: string): QueuedMessage<P>[] {
    return queue.filter((item) => item.id !== id);
}

/** The message `id` and the queue without it (order kept), or null when it is not queued. */
export function takeQueued<P>(queue: readonly QueuedMessage<P>[], id: string): { readonly message: QueuedMessage<P>; readonly rest: QueuedMessage<P>[] } | null {
    const message = queue.find((item) => item.id === id);
    return message ? { message, rest: queue.filter((item) => item.id !== id) } : null;
}

/**
 * "Send now" by interrupting: the message moves to just after the messages
 * already picked with "Send now" (they were pressed first), ahead of
 * everything else, and is marked `now`. A message that was not queued yet (Alt+Enter
 * on the composer) is placed the same way.
 */
export function promoteForInterrupt<P>(queue: readonly QueuedMessage<P>[], message: QueuedMessage<P>): QueuedMessage<P>[] {
    const rest = queue.filter((item) => item.id !== message.id);
    const urgent = rest.filter((item) => item.now);
    const waiting = rest.filter((item) => !item.now);
    return [...urgent, { ...message, now: true }, ...waiting];
}

/** The next message to send once nothing runs, and the queue after it. */
export function nextToSend<P>(queue: readonly QueuedMessage<P>[]): { readonly message: QueuedMessage<P>; readonly rest: QueuedMessage<P>[] } | null {
    const [message, ...rest] = queue;
    return message ? { message, rest } : null;
}

/** Whether the running turn should be stopped: some message is waiting for it with "Send now". */
export function interruptPending(queue: readonly QueuedMessage<unknown>[]): boolean {
    return queue.some((item) => item.now === true);
}

/** A short one-line preview of a queued message for its card. */
export function queuedPreview(text: string, max = 160): string {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}
