"""The text of a source file, read once the same way by every analyzer.

Each analyzer used to open the file with rules of its own, so one Latin-1 byte
gave a file its functions but no classes and no comments, and a byte order mark
hid whatever its first line declares. Here a byte order mark chooses the
encoding (Windows tools save PowerShell and C# files as UTF-16) and never
reaches the text; without one the file is UTF-8 and bytes that are not are
left out, which keeps every line where it is.
"""

from __future__ import annotations

import codecs

_BYTE_ORDER_MARKS = (
    (codecs.BOM_UTF8, 'utf-8'),
    (codecs.BOM_UTF16_LE, 'utf-16-le'),
    (codecs.BOM_UTF16_BE, 'utf-16-be'),
)


def decode_source(data: bytes, errors: str = 'ignore') -> str:
    """`data` as text with `\\n` line ends, as Python's text mode gives them."""
    text = None
    for mark, encoding in _BYTE_ORDER_MARKS:
        if data.startswith(mark):
            text = data[len(mark):].decode(encoding, errors)
            break
    if text is None:
        text = data.decode('utf-8', errors)
    return text.replace('\r\n', '\n').replace('\r', '\n')


def read_source_text(file_path: str, errors: str = 'ignore') -> str:
    """The text of the file. Raises OSError when it cannot be read."""
    with open(file_path, 'rb') as file:
        return decode_source(file.read(), errors)


def source_lines(text: str) -> list[str]:
    """The lines as an editor numbers them: only a line break ends one.

    `str.splitlines` also breaks at form feeds and U+2028, which moves every
    line after them.
    """
    lines = text.split('\n')
    if lines[-1] == '':
        lines.pop()
    return lines
