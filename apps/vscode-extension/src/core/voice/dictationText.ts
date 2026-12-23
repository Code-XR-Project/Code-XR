import { SPEECH_PIECE_MAX_BYTES, float32ToPcm16, type SpeechLang } from './speechProtocol';

/**
 * #951: the text side of dictation, shared by the Code-XR IDE's chat composer
 * and the VS Code extension's Dictate Prompt: the language of the dictation,
 * where dictated text goes in a plain text field, and the base64 PCM chunks
 * of the speech protocol (the same in a page and in Node). Pure.
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Bytes to base64, the same in a page and in Node (no btoa, no Buffer). */
export function bytesToBase64(bytes: Uint8Array): string {
    let out = '';
    let index = 0;
    for (; index + 2 < bytes.length; index += 3) {
        const value = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
        out += BASE64_ALPHABET[value >> 18] + BASE64_ALPHABET[(value >> 12) & 63] + BASE64_ALPHABET[(value >> 6) & 63] + BASE64_ALPHABET[value & 63];
    }
    const rest = bytes.length - index;
    if (rest === 1) {
        const value = (bytes[index] ?? 0) << 16;
        out += `${BASE64_ALPHABET[value >> 18]}${BASE64_ALPHABET[(value >> 12) & 63]}==`;
    } else if (rest === 2) {
        const value = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8);
        out += `${BASE64_ALPHABET[value >> 18]}${BASE64_ALPHABET[(value >> 12) & 63]}${BASE64_ALPHABET[(value >> 6) & 63]}=`;
    }
    return out;
}

/** 16 kHz samples as the base64 PCM of `voice-stream` pieces (at most three seconds each). */
export function pcmPieces(samples: Float32Array): string[] {
    const bytes = float32ToPcm16(samples);
    const pieces: string[] = [];
    for (let at = 0; at < bytes.length; at += SPEECH_PIECE_MAX_BYTES) {
        pieces.push(bytesToBase64(bytes.subarray(at, at + SPEECH_PIECE_MAX_BYTES)));
    }
    return pieces;
}

export type DictationLanguageSetting = 'auto' | 'en' | 'es';

/** The dictation's language: the setting, or the interface's language when it says `auto`. */
export function dictationLanguage(setting: unknown, uiLocale: string): SpeechLang {
    if (setting === 'en' || setting === 'es') {
        return setting;
    }
    return /^es\b/i.test(uiLocale) ? 'es' : 'en';
}

/**
 * Puts `text` in place of the selection `start..end` of `value`, with a space
 * on each side where a word would otherwise touch it. Returns the new value
 * and where the caret goes (after the text).
 */
export function insertDictatedText(value: string, start: number, end: number, text: string): { value: string; caret: number } {
    const from = Math.max(0, Math.min(start, value.length));
    const to = Math.max(from, Math.min(end, value.length));
    const before = value.slice(0, from);
    const after = value.slice(to);
    const clean = text.trim();
    if (!clean) {
        return { value, caret: to };
    }
    const lead = before && !/\s$/u.test(before) ? ' ' : '';
    const trail = after && !/^[\s.,;:!?…)\]}]/u.test(after) ? ' ' : '';
    const inserted = `${lead}${clean}${trail}`;
    return { value: `${before}${inserted}${after}`, caret: before.length + lead.length + clean.length };
}
