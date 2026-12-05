/**
 * #487: `field-sizing: content` lets a textarea grow with its text (Chromium
 * 123+, so Electron and WebView2). WebKit (WKWebView, WebKitGTK) ignores it,
 * and the composer would stay three rows high with a scroll bar. Where the
 * engine lacks it, the height follows the text from script instead, within
 * the element's own CSS `min-height`/`max-height`.
 *
 * Returns the function to call after the text changes from script (an input
 * event already refits); it does nothing where the engine sizes the field.
 */
export interface SizedField {
    readonly style: { height: string };
    readonly scrollHeight: number;
    addEventListener(type: 'input', listener: () => void): void;
}

function engineSupports(property: string, value: string): boolean {
    return (globalThis as { CSS?: { supports(property: string, value: string): boolean } }).CSS?.supports(property, value) ?? false;
}

export function autosizeTextarea(area: SizedField, supports: (property: string, value: string) => boolean = engineSupports): () => void {
    if (supports('field-sizing', 'content')) {
        return () => {};
    }
    const fit = (): void => {
        area.style.height = 'auto';
        area.style.height = `${area.scrollHeight}px`;
    };
    area.addEventListener('input', fit);
    return fit;
}
