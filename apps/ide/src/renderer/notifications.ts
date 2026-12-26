import { t, type MessageKey } from '../shared/i18n/i18n.ts';
import { closeIcon, el, icon } from './dom.ts';
import { clampPercent } from './progressPercent.ts';
import { stackLayout } from './notificationStack.ts';
import { createToastTimer, type ToastTimer } from './toastTimer.ts';

/**
 * VS Code-style notifications (#153): toasts stacked in the window's
 * bottom-right corner, each with a level, a message, optional actions and a
 * close button, and progress notifications whose bar and message update in
 * place until the task ends.
 *
 * Info toasts fade on their own (paused while hovered or focused, #509);
 * warnings and errors stay until dismissed.
 * A polite live region announces each new notification once, so a progress
 * bar moving does not flood a screen reader.
 */
export type NotificationSeverity = 'info' | 'warning' | 'error';

export interface NotificationAction {
    readonly label: string;
    run(): void;
}

export interface NotificationOptions {
    readonly detail?: string | undefined;
    readonly actions?: readonly NotificationAction[];
    /** Milliseconds before it closes on its own; 0 keeps it. Defaults: info 6 s, others 0. */
    readonly timeoutMs?: number;
    /** #259: it closed without an action (its X, or the timeout): an extension waiting on it gets `undefined`. */
    readonly onDismiss?: () => void;
}

export interface ProgressUpdate {
    readonly title: string;
    readonly message?: string | undefined;
    /** 0-100; absent for a task of unknown length (the bar then runs indeterminate). */
    readonly percent?: number | undefined;
    /** #284: adds a Cancel button that runs this (read when the notification first shows). */
    readonly onCancel?: (() => void) | undefined;
}

export interface NotificationHandle {
    close(): void;
}

export interface NotificationCenter {
    notify(severity: NotificationSeverity, message: string, options?: NotificationOptions): NotificationHandle;
    /** Shows or updates the progress notification `key`. */
    progress(key: string, update: ProgressUpdate): void;
    /** Ends the progress notification `key`, if any. */
    endProgress(key: string): void;
    /**
     * Keeps the stack clear of `px` pixels at the window's right edge: the
     * scene is a native view drawn over the page, so a toast under it would
     * be hidden.
     */
    setRightInset(px: number): void;
    /**
     * #535 (O32): moves the keyboard focus to the newest notification on screen
     * (Notifications: Focus Latest); Escape there gives the focus back. False,
     * with "No notifications" announced, when there is none.
     */
    focusLatest(): boolean;
    /** How many notifications are on screen (tests, smoke). */
    readonly count: number;
}

const INFO_TIMEOUT_MS = 6000;
/** Kept in the DOM at most; beyond it the oldest plain toasts go for good. */
const MAX_KEPT = 12;
/** #720: the status glyph of each kind, 16px line icons (progress draws the shared spinner). */
const SEVERITY_ICON: Record<NotificationSeverity, string> = {
    info: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 11v5M12 8h.01',
    warning: 'M10.3 4.6L2.9 17.5a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0zM12 9.5v4M12 17h.01',
    error: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6',
};
/** Gap kept between the stack and what it must not cover (the chat composer). */
const AVOID_GAP_PX = 8;
const SEVERITY_LABEL: Record<NotificationSeverity, MessageKey> = { info: 'notification.info', warning: 'notification.warning', error: 'notification.error' };

export interface NotificationCenterOptions {
    /**
     * #720: what the stack must never cover (the chat composer): while one of these is
     * visible under the stack's column, the stack rises above it.
     */
    readonly avoid?: string;
}

export function createNotificationCenter(host: HTMLElement, centerOptions: NotificationCenterOptions = {}): NotificationCenter {
    const stack = el('div', { className: 'notifications', attrs: { 'data-testid': 'notifications' } });
    const announcer = el('div', { className: 'sr-only', attrs: { role: 'status' } });
    host.append(stack, announcer);
    /** Progress whose toast the person closed: its task runs on, and its updates do not bring the toast back. */
    const closedProgress = new Set<string>();
    /** Closes a toast as its X does, so that whoever waits for its answer hears of it. */
    const dismissals = new WeakMap<HTMLElement, () => void>();
    const progressToasts = new Map<string, { root: HTMLElement; title: HTMLElement; message: HTMLElement; bar: HTMLElement; track: HTMLElement }>();

    function announce(text: string): void {
        announcer.textContent = '';
        requestAnimationFrame(() => {
            announcer.textContent = text;
        });
    }

    // CI2: the newest few toasts show; older ones fold into one row that expands the stack.
    let expanded = false;
    const more = el('button', { className: 'notification-more', attrs: { type: 'button', 'data-testid': 'notification-more', 'aria-expanded': 'false' } });
    more.hidden = true;
    more.addEventListener('click', () => {
        expanded = !expanded;
        relayout();
    });
    stack.append(more);

    let toastIds = 0;
    /** #535: where the focus was before Focus Latest, given back on Escape. */
    let focusBefore: HTMLElement | null = null;
    stack.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !focusBefore) {
            return;
        }
        const back = focusBefore;
        focusBefore = null;
        if (back.isConnected) {
            event.preventDefault();
            event.stopPropagation();
            back.focus();
        }
    });
    stack.addEventListener('focusout', (event) => {
        if (!(event.relatedTarget instanceof Node && stack.contains(event.relatedTarget))) {
            // The focus left the stack another way (a click, Tab, the toast closed): nothing to give back later.
            queueMicrotask(() => {
                if (!stack.contains(document.activeElement)) {
                    focusBefore = null;
                }
            });
        }
    });

    const toasts = (): HTMLElement[] => [...stack.children].filter((child): child is HTMLElement => child !== more && child instanceof HTMLElement);

    // #720: the stack sits above the status bar; over the chat it rises above the composer.
    let watched: Element | null = null;
    const watcher = new ResizeObserver(() => lift());
    function lift(): void {
        const selector = centerOptions.avoid;
        if (!selector) {
            return;
        }
        let bottom = 0;
        let found: Element | null = null;
        if (toasts().length > 0) {
            const column = stack.getBoundingClientRect();
            for (const obstacle of document.querySelectorAll(selector)) {
                const box = obstacle.getBoundingClientRect();
                const overlaps = box.width > 0 && box.height > 0 && box.left < column.right && box.right > column.left;
                // Never lifted past the middle of the window: a toast must stay on screen.
                if (overlaps && box.top > window.innerHeight / 2) {
                    bottom = Math.max(bottom, Math.round(window.innerHeight - box.top + AVOID_GAP_PX));
                    found = obstacle;
                }
            }
        }
        stack.style.bottom = bottom > 0 ? `${bottom}px` : '';
        if (found !== watched) {
            if (watched) {
                watcher.unobserve(watched);
            }
            watched = found;
            if (found) {
                watcher.observe(found);
            }
        }
    }
    if (centerOptions.avoid) {
        window.addEventListener('resize', lift);
        // Opening a chat moves the focus into its composer: the stack checks again.
        document.addEventListener('focusin', lift);
    }

    function relayout(): void {
        const list = toasts();
        if (list.length <= 1) {
            expanded = false;
        }
        const layout = stackLayout(list.map((toast) => ({ pinned: toast.dataset['pinned'] === 'true' })), expanded);
        list.forEach((toast, index) => {
            toast.hidden = layout.hidden[index] ?? false;
        });
        more.hidden = layout.overflow === 0 && !expanded;
        more.textContent = expanded ? t('notification.showFewer') : layout.overflow === 1 ? t('notification.moreOne') : t('notification.moreMany', { count: layout.overflow });
        more.setAttribute('aria-expanded', String(expanded));
        lift();
    }

    function trim(): void {
        // The oldest plain toasts make room, never the one just added; progress toasts stay while their task runs.
        const plain = toasts().slice(0, -1).filter((child) => !child.dataset['progress'] && child.dataset['pinned'] !== 'true');
        while (toasts().length > MAX_KEPT && plain.length > 0) {
            const oldest = plain.shift();
            if (oldest) {
                (dismissals.get(oldest) ?? (() => drop(oldest)))();
            }
        }
        relayout();
    }

    /** Removes a toast and lets the folded ones move up. */
    function drop(root: HTMLElement): void {
        const hadFocus = root.contains(document.activeElement);
        root.remove();
        if (hadFocus && focusBefore?.isConnected) {
            // #535: the toast the keyboard was on closed: back to where Focus Latest came from.
            focusBefore.focus();
        }
        if (hadFocus) {
            focusBefore = null;
        }
        relayout();
    }

    function shell(kind: NotificationSeverity | 'progress', body: Node[], onClose: () => void, pinned = false): HTMLElement {
        const close = el('button', { className: 'notification-close', attrs: { type: 'button', title: t('contextMenu.close'), 'aria-label': t('notification.close') } }, [closeIcon()]);
        close.addEventListener('click', onClose);
        // #535: focusable from the code (Focus Latest), named by its message, so a screen reader reads it on arrival.
        const root = el('div', { className: `notification is-${kind}`, attrs: { role: kind === 'error' ? 'alert' : 'group', tabindex: '-1', 'data-testid': 'notification' } }, [
            kind === 'progress'
                ? el('span', { className: 'notification-icon', attrs: { 'aria-hidden': 'true' } }, [el('span', { className: 'ui-spinner' })])
                : el('span', { className: 'notification-icon', attrs: { 'aria-hidden': 'true' } }, [icon(SEVERITY_ICON[kind])]),
            el('div', { className: 'notification-body' }, body),
            close,
        ]);
        const message = body.find((node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains('notification-message'));
        if (message) {
            message.id = `notification-message-${++toastIds}`;
            root.setAttribute('aria-labelledby', message.id);
        }
        root.dataset['pinned'] = String(pinned);
        dismissals.set(root, onClose);
        stack.append(root);
        trim();
        return root;
    }

    return {
        notify(severity, message, options = {}): NotificationHandle {
            let timer: ToastTimer | undefined;
            const body: Node[] = [el('p', { className: 'notification-message', text: message })];
            if (options.detail) {
                body.push(el('p', { className: 'notification-detail', text: options.detail }));
            }
            const handle: NotificationHandle = {
                close(): void {
                    timer?.cancel();
                    drop(root);
                },
            };
            if (options.actions && options.actions.length > 0) {
                const several = options.actions.length > 1;
                body.push(el('div', { className: 'notification-actions' }, options.actions.map((action, index) => {
                    // #720: with a choice to make, the first answer is the primary one, as in VS Code.
                    const button = el('button', { className: several && index === 0 ? 'ui-button is-sm is-primary' : 'ui-button is-sm', text: action.label, attrs: { type: 'button' } });
                    button.addEventListener('click', () => {
                        handle.close();
                        action.run();
                    });
                    return button;
                })));
            }
            const dismiss = (): void => {
                handle.close();
                options.onDismiss?.();
            };
            const timeout = options.timeoutMs ?? (severity === 'info' && !options.actions?.length ? INFO_TIMEOUT_MS : 0);
            // #509: a toast that closes on its own is not pinned, actions or not; one that waits for an answer is.
            const root = shell(severity, body, dismiss, severity === 'error' || (Boolean(options.actions?.length) && timeout <= 0));
            root.dataset['severity'] = severity;
            if (timeout > 0) {
                const running = createToastTimer(timeout, dismiss);
                timer = running;
                // #509: reading a toast, with the pointer or the keyboard, keeps it until the reader leaves.
                root.addEventListener('mouseenter', () => running.hold('hover'));
                root.addEventListener('mouseleave', () => running.release('hover'));
                root.addEventListener('focusin', () => running.hold('focus'));
                root.addEventListener('focusout', (event) => {
                    if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) {
                        running.release('focus');
                    }
                });
            }
            // #509: an error toast is role=alert, which a screen reader reads on its own; announcing it too read it twice.
            if (severity !== 'error') {
                announce(`${t(SEVERITY_LABEL[severity])}: ${message}`);
            }
            return handle;
        },

        progress(key, update): void {
            if (closedProgress.has(key)) {
                return;
            }
            let toast = progressToasts.get(key);
            const percent = clampPercent(update.percent);
            if (!toast) {
                const title = el('p', { className: 'notification-message' });
                const message = el('p', { className: 'notification-detail' });
                const bar = el('div', { className: 'progress-bar' });
                const track = el('div', { className: 'progress-track', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, [bar]);
                const body: Node[] = [title, message, track];
                const onCancel = update.onCancel;
                if (onCancel) {
                    const cancel = el('button', { className: 'ui-button is-sm', text: t('dialog.cancel'), attrs: { type: 'button', 'data-testid': 'notification-cancel' } });
                    cancel.addEventListener('click', () => {
                        cancel.disabled = true;
                        onCancel();
                    });
                    body.push(el('div', { className: 'notification-actions' }, [cancel]));
                }
                const root = shell('progress', body, () => {
                    // Hiding a running task's toast does not stop the task.
                    drop(root);
                    progressToasts.delete(key);
                    closedProgress.add(key);
                });
                root.dataset['progress'] = key;
                toast = { root, title, message, bar, track };
                progressToasts.set(key, toast);
                announce(update.title);
            }
            toast.title.textContent = update.title;
            toast.message.textContent = update.message ?? '';
            toast.message.hidden = !update.message;
            toast.track.setAttribute('aria-label', update.title);
            if (percent === undefined) {
                toast.track.classList.add('is-indeterminate');
                toast.track.removeAttribute('aria-valuenow');
                toast.bar.style.width = '';
            } else {
                toast.track.classList.remove('is-indeterminate');
                toast.track.setAttribute('aria-valuenow', String(Math.round(percent)));
                toast.bar.style.width = `${percent}%`;
            }
        },

        endProgress(key): void {
            const toast = progressToasts.get(key);
            if (toast) {
                drop(toast.root);
            }
            progressToasts.delete(key);
            closedProgress.delete(key);
        },

        setRightInset(px: number): void {
            stack.style.right = `${Math.max(0, Math.round(px)) + 12}px`;
            lift();
        },

        focusLatest(): boolean {
            const latest = toasts().filter((toast) => !toast.hidden).at(-1);
            if (!latest) {
                announce(t('notification.none'));
                return false;
            }
            const current = document.activeElement;
            if (current instanceof HTMLElement && !stack.contains(current) && current !== document.body) {
                focusBefore = current;
            }
            latest.focus();
            return true;
        },

        get count(): number {
            return toasts().length;
        },
    };
}
