#!/usr/bin/env python3
"""
One result per file, in order, from several Python processes.

Measuring a file is pure computation, so a big project takes as many times
less as there are processor cores to share it. A small one does not pay for
starting them and is measured here.

A worker never outlives the analysis: the host cancels one by killing this
process, which cannot tell its workers, so each worker watches it and leaves
when it is gone. Without a way to watch it (Python 3.7), or where processes
cannot be started, everything is measured in this process, as before.
"""

from __future__ import annotations

import os
import sys
import threading
from concurrent.futures import ProcessPoolExecutor
from typing import Callable, Iterator, Sequence, TypeVar

Item = TypeVar('Item')
Result = TypeVar('Result')

# Below this, starting the processes costs more than it saves (Windows and macOS start each from zero).
MIN_ITEMS = 150
MAX_WORKERS = 6
_CHUNK = 8


def worker_count(items: int) -> int:
    """How many processes to use: one core is left for the editor and the rest of the machine."""
    if items < MIN_ITEMS or sys.version_info < (3, 8):
        return 1
    try:
        cores = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        cores = os.cpu_count() or 1
    return max(1, min(MAX_WORKERS, cores - 1))


def _leave_with_parent() -> None:
    import multiprocessing

    parent = multiprocessing.parent_process()
    if parent is None:
        return

    def watch() -> None:
        parent.join()
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()


def map_in_order(function: Callable[[Item], Result], items: Sequence[Item]) -> Iterator[Result]:
    """``function`` of every item, in order. ``function`` and the items must be picklable."""
    done = 0
    workers = worker_count(len(items))
    if workers > 1:
        # BrokenProcessPool (a worker was killed, for example without memory) is a RuntimeError;
        # OSError and ImportError are systems without the semaphores the pool needs.
        try:
            with ProcessPoolExecutor(max_workers=workers, initializer=_leave_with_parent) as pool:
                for result in pool.map(function, items, chunksize=_CHUNK):
                    done += 1
                    yield result
            return
        except (OSError, ImportError, RuntimeError):
            pass
    for item in items[done:]:
        yield function(item)
