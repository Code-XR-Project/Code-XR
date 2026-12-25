//! The encoding of a text file, the Rust twin of src/main/workspace/textEncoding.ts.
//! Files are UTF-8; one that is not valid UTF-8 (an old source in Latin-1) is
//! read as Windows-1252, which gives every byte a character and gets it back on
//! save. Read as UTF-8, its accents became U+FFFD and saving destroyed them.

use std::borrow::Cow;

/// The characters of the bytes 0x80 to 0x9F; the five bytes Windows-1252 leaves
/// free keep their own number, as in the WHATWG table. Every other byte is its Latin-1 character.
const WINDOWS_1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{81}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}', '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}',
    '\u{8D}', '\u{017D}', '\u{8F}', '\u{90}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}', '\u{02DC}', '\u{2122}',
    '\u{0161}', '\u{203A}', '\u{0153}', '\u{9D}', '\u{017E}', '\u{0178}',
];

fn from_windows_1252(byte: u8) -> char {
    match byte {
        0x80..=0x9F => WINDOWS_1252_HIGH[usize::from(byte - 0x80)],
        _ => char::from(byte),
    }
}

fn to_windows_1252(character: char) -> Option<u8> {
    match u32::from(character) {
        code @ (0..=0x7F | 0xA0..=0xFF) => u8::try_from(code).ok(),
        _ => WINDOWS_1252_HIGH.iter().position(|high| *high == character).and_then(|index| u8::try_from(0x80 + index).ok()),
    }
}

pub fn decode_text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| error.as_bytes().iter().copied().map(from_windows_1252).collect())
}

/// `text` as the bytes to write over `existing` (the file's bytes now): in the encoding it was
/// read with. A text with a character that Windows-1252 has not is written as UTF-8, so nothing
/// typed is lost either.
pub fn encode_text_like<'a>(text: &'a str, existing: &[u8]) -> Cow<'a, [u8]> {
    if std::str::from_utf8(existing).is_err() {
        if let Some(encoded) = text.chars().map(to_windows_1252).collect::<Option<Vec<u8>>>() {
            return Cow::Owned(encoded);
        }
    }
    Cow::Borrowed(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_is_not_utf8_keeps_every_byte() {
        let all: Vec<u8> = (1..=255).collect();
        let text = decode_text(all.clone());
        assert_eq!(text.chars().count(), 255);
        assert_eq!(&*encode_text_like(&text, &all), all.as_slice());
        let latin = b"// a\xF1o \x80\n".to_vec();
        assert_eq!(decode_text(latin.clone()), "// a\u{F1}o \u{20AC}\n");
        assert_eq!(&*encode_text_like("// a\u{F1}os \u{20AC}\n", &latin), b"// a\xF1os \x80\n");
    }

    #[test]
    fn utf8_stays_utf8_and_so_does_a_character_windows_1252_has_not() {
        let text = "\u{FEFF}a\u{F1}o \u{65E5}";
        assert_eq!(decode_text(text.as_bytes().to_vec()), text);
        assert_eq!(&*encode_text_like("a\u{F1}o", text.as_bytes()), "a\u{F1}o".as_bytes());
        assert_eq!(&*encode_text_like("a\u{F1}o", b""), "a\u{F1}o".as_bytes());
        assert_eq!(&*encode_text_like("\u{F1}\u{65E5}", b"\xF1"), "\u{F1}\u{65E5}".as_bytes());
    }
}
