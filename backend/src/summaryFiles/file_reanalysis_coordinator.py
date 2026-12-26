#!/usr/bin/env python3
"""
File Re-analysis Coordinator.

Generates canonical per-file summary entries for directory incremental updates.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

UTILS_DIR = Path(__file__).resolve().parent.parent / 'utils'
if str(UTILS_DIR) not in sys.path:
    sys.path.insert(0, str(UTILS_DIR))

from babia_path_utils import normalize_output_paths
from directory_analysis_engine import add_file_heat
from file_analysis_engine import build_file_snapshot
from file_metric_summary import build_file_metric_summary
from parallel_analysis import map_in_order


def analyze_file_summary(file_path: str, relative_path: str | None = None) -> dict[str, Any]:
    return analyze_multiple_files([file_path], [relative_path] if relative_path else None)[0]


def _file_entry(item: tuple[str, str | None]) -> dict[str, Any]:
    """The row of one file and its relative path. At module level: a worker process imports it by name."""
    file_path, relative_path = item
    return build_file_metric_summary(build_file_snapshot(file_path), file_path, relative_path)


def analyze_multiple_files(file_paths: list[str], relative_paths: list[str] | None = None) -> list[dict[str, Any]]:
    if relative_paths and len(relative_paths) != len(file_paths):
        raise ValueError('relative_paths length must match file_paths length')

    entries = list(map_in_order(_file_entry, list(zip(file_paths, relative_paths or [None] * len(file_paths)))))

    # As the full analysis does (#1233): without `recentCommits` a saved file
    # lost its heat. One git log for all of them; the host scales `heat` again
    # against the files that did not change.
    add_file_heat(entries, file_paths)
    return normalize_output_paths(entries)


def main():
    if len(sys.argv) < 2:
        print('Usage: python file_reanalysis_coordinator.py <file_path>', file=sys.stderr)
        print('   or: python file_reanalysis_coordinator.py <file1> <file2> ... [--relative-paths path1 path2 ...]', file=sys.stderr)
        print('   or: python file_reanalysis_coordinator.py --files-from-stdin < files.json', file=sys.stderr)
        sys.exit(1)

    args = sys.argv[1:]
    relative_paths = None
    if args == ['--files-from-stdin']:
        # More paths than a command line can hold (32 767 characters on Windows).
        args = json.load(sys.stdin.buffer)

    if '--relative-paths' in args:
        rel_index = args.index('--relative-paths')
        file_paths = args[:rel_index]
        relative_paths = args[rel_index + 1:]
        if len(relative_paths) != len(file_paths):
            print(json.dumps({'error': 'Number of relative paths must match number of file paths'}), file=sys.stderr)
            sys.exit(1)
    else:
        file_paths = args

    # A file deleted since the host asked (a save by rename, a git checkout) must
    # not cost the others their numbers. It keeps its place in the answer, with
    # status 'error' and zeros as in the full analysis: the host pairs by index.
    missing = [file_path for file_path in file_paths if not os.path.isfile(file_path)]
    for file_path in missing:
        print(json.dumps({'error': f'File not found: {file_path}'}), file=sys.stderr)
    if len(missing) == len(file_paths):
        sys.exit(1)

    try:
        if len(file_paths) == 1 and relative_paths is None:
            result = analyze_file_summary(file_paths[0])
        else:
            result = analyze_multiple_files(file_paths, relative_paths)

        print('=== JSON_START ===')
        print(json.dumps(result, indent=2))
        print('=== JSON_END ===')
    except Exception as error:
        print(json.dumps({'error': f'File re-analysis failed: {error!s}'}), file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
