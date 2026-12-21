/**
 * #949 (M9): the element picker of the local preview, the only script the
 * IDE puts in a previewed page.
 *
 * The Rust core injects this IIFE (out/previewPicker/) as the preview
 * webview's initialization script, before the page's own scripts, in the top
 * frame only. It installs the shared core's picker (agent-prompts/pagePicker.ts)
 * and gives the page no IDE bridge: its one way out is the command
 * `codexr_preview { message }`, which capabilities/preview.json allows to
 * previews on loopback pages only, and which carries a pick or a cancel. The
 * core checks the webview and the page's address; the sidecar takes a pick
 * only while the person armed the picker for that preview
 * (src/main/preview/previewService.ts).
 *
 * The IDE arms and disarms it through `window.__codexrPagePicker`, a script it
 * runs in the page (`preview.eval`).
 */
import { installPagePicker, type PagePickerMessage } from '@codexr/core/agent-prompts/pagePicker';
import { PREVIEW_PICKER_GLOBAL } from '../shared/preview.ts';

interface TauriInternals {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

function install(): void {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
    if (!internals || PREVIEW_PICKER_GLOBAL in window) {
        return;
    }
    // Taken once, before any page script runs.
    const tauriInvoke = internals.invoke.bind(internals);
    const deliver = (message: PagePickerMessage): void => {
        tauriInvoke('codexr_preview', { message }).catch(() => undefined);
    };
    const picker = installPagePicker(window as never, deliver);
    Object.defineProperty(window, PREVIEW_PICKER_GLOBAL, { value: Object.freeze(picker), writable: false, configurable: false, enumerable: false });
}

if (window.top === window) {
    install();
}
