/**
 * Debounce Manager (Unified)
 * 
 * Single source of truth for all debounce logic in the extension.
 * Handles debounce timing with visual countdown in the VS Code status bar.
 * 
 * Consolidates the former watchers/debounceManager.ts and utils/debounceManager.ts
 * into one clean implementation used by all watchers (file, directory, DOM).
 */

import { getLogger } from '../../../platform/logging/sink';
import { getHost } from '../../host/hostRegistry';
import type { HostStatusIndicator } from '../../host/codeXRHost';

const logger = getLogger('DEBOUNCE_MANAGER');

export class DebounceManager {
    private timeoutId: NodeJS.Timeout | null = null;
    private progressIntervalId: NodeJS.Timeout | null = null;
    private isActive: boolean = false;
    private startTime: number = 0;
    private statusBarItem: HostStatusIndicator | null = null;

    constructor(
        private delayMs: number,
        private callback: () => Promise<void> | void,
        private targetFileName?: string,
    ) {
        this.statusBarItem = getHost().notifier.createStatusIndicator({ priority: 100 });
    }

    // ── Lifecycle ────────────────────────────────────────────────────

    /**
     * Start (or restart) the debounce timer.
     * If delay is 0 the callback fires immediately (real-time mode).
     */
    public start(): void {
        // Cancel any previous timer first
        this.cancel();

        if (this.delayMs > 0) {
            this.isActive = true;
            this.startTime = Date.now();
            this.showProgressIndicator();

            this.timeoutId = setTimeout(async () => {
                this.clearVisuals();
                try {
                    await this.callback();
                } catch (err) {
                    logger.error('Callback error:', err);
                }
            }, this.delayMs);
        } else {
            // Real-time: fire immediately
            Promise.resolve(this.callback()).catch(err =>
                logger.error('Immediate callback error:', err),
            );
        }
    }

    /**
     * Cancel any pending debounce timer without executing the callback.
     */
    public cancel(): void {
        if (this.timeoutId) {
            clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }
        this.clearVisuals();
    }

    /**
     * Release all resources. Call this when the owner is being destroyed.
     */
    public dispose(): void {
        this.cancel();
        if (this.statusBarItem) {
            this.statusBarItem.dispose();
            this.statusBarItem = null;
        }
    }

    // ── Mutation ─────────────────────────────────────────────────────

    /**
     * Update the delay. If a timer is already running it is restarted
     * with the new value.
     */
    public updateDelay(newDelayMs: number): void {
        this.delayMs = newDelayMs;
        if (this.isActive) {
            this.start(); // restart with new delay
        }
    }

    // ── Private helpers ──────────────────────────────────────────────

    private clearVisuals(): void {
        this.isActive = false;
        if (this.progressIntervalId) {
            clearInterval(this.progressIntervalId);
            this.progressIntervalId = null;
        }
        if (this.statusBarItem) {
            this.statusBarItem.hide();
        }
    }

    private showProgressIndicator(): void {
        if (!this.statusBarItem) { return; }

        const fileName = this.targetFileName || 'files';

        this.progressIntervalId = setInterval(() => {
            const remaining = Math.max(0, this.delayMs - (Date.now() - this.startTime));
            if (remaining > 0) {
                const seconds = (remaining / 1000).toFixed(1);
                this.statusBarItem!.text = `$(clock) Analyzing ${fileName} in ${seconds}s`;
                this.statusBarItem!.tooltip = 'Waiting for file changes to settle before re-analyzing';
                this.statusBarItem!.show();
            } else {
                this.clearVisuals();
            }
        }, 100);
    }
}
