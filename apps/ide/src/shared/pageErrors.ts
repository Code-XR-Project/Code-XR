/**
 * #935: rejections the page expects and drops quietly.
 *
 * Monaco cancels its own work and rejects the promise it cancelled with a
 * `CancellationError` (name and message both "Canceled"), which nobody may be
 * listening to. In WebKit (WKWebView, WebKitGTK) its clipboard service starts
 * a `navigator.clipboard.write` on every click and key press in the editor and
 * cancels the previous one, so every such click left an "Unhandled rejection:
 * Canceled" in the log. VS Code ignores these errors the same way
 * (`isCancellationError` in its unexpected-error handler). Anything else is
 * still reported.
 */
export function isExpectedCancellation(reason: unknown): boolean {
    if (!reason || typeof reason !== 'object') {
        return false;
    }
    const { name, message } = reason as { name?: unknown; message?: unknown };
    return name === 'Canceled' && message === 'Canceled';
}
