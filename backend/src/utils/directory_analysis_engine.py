#!/usr/bin/env python3
"""
Shared directory-analysis engine used by XR and LivePanel.
"""

from __future__ import annotations

import json
import os
import sys
from functools import partial
from typing import Callable, Iterable

from babia_path_utils import normalize_output_paths
from directory_scan_utils import (
    MAX_ANALYZED_FILES,
    filter_explicit_files_for_analysis,
    scan_directory_files_for_analysis,
)
from file_analysis_engine import build_file_snapshot
from file_metric_summary import build_file_metric_summary
from git_heat import normalize_heat, recent_commit_counts
from parallel_analysis import map_in_order
from progress_logger import emit_directory_progress, emit_file_limit

ProgressCallback = Callable[[int, int, str], None]


def collect_directory_targets(
    directory_path: str,
    recursive: bool = False,
    filtered_files: Iterable[str] | None = None,
    max_total_files: int = MAX_ANALYZED_FILES,
) -> list[str]:
    if filtered_files is not None:
        return filter_explicit_files_for_analysis(filtered_files, max_total_files=max_total_files)

    return scan_directory_files_for_analysis(
        directory_path,
        recursive=recursive,
        max_total_files=max_total_files,
        on_limit=emit_file_limit,
    )


def _file_entry(directory_path: str, file_path: str) -> dict[str, object]:
    """The row of one file. At module level: a worker process imports it by name."""
    relative_path = os.path.relpath(file_path, directory_path)
    return build_file_metric_summary(build_file_snapshot(file_path), file_path, relative_path)


def analyze_directory_entries(
    directory_path: str,
    recursive: bool = False,
    filtered_files: Iterable[str] | None = None,
    progress_callback: ProgressCallback | None = None,
) -> list[dict[str, object]]:
    files_to_analyze = collect_directory_targets(
        directory_path,
        recursive=recursive,
        filtered_files=filtered_files,
    )

    entries: list[dict[str, object]] = []
    total_files = len(files_to_analyze)
    results = map_in_order(partial(_file_entry, directory_path), files_to_analyze)

    for index, file_path in enumerate(files_to_analyze, start=1):
        if progress_callback:
            progress_callback(index, total_files, file_path)
        entries.append(next(results))

    add_file_heat(entries, files_to_analyze)
    return entries


def add_file_heat(entries: list[dict[str, object]], files: list[str]) -> None:
    """`recentCommits` and `heat` (0-1, against the hottest file here) on every entry (git_heat)."""
    counts = recent_commit_counts(files)
    commits = [counts.get(path, 0) for path in files]
    for entry, recent, heat in zip(entries, commits, normalize_heat(commits)):
        entry['recentCommits'] = recent
        entry['heat'] = heat


def run_directory_analysis(
    directory_path: str,
    recursive: bool,
    filtered_files: Iterable[str] | None,
    log_label: str,
) -> list[dict[str, object]]:
    """Analyse a directory with progress and normalise its paths, for a LivePanel or an XR scene."""
    print(json.dumps({'debug': f'{log_label}: Starting analysis for {directory_path} (deep={recursive})'}), file=sys.stderr)
    entries = analyze_directory_entries(
        directory_path,
        recursive=recursive,
        filtered_files=filtered_files,
        progress_callback=emit_directory_progress,
    )
    print(json.dumps({'debug': f'{log_label}: Generated {len(entries)} file records'}), file=sys.stderr)
    return normalize_output_paths(entries)
