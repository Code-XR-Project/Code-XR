"""The namespaces that an MSBuild file opens for every file of a C# project: `<Using Include="Shop.Utils" />` of
Shop.csproj, or of a Directory.Build.props for all the projects below its folder."""

from __future__ import annotations

import os
import posixpath
import re

from project_texts import ProjectTexts

_USING = re.compile(r"<Using\s[^<>]*?\bInclude\s*=\s*[\"']([^\"'<>]+)[\"']")
_COMMENT = re.compile(r"<!--.*?-->", re.S)
_FOR_ALL_BELOW = {"directory.build.props", "directory.build.targets"}


class CSharpUsings:
    def __init__(self, texts: ProjectTexts, paths: list[str]):
        self._by_folder: dict[str, list[str]] = {}
        folders = {""}
        for path in paths:
            folder = posixpath.dirname(path)
            while folder not in folders:
                folders.add(folder)
                folder = posixpath.dirname(folder)
        for folder in sorted(folders):
            try:
                names = sorted(os.listdir(os.path.join(texts.root, folder)))
            except OSError:
                continue
            for name in names:
                if not name.lower().endswith(".csproj") and name.lower() not in _FOR_ALL_BELOW:
                    continue
                try:
                    text = _COMMENT.sub("", texts.read(posixpath.join(folder, name)))
                except OSError:
                    continue
                for included in _USING.findall(text):
                    self._by_folder.setdefault(folder, []).extend(filter(None, map(str.strip, included.split(";"))))

    def seen_by(self, path: str) -> list[str]:
        found: list[str] = []
        while path:
            path = posixpath.dirname(path)
            found.extend(self._by_folder.get(path, ()))
        return found
