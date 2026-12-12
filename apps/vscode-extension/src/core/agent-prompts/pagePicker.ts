/**
 * #949 (M9): the element picker that runs inside a previewed page. Both
 * hosts inject it: the Code-XR IDE as its preview webview's initialization
 * script (apps/ide/src/previewPicker), the VS Code extension into the pages
 * its local preview proxy serves (`pagePickerScript`).
 *
 * Armed, it outlines the element under the pointer with its tag and size,
 * swallows the page's own clicks, and on a click hands the element's data
 * (agent-prompts/pageElements.ts `PageElementInput`) to `deliver`, then
 * disarms; Escape disarms and delivers a cancel. Its only output is
 * `deliver`: the host decides where that goes and checks what arrives.
 *
 * `pageElementDescriber`, `pickerOverlay` and `installPickerWith` must each
 * stay self-contained (no import, no helper outside them): the extension
 * sends their source text to the page (`pagePickerScript`).
 */

/** What the picker hands to its host. */
export type PagePickerMessage =
    | { readonly type: 'pick'; readonly element: Record<string, unknown> }
    | { readonly type: 'cancel' };

/*
 * The few DOM shapes the picker touches, declared here: the extension's core
 * compiles without the DOM library, and the picker must not depend on it.
 */
interface PickerStyle {
    cssText: string;
    cursor: string;
}

interface PickerRect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly bottom: number;
}

export interface PickerElement {
    readonly tagName: string;
    readonly id: string;
    readonly classList?: ArrayLike<string> & Iterable<string>;
    readonly parentElement: PickerElement | null;
    readonly children: ArrayLike<PickerElement> & Iterable<PickerElement>;
    readonly textContent: string | null;
    readonly innerText?: string;
    readonly value?: unknown;
    readonly style: PickerStyle;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    getBoundingClientRect(): PickerRect;
    append(...nodes: PickerElement[]): void;
    remove(): void;
}

interface PickerEvent {
    readonly target: unknown;
    readonly key?: string;
    preventDefault(): void;
    stopPropagation(): void;
    stopImmediatePropagation(): void;
}

export interface PickerWindow {
    readonly document: {
        readonly documentElement: PickerElement;
        readonly body: PickerElement | null;
        createElement(tag: string): PickerElement;
        querySelectorAll(selector: string): ArrayLike<unknown>;
    };
    readonly Element: abstract new (...args: never[]) => unknown;
    readonly innerWidth: number;
    readonly innerHeight: number;
    readonly location: { readonly href: string };
    addEventListener(type: string, listener: (event: PickerEvent) => void, capture: boolean): void;
}

export interface PagePicker {
    arm(): void;
    disarm(): void;
    isArmed(): boolean;
}

/** What the picker reads of an element: `PageElementInput` (agent-prompts/pageElements.ts) before it is checked. */
export type PickerDescribe = (element: PickerElement) => Record<string, unknown>;

/** Draws the outline and the tag over the element under the pointer. */
export interface PickerOverlay {
    open(): void;
    show(element: PickerElement): void;
    close(): void;
    owns(target: unknown): boolean;
}

/**
 * Reads an element of the page in `win`: a selector unique by construction
 * (from the nearest ancestor with a unique id, each step unique among its
 * siblings), tag, text, a few attributes, box and viewport. Self-contained.
 */
export function pageElementDescriber(win: PickerWindow): PickerDescribe {
    const doc = win.document;
    const ATTRIBUTES = ['id', 'class', 'role', 'aria-label', 'name', 'type', 'href', 'data-testid', 'placeholder', 'alt', 'title'];
    const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
    const cssIdent = (value: string): string => {
        const css = (win as unknown as { CSS?: { escape?(text: string): string } }).CSS;
        return css && typeof css.escape === 'function' ? css.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
    };
    const uniqueId = (element: PickerElement): boolean => {
        try {
            return Boolean(element.id) && doc.querySelectorAll(`#${cssIdent(element.id)}`).length === 1;
        } catch {
            return false;
        }
    };
    /** One step of the path: the tag, two readable classes, and its place among siblings of that tag. */
    const step = (element: PickerElement): string => {
        const name = element.tagName.toLowerCase();
        const classes = Array.from(element.classList ?? [])
            .filter((value) => /^[a-zA-Z_][\w-]{0,39}$/.test(value) && !/\d{3,}|^(?:css|sc|jsx|svelte|_)-?[a-z0-9]{4,}$/i.test(value))
            .slice(0, 2)
            .map((value) => `.${cssIdent(value)}`)
            .join('');
        const parent = element.parentElement;
        const same = parent ? Array.from(parent.children).filter((child) => child.tagName === element.tagName) : [];
        return same.length > 1 ? `${name}${classes}:nth-of-type(${same.indexOf(element) + 1})` : `${name}${classes}`;
    };
    const selectorOf = (element: PickerElement): string => {
        const steps: string[] = [];
        let node: PickerElement | null = element;
        while (node && node !== doc.documentElement) {
            if (uniqueId(node)) {
                steps.unshift(`#${cssIdent(node.id)}`);
                return steps.join(' > ');
            }
            steps.unshift(step(node));
            node = node.parentElement;
        }
        return steps.length ? steps.join(' > ') : 'html';
    };
    const textOf = (element: PickerElement): string => {
        const candidates = [element.innerText, element.textContent, typeof element.value === 'string' ? element.value : '', element.getAttribute('aria-label'), element.getAttribute('alt'), element.getAttribute('placeholder'), element.getAttribute('title')];
        for (const candidate of candidates) {
            const text = typeof candidate === 'string' ? candidate.replace(/\s+/g, ' ').trim() : '';
            if (text) {
                return clip(text, 300);
            }
        }
        return '';
    };
    return (element) => {
        const rect = element.getBoundingClientRect();
        const attributes: string[] = [];
        for (const name of ATTRIBUTES) {
            const value = element.getAttribute(name);
            if (value !== null && value.trim() !== '') {
                attributes.push(`${name}=${clip(value.replace(/\s+/g, ' ').trim(), 100)}`);
            }
        }
        return {
            url: win.location.href,
            selector: selectorOf(element),
            tag: element.tagName.toLowerCase(),
            text: textOf(element),
            attributes,
            box: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
            viewport: { width: win.innerWidth, height: win.innerHeight },
        };
    };
}

/** The outline and the "tag 120x36" label the picker draws, and the crosshair cursor. Self-contained. */
export function pickerOverlay(win: PickerWindow): PickerOverlay {
    const doc = win.document;
    let outline: PickerElement | null = null;
    let tag: PickerElement | null = null;
    let cursor = '';
    const layer = 'position:fixed;pointer-events:none;z-index:2147483647';
    return {
        open(): void {
            outline = doc.createElement('div');
            tag = doc.createElement('div');
            outline.setAttribute('data-codexr-picker', 'outline');
            tag.setAttribute('data-codexr-picker', 'tag');
            outline.style.cssText = 'display:none';
            tag.style.cssText = 'display:none';
            (doc.body ?? doc.documentElement).append(outline, tag);
            cursor = doc.documentElement.style.cursor;
            doc.documentElement.style.cursor = 'crosshair';
        },
        show(element: PickerElement): void {
            if (!outline || !tag) {
                return;
            }
            const rect = element.getBoundingClientRect();
            outline.style.cssText = `${layer};box-sizing:border-box;border:2px solid #3b82f6;background:rgba(59,130,246,0.12);border-radius:2px;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
            const classes = Array.from(element.classList ?? []).slice(0, 2).map((value) => `.${value}`).join('');
            (tag as { textContent: string | null }).textContent = `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : classes}  ${Math.round(rect.width)}x${Math.round(rect.height)}`;
            const top = rect.top > 24 ? rect.top - 22 : rect.bottom + 2;
            tag.style.cssText = `${layer};left:${Math.max(0, rect.left)}px;top:${top}px;padding:2px 6px;border-radius:3px;background:#1e293b;color:#f8fafc;font:12px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap`;
        },
        close(): void {
            outline?.remove();
            tag?.remove();
            outline = null;
            tag = null;
            doc.documentElement.style.cursor = cursor;
        },
        owns: (target) => target !== null && (target === outline || target === tag),
    };
}

/**
 * The picker over `win` (disarmed): while armed it swallows the page's mouse
 * events, outlines the element under the pointer and hands a click to
 * `deliver` as a pick (Escape as a cancel), then disarms. Self-contained.
 */
export function installPickerWith(win: PickerWindow, deliver: (message: PagePickerMessage) => void, describe: PickerDescribe, overlay: PickerOverlay): PagePicker {
    let armed = false;
    let current: PickerElement | null = null;
    const isElement = (target: unknown): target is PickerElement => target instanceof win.Element && !overlay.owns(target);
    const swallow = (event: PickerEvent): void => {
        if (armed) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
        }
    };
    const onMove = (event: PickerEvent): void => {
        if (armed && isElement(event.target)) {
            current = event.target;
            overlay.show(event.target);
        }
    };
    const onClick = (event: PickerEvent): void => {
        if (!armed) {
            return;
        }
        swallow(event);
        const target = isElement(event.target) ? event.target : current;
        if (target) {
            const element = describe(target);
            disarm();
            deliver({ type: 'pick', element });
        }
    };
    const onKey = (event: PickerEvent): void => {
        if (armed && event.key === 'Escape') {
            swallow(event);
            disarm();
            deliver({ type: 'cancel' });
        }
    };
    const listeners: Array<[string, (event: PickerEvent) => void]> = [
        ['mousemove', onMove], ['mouseover', onMove], ['click', onClick],
        ['mousedown', swallow], ['mouseup', swallow], ['pointerdown', swallow], ['pointerup', swallow], ['dblclick', swallow], ['contextmenu', swallow], ['submit', swallow],
        ['keydown', onKey],
    ];
    for (const [type, listener] of listeners) {
        win.addEventListener(type, listener, true);
    }
    function arm(): void {
        if (!armed) {
            armed = true;
            overlay.open();
        }
    }
    function disarm(): void {
        if (armed) {
            armed = false;
            current = null;
            overlay.close();
        }
    }
    return { arm, disarm, isArmed: () => armed };
}

/** Installs the picker in `win` (disarmed). `deliver` receives each pick and cancel. */
export function installPagePicker(win: PickerWindow, deliver: (message: PagePickerMessage) => void): PagePicker {
    return installPickerWith(win, deliver, pageElementDescriber(win), pickerOverlay(win));
}

/**
 * The picker as a page script: installs it and hands its messages to
 * `deliverSource`, the source of a function `(message) => void` written by the
 * host (never by a page). The picker is reachable as `window[name]`.
 */
export function pagePickerScript(deliverSource: string, name = '__codexrPagePicker'): string {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
        throw new Error(`Not a global name: ${name}`);
    }
    const install = `(${installPickerWith.toString()})(window, ${deliverSource}, (${pageElementDescriber.toString()})(window), (${pickerOverlay.toString()})(window))`;
    return `(() => {\nif (window.top !== window || window.${name}) { return; }\nconst picker = ${install};\nObject.defineProperty(window, ${JSON.stringify(name)}, { value: Object.freeze(picker), enumerable: false, configurable: false, writable: false });\n})();`;
}
