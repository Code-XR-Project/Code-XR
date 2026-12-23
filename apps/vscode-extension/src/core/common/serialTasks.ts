/**
 * Tasks that must not overlap (#1245). A task starts once every earlier one
 * has settled, whether it worked or failed, and its caller gets its own
 * result or error.
 */
export class SerialQueue {
    private tail: Promise<unknown> = Promise.resolve();

    run<T>(task: () => Promise<T> | T): Promise<T> {
        const result = this.tail.then(task, task);
        this.tail = result.catch(() => undefined);
        return result;
    }
}

/** One queue per key (a repository, a window); a key is forgotten once its queue is empty. */
export class KeyedSerialQueue<K> {
    private readonly tails = new Map<K, Promise<unknown>>();

    run<T>(key: K, task: () => Promise<T> | T): Promise<T> {
        const previous = this.tails.get(key) ?? Promise.resolve();
        const result = previous.then(task, task);
        const settled = result.then(() => undefined, () => undefined);
        this.tails.set(key, settled);
        void settled.then(() => {
            if (this.tails.get(key) === settled) {
                this.tails.delete(key);
            }
        });
        return result;
    }

    /** Keys with a task running or waiting. */
    get size(): number {
        return this.tails.size;
    }
}
