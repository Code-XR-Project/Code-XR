/**
 * #481/#482: how IPC values cross JSON between the Tauri bridge, the Rust
 * core and the Node sidecar. Electron's IPC uses the structured clone
 * algorithm, JSON does not, so two values are marked:
 *
 * - bytes (Uint8Array, ArrayBuffer, Node's Buffer) become `{ "$bytes": <base64> }`;
 * - an `undefined` argument becomes `{ "$undefined": true }` (trailing ones
 *   are dropped instead, which a handler cannot tell apart).
 *
 * Dependency-free: the page and Node both run it. Node passes its own,
 * faster base64 functions.
 */

export const BYTES_KEY = '$bytes';
export const UNDEFINED_KEY = '$undefined';

export interface Base64 {
    encode(bytes: Uint8Array): string;
    decode(text: string): Uint8Array;
}

/** btoa/atob, available in the page and in Node. */
export const WEB_BASE64: Base64 = {
    encode(bytes) {
        let binary = '';
        const CHUNK = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += CHUNK) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
        }
        return btoa(binary);
    },
    decode(text) {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

/** Marks bytes and `undefined`, recursively, for JSON. */
export function encodeValue(value: unknown, base64: Base64 = WEB_BASE64): unknown {
    if (value === undefined) {
        return { [UNDEFINED_KEY]: true };
    }
    if (value instanceof Uint8Array) {
        return { [BYTES_KEY]: base64.encode(value) };
    }
    if (value instanceof ArrayBuffer) {
        return { [BYTES_KEY]: base64.encode(new Uint8Array(value)) };
    }
    if (Array.isArray(value)) {
        return value.map((entry: unknown) => encodeValue(entry, base64));
    }
    if (isPlainRecord(value)) {
        if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
            return value;
        }
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            // An undefined property is left out, as JSON.stringify would.
            if (entry !== undefined) {
                out[key] = encodeValue(entry, base64);
            }
        }
        return out;
    }
    return value;
}

/** Turns the marks of `encodeValue` back into values. */
export function decodeValue(value: unknown, base64: Base64 = WEB_BASE64): unknown {
    if (Array.isArray(value)) {
        return value.map((entry: unknown) => decodeValue(entry, base64));
    }
    if (isPlainRecord(value)) {
        const keys = Object.keys(value);
        if (keys.length === 1 && keys[0] === BYTES_KEY && typeof value[BYTES_KEY] === 'string') {
            return base64.decode(value[BYTES_KEY]);
        }
        if (keys.length === 1 && keys[0] === UNDEFINED_KEY && value[UNDEFINED_KEY] === true) {
            return undefined;
        }
        const out: Record<string, unknown> = {};
        for (const key of keys) {
            out[key] = decodeValue(value[key], base64);
        }
        return out;
    }
    return value;
}

/** Arguments of a call: trailing `undefined`s dropped, the rest encoded. */
export function encodeArgs(args: readonly unknown[], base64: Base64 = WEB_BASE64): unknown[] {
    let length = args.length;
    while (length > 0 && args[length - 1] === undefined) {
        length -= 1;
    }
    return args.slice(0, length).map((arg) => encodeValue(arg, base64));
}
