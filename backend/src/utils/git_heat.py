#!/usr/bin/env python3
"""
How "hot" a file or a function is, from git (epic #383, WG2).

Heat is recent change activity, normalised from 0 to 1 within one analysis:
the hottest file of a directory analysis, or the hottest function of a file
analysis, is 1. "Recent" is the HEAT_WINDOW_DAYS before the repository's last
commit (not before today), so an archived project still shows where its last
burst of work went. Changes not committed yet count as the hottest of all:
they are what is being written right now.

- Files: commits that touched the file in the window (one `git log` per
  repository: a submodule or a nested clone has a history and a window of its
  own), plus one when the working tree has uncommitted changes.
- Functions: lines of the function last changed in the window, from one
  `git blame` of the file (uncommitted lines included).

Every failure (no git, not a repository, an untracked file, a timeout, history
that a partial clone does not have on this computer) gives zeros: heat is extra
information and never fails an analysis.
"""

from __future__ import annotations

import os
import subprocess
from collections import Counter
from typing import Iterable, Sequence

HEAT_WINDOW_DAYS = 90
_GIT_TIMEOUT_SECONDS = 20
# Beyond this many paths the pathspec becomes the common folder: a long
# command line is refused on Windows (32 767 characters), which 200 long paths
# reach too.
_MAX_PATHSPEC_FILES = 200
_MAX_PATHSPEC_CHARACTERS = 24_000
# The same rules as `gitOfflineEnvironment.ts`, which says more about each one.
_GIT_ENVIRONMENT = {
    # This runs after every save: with its optional lock, `git status` made a
    # checkout or a commit of the person fail at that moment.
    'GIT_OPTIONAL_LOCKS': '0',
    # A partial clone downloads the objects it lacks when they are read, and
    # nobody was asked. Git before 2.44 only obeys the second one.
    'GIT_NO_LAZY_FETCH': '1',
    'GIT_ALLOW_PROTOCOL': 'codexr-offline',
    'GIT_TERMINAL_PROMPT': '0',
    'GCM_INTERACTIVE': 'never',
}


def _git(args: Sequence[str], cwd: str) -> str | None:
    try:
        completed = subprocess.run(
            # Literal: `:name.py` or `[id].tsx` is a file name here, not a pattern.
            ['git', '--literal-pathspecs', *args],
            cwd=cwd,
            env={**os.environ, **_GIT_ENVIRONMENT},
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=_GIT_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return completed.stdout if completed.returncode == 0 else None


def _same_path_key(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def repository_root(path: str) -> str | None:
    folder = path if os.path.isdir(path) else os.path.dirname(path) or '.'
    if not os.path.isdir(folder):
        return None
    output = _git(['rev-parse', '--show-toplevel'], folder)
    # Only git's own line end: a folder may end in a space.
    root = output.rstrip('\r\n') if output else ''
    return root or None


def window_start(root: str) -> int | None:
    """Unix time of the window's start: HEAT_WINDOW_DAYS before the last commit."""
    output = _git(['log', '-1', '--format=%ct'], root)
    try:
        return int(output.strip()) - HEAT_WINDOW_DAYS * 86400 if output else None
    except ValueError:
        return None


def normalize_heat(values: Sequence[float]) -> list[float]:
    """Each value over the largest, rounded to 3 decimals; all zeros when none is positive."""
    peak = max((value for value in values if value > 0), default=0)
    if peak <= 0:
        return [0.0 for _ in values]
    return [round(max(value, 0) / peak, 3) for value in values]


def _pathspec(root: str, files: Sequence[str]) -> list[str]:
    if len(files) <= _MAX_PATHSPEC_FILES:
        relative = [os.path.relpath(path, root) for path in files]
        if sum(len(path) + 3 for path in relative) <= _MAX_PATHSPEC_CHARACTERS:     # quotes and a space
            return relative
    common = os.path.commonpath([os.path.dirname(os.path.realpath(path)) for path in files])
    return [os.path.relpath(common, root)]


def _nearest_git_folder(folder: str, known: dict[str, str]) -> str:
    """The closest folder at or above `folder` that holds a `.git`, '' when there is none."""
    visited = []
    while folder not in known:
        visited.append(folder)
        parent = os.path.dirname(folder)
        if os.path.exists(os.path.join(folder, '.git')) or parent == folder:
            known[folder] = folder if parent != folder else ''
            break
        folder = parent
    for item in visited:
        known[item] = known[folder]
    return known[folder]


def _files_by_repository(real_paths: Iterable[str]) -> dict[str, list[str]]:
    """Repository root -> its files. Git is asked once per `.git`, not once per file."""
    known: dict[str, str] = {}
    groups: dict[str, list[str]] = {}
    for path in real_paths:
        groups.setdefault(_nearest_git_folder(os.path.dirname(path), known), []).append(path)
    repositories: dict[str, list[str]] = {}
    for folder, files in groups.items():
        root = repository_root(folder or files[0])
        if root:
            repositories.setdefault(os.path.realpath(root), []).extend(files)
    return repositories


def _recent_changes(root: str, files: Sequence[str]) -> Counter[str]:
    """Path key -> commits in the window of this repository, plus one when it is changed now."""
    found: Counter[str] = Counter()
    since = window_start(root)
    if since is None:
        return found
    pathspec = _pathspec(root, files)
    # `-z`: without it git quotes a name with an accent or a quote (core.quotePath).
    log = _git(['log', '-z', f'--since=@{since}', '--format=', '--name-only', '--no-renames', '--', *pathspec], root)
    for name in (log or '').split('\0'):
        if name.strip():
            found[_same_path_key(os.path.join(root, name.lstrip('\n')))] += 1

    status = _git(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames', '--', *pathspec], root)
    for record in (status or '').split('\0'):
        if len(record) > 3 and record[:2].strip():
            found[_same_path_key(os.path.join(root, record[3:]))] += 1
    return found


def recent_commit_counts(files: Iterable[str]) -> dict[str, int]:
    """Commits in the window per file (keyed by the paths as given); missing files count 0."""
    real_paths = {path: os.path.realpath(path) for path in files if path}
    found: Counter[str] = Counter()
    for root, members in _files_by_repository(dict.fromkeys(real_paths.values())).items():
        found.update(_recent_changes(root, members))
    return {path: found[os.path.normcase(real)] for path, real in real_paths.items()}


def _blame_line_times(file_path: str, root: str) -> dict[int, int]:
    """Final line number -> committer time of the commit that last changed it."""
    output = _git(['blame', '--line-porcelain', '--', os.path.relpath(os.path.realpath(file_path), root)], root)
    times: dict[int, int] = {}
    line_number = 0
    for line in (output or '').splitlines():
        parts = line.split(' ')
        if len(parts) >= 3 and len(parts[0]) == 40 and all(c in '0123456789abcdef' for c in parts[0]):
            try:
                line_number = int(parts[2])
            except ValueError:
                line_number = 0
        elif line.startswith('committer-time ') and line_number:
            try:
                times[line_number] = int(line.split(' ', 1)[1])
            except ValueError:
                pass
    return times


def recent_function_lines(file_path: str, spans: Sequence[tuple[int, int]]) -> list[int]:
    """Per (lineStart, lineEnd) span, how many of its lines were last changed in the window."""
    zeros = [0 for _ in spans]
    root = repository_root(file_path)
    since = window_start(root) if root else None
    if not root or since is None or not spans:
        return zeros
    times = _blame_line_times(file_path, os.path.realpath(root))
    if not times:
        return zeros
    result = []
    for start, end in spans:
        lo, hi = int(start or 0), int(end or 0)
        result.append(sum(1 for line in range(lo, hi + 1) if times.get(line, 0) >= since) if lo > 0 and hi >= lo else 0)
    return result
