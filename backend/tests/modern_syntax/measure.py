"""What the tests of this folder ask the analyzer: the functions of a source text."""

import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[2]
for extra in ('src', 'src/utils', 'src/tools'):
    path = str(BACKEND_ROOT / extra)
    if path not in sys.path:
        sys.path.insert(0, path)

from code_metrics import analyze_source, language_for_extension  # noqa: E402


def measure(extension, source):
    """The functions of `source`, as the analyzer reports them."""
    functions, _ = analyze_source(source, language_for_extension(extension))
    return functions


def parameter_count(function):
    return function.to_record()['parameter_count']


def names(extension, source):
    return [f.name for f in measure(extension, source)]


def spans(extension, source):
    """[(name without its class, first line, last line)]"""
    return [(f.name.split('::')[-1], f.start_line, f.end_line) for f in measure(extension, source)]
