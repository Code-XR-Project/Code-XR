"""The text of a project's files while its graph is made. What a file declares decides the links of others, so all must be
the texts that the graph knows, and not one that a rebase or a `git stash` takes away and brings back the same."""

from __future__ import annotations

import hashlib
import os
from typing import Mapping

from source_text import read_source_text     # in tools/, which the engine puts on the path


def text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


_UNREAD = text_hash("")     # what the graph knows of a file that nobody may read: there is no text to wait for


class ProjectTexts:
    def __init__(self, root: str, known: Mapping[str, str] | None = None):
        self.root = root
        self._known = known or {}       # relative path -> the hash of its text
        self.others: set[str] = set()   # the files read here with another text, or not there

    def read(self, path: str) -> str:
        """The text of a file, by its path from the root. Raises OSError when it cannot be read."""
        try:
            text = read_source_text(os.path.join(self.root, path), "replace")
        except OSError:
            if self._known.get(path, _UNREAD) != _UNREAD:
                self.others.add(path)
            raise
        if path in self._known and text_hash(text) != self._known[path]:
            self.others.add(path)
        return text

    def are_back(self) -> bool:
        """Whether each of the others has its known text again."""
        for path in self.others:
            try:
                if text_hash(read_source_text(os.path.join(self.root, path), "replace")) != self._known[path]:
                    return False
            except OSError:
                return False
        return True
