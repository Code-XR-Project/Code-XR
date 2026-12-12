/**
 * #949 (M9): elements picked in the local preview of a web page. A person
 * runs their development server, opens it in the preview, presses Pick
 * element and clicks the element they mean ("fix this button"); the element
 * travels with their next message to the agent: where it is (a CSS selector),
 * what it is (tag, a few attributes, its text), where it sits on the screen
 * and on which page.
 *
 * This module is the one definition both hosts share: which addresses a
 * preview may show (pages on this computer only), the dev-server addresses
 * found in a terminal's output, the shape of a picked element as the picker
 * sends it (checked here), and the prompt text the agent receives. The
 * picker itself is ./pagePicker.ts. The Code-XR IDE attaches picked elements
 * to its chat composer; the VS Code extension, which has no agent chat yet
 * (#216), copies the same text ("Code-XR: Open Local Preview with Element
 * Picker").
 *
 * Pure and host-neutral on purpose: no `vscode`, no Node, no DOM, because
 * the IDE's sandboxed renderer loads it. The prompt is English whatever the
 * display language: it is addressed to the agent, not shown as UI.
 */

import { codeSpan } from './hotspotPrompt';

/** The hosts a preview may show: this computer only. */
export const LOCAL_PREVIEW_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

export const PAGE_ELEMENT_MAX_TEXT = 300;
export const PAGE_ELEMENT_MAX_SELECTOR = 600;
export const PAGE_ELEMENT_MAX_ATTRIBUTES = 8;
export const PAGE_ELEMENT_MAX_ATTRIBUTE = 120;
/** Elements one message may carry. */
export const PAGE_ELEMENT_MAX_ELEMENTS = 10;
const MAX_URL_LENGTH = 2048;
const MAX_SIDE = 100_000;

/** Why an address typed in the preview's bar was refused. */
export type PreviewAddressProblem = 'empty' | 'invalid' | 'not-local';

export type PreviewAddress = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly problem: PreviewAddressProblem };

/** A box in the page's CSS pixels, relative to its viewport. */
export interface PageElementBox {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** A picked element, as the picker sends it (checked by `toPageElementInput`). */
export interface PageElementInput {
    /** The page it was picked on (a local address). */
    readonly url: string;
    /** A CSS selector that matches it, unique in the page when it was picked. */
    readonly selector: string;
    /** Lower-case tag name. */
    readonly tag: string;
    /** Its visible text (or value, alt, label), one line, cut short; '' for none. */
    readonly text: string;
    /** "name=value" of the attributes that say what it is (id, class, role, aria-label, href...). */
    readonly attributes: readonly string[];
    readonly box: PageElementBox;
    /** The viewport it was picked in, CSS pixels. */
    readonly viewport: { readonly width: number; readonly height: number };
}

/** A picked element once a host keeps it. */
export interface PageElement extends PageElementInput {
    readonly id: string;
}

/** Whether `url` is a page a preview may show: http(s) on localhost, 127.0.0.1 or [::1], any port, no credentials. */
export function isLocalPreviewUrl(url: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        && parsed.username === '' && parsed.password === ''
        && LOCAL_PREVIEW_HOSTS.includes(parsed.hostname);
}

/**
 * What the person typed in the preview's address bar, as a full address:
 * `5173` and `:5173` are `http://localhost:5173/`, `localhost:3000/x` gets
 * `http://`. Anything not on this computer is refused.
 */
export function normalizePreviewAddress(input: string): PreviewAddress {
    let text = input.trim();
    if (!text) {
        return { ok: false, problem: 'empty' };
    }
    if (/^:?\d{1,5}(\/.*)?$/.test(text)) {
        text = `localhost:${text.replace(/^:/, '')}`;
    }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        text = `http://${text}`;
    }
    let parsed: URL;
    try {
        parsed = new URL(text);
    } catch {
        return { ok: false, problem: 'invalid' };
    }
    if (text.length > MAX_URL_LENGTH) {
        return { ok: false, problem: 'invalid' };
    }
    return isLocalPreviewUrl(parsed.href) ? { ok: true, url: parsed.href } : { ok: false, problem: 'not-local' };
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
const SERVER_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{1,5})?(?:\/[^\s'"`<>)\]]*)?/gi;
const LISTENING_PORT = /\b(?:listening|running|serving|started|available)\b[^\n]{0,40}?\bport\s*:?\s*(\d{2,5})\b/gi;

/**
 * The dev-server addresses a terminal's output announces ("Local:
 * http://localhost:5173/", "Listening on port 3000"), newest first, without
 * repeats; `0.0.0.0` and `[::]` are this computer's `localhost`.
 */
export function detectDevServerUrls(output: string): string[] {
    const text = output.replace(ANSI, '');
    const found: { at: number; url: string }[] = [];
    for (const match of text.matchAll(SERVER_URL)) {
        const address = normalizePreviewAddress(match[0].replace(/\/\/(?:0\.0\.0\.0|\[::\])/, '//localhost').replace(/[.,;:]+$/, ''));
        if (address.ok) {
            found.push({ at: match.index ?? 0, url: address.url });
        }
    }
    for (const match of text.matchAll(LISTENING_PORT)) {
        const port = Number(match[1]);
        if (port > 0 && port < 65536) {
            found.push({ at: match.index ?? 0, url: `http://localhost:${port}/` });
        }
    }
    const urls: string[] = [];
    for (const { url } of found.sort((a, b) => b.at - a.at)) {
        const origin = new URL(url).origin;
        if (!urls.some((known) => new URL(known).origin === origin)) {
            urls.push(url);
        }
    }
    return urls;
}

function oneLine(value: unknown, max: number): string | null {
    if (typeof value !== 'string' || value.includes('\0')) {
        return null;
    }
    const line = value.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

function finite(value: unknown, min: number): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(Math.max(value, min), MAX_SIDE)) : null;
}

function toBox(value: unknown): PageElementBox | null {
    const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
    const x = finite(record['x'], -MAX_SIDE);
    const y = finite(record['y'], -MAX_SIDE);
    const width = finite(record['width'], 0);
    const height = finite(record['height'], 0);
    return x === null || y === null || width === null || height === null ? null : { x, y, width, height };
}

function toTag(value: unknown): string | null {
    return typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/i.test(value) ? value.toLowerCase() : null;
}

function toAttributes(value: unknown): string[] {
    return (Array.isArray(value) ? value : [])
        .map((attribute) => oneLine(attribute, PAGE_ELEMENT_MAX_ATTRIBUTE))
        .filter((attribute): attribute is string => attribute !== null && /^[^=\s]+=/.test(attribute))
        .slice(0, PAGE_ELEMENT_MAX_ATTRIBUTES);
}

function toViewport(value: unknown): { width: number; height: number } | null {
    const box = toBox({ ...(typeof value === 'object' && value !== null ? value : {}), x: 0, y: 0 });
    return box ? { width: box.width, height: box.height } : null;
}

function toPageUrl(value: unknown): string | null {
    return typeof value === 'string' && value.length <= MAX_URL_LENGTH && isLocalPreviewUrl(value) ? value : null;
}

/** The element if `value` is a well-formed one from the picker, else null. Long values are cut, extra attributes dropped. */
export function toPageElementInput(value: unknown): PageElementInput | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const record = value as Record<string, unknown>;
    const url = toPageUrl(record['url']);
    const selector = oneLine(record['selector'], PAGE_ELEMENT_MAX_SELECTOR);
    const tag = toTag(record['tag']);
    const text = record['text'] === undefined ? '' : oneLine(record['text'], PAGE_ELEMENT_MAX_TEXT);
    const box = toBox(record['box']);
    const viewport = toViewport(record['viewport']);
    if (!url || !selector || !tag || text === null || !box || !viewport) {
        return null;
    }
    return { url, selector, tag, text, attributes: toAttributes(record['attributes']), box, viewport };
}

/** The last step of the selector, short: what a chip and the transcript show. */
function selectorTail(selector: string): string {
    const steps = selector.split(/\s*>\s*|\s+/).filter(Boolean);
    const tail = steps[steps.length - 1] ?? selector;
    return tail.length > 48 ? `${tail.slice(0, 45)}...` : tail;
}

/** The chip's and the transcript's short label: "Element: button.primary". */
export function pageElementLabel(element: Pick<PageElementInput, 'selector' | 'tag'>): string {
    const tail = selectorTail(element.selector);
    return `Element: ${tail.toLowerCase().startsWith(element.tag) ? tail : `${element.tag} ${tail}`}`;
}

/** The page's address without its origin's noise: path and query of a local page. */
export function pageElementPage(url: string): string {
    try {
        const parsed = new URL(url);
        return `${parsed.host}${parsed.pathname}${parsed.search}`;
    } catch {
        return url;
    }
}

/**
 * The text the agent receives for `elements`, in the order they were picked;
 * '' for none. Each names the page, the selector, the tag and attributes,
 * the text and the box; `screenshots` says which ones go with an image.
 */
export function pageElementsPrompt(elements: readonly PageElementInput[], screenshots: readonly boolean[] = []): string {
    if (elements.length === 0) {
        return '';
    }
    const lines = [
        elements.length === 1
            ? 'Element the person picked in the running page of this project (local preview; the selector matched it when it was picked):'
            : `Elements the person picked in the running page of this project (${elements.length}, local preview; each selector matched its element when it was picked):`,
    ];
    elements.forEach((element, index) => {
        lines.push('', `${index + 1}. ${codeSpan(`<${element.tag}>`)} at ${codeSpan(element.selector)}`);
        lines.push(`   Page: ${element.url}`);
        lines.push(element.text ? `   Text: "${element.text.replace(/"/g, '\\"')}"` : '   Text: (none)');
        if (element.attributes.length) {
            lines.push(`   Attributes: ${element.attributes.join('; ')}`);
        }
        const { x, y, width, height } = element.box;
        lines.push(`   Box: ${width}x${height} px at (${x}, ${y}) in a ${element.viewport.width}x${element.viewport.height} viewport`);
        if (screenshots[index]) {
            lines.push('   Screenshot: attached (the element as the page drew it)');
        }
    });
    return lines.join('\n');
}
