/**
 * The encoding of a text file, the Node twin of src-tauri/src/text_encoding.rs.
 * Files are UTF-8; one that is not valid UTF-8 (an old source in Latin-1) is
 * read as Windows-1252, which gives every byte a character and gets it back on
 * save. Read as UTF-8, its accents became U+FFFD and saving destroyed them.
 */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
/**
 * The characters of the bytes 0x80 to 0x9F; the five bytes Windows-1252 leaves free keep their own number.
 * A table and not `TextDecoder('windows-1252')`, which some Node 24 releases decode as plain Latin-1.
 */
const WINDOWS_1252_HIGH = '\u20AC\u0081\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u008D\u017D\u008F\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u009D\u017E\u0178';

function isUtf8(bytes: Uint8Array): boolean {
    try {
        UTF8.decode(bytes);
        return true;
    } catch {
        return false;
    }
}

export function decodeText(bytes: Uint8Array): string {
    try {
        return UTF8.decode(bytes);
    } catch {
        return Buffer.from(bytes).toString('latin1').replace(/[\u0080-\u009f]/g, (char) => WINDOWS_1252_HIGH.charAt(char.charCodeAt(0) - 0x80));
    }
}

/**
 * `text` as the bytes to write over `existing` (the file's bytes now, null for
 * a new file): in the encoding it was read with. A text with a character that
 * Windows-1252 has not is written as UTF-8, so nothing typed is lost either.
 */
export function encodeTextLike(text: string, existing: Uint8Array | null): Buffer {
    if (existing && !isUtf8(existing)) {
        const encoded = Buffer.alloc(text.length);
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            const high = WINDOWS_1252_HIGH.indexOf(text.charAt(i));
            if (high < 0 && (code > 0xff || (code >= 0x80 && code < 0xa0))) {
                return Buffer.from(text, 'utf8');
            }
            encoded[i] = high < 0 ? code : 0x80 + high;
        }
        return encoded;
    }
    return Buffer.from(text, 'utf8');
}
