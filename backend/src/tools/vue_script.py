"""The <script> block of a Vue single-file component, found once for every analyzer."""

from __future__ import annotations

import re

_SCRIPT_BLOCK = re.compile(r'<script(?P<attrs>[^>]*)>(?P<body>.*?)</script>', re.IGNORECASE | re.DOTALL)


def find_vue_script(content: str) -> re.Match[str] | None:
    """The first <script> block, with its `attrs` and its `body`."""
    return _SCRIPT_BLOCK.search(content)
