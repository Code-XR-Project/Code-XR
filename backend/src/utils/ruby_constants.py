"""The file that defines a constant of Ruby, as Ruby looks for it: `User` inside of `module Search` is Search::User if
there is one, and everywhere else the User of the models."""

from __future__ import annotations

import os
import posixpath
import re
from collections import defaultdict

from project_texts import ProjectTexts

# Of Ruby itself: `String.new` is not of the file that adds a method to String.
_OF_RUBY = set(
    "Array Base64 BasicObject BigDecimal CSV Class Comparable Complex Data Date DateTime Digest Dir ENV ERB Encoding Enumerator Etc Exception "
    "FalseClass Fiber FileUtils File Float GC Hash IO IPAddr Integer JSON Kernel Logger Marshal Math Method Module Mutex NilClass Numeric "
    "Object ObjectSpace Open3 OpenSSL OpenStruct Pathname Process Proc Queue Ractor Random Range Rational Regexp SecureRandom Set Shellwords "
    "Signal StandardError String StringIO StringScanner Struct Symbol TCPSocket Tempfile Thread Time TrueClass URI YAML Zlib".split())
# What the gems that most projects have call themselves: `Rails.root` is not of a `Dotenv::Rails` of the project, nor
# `I18n.t` of a `Redmine::I18n`.
_OF_GEMS = _OF_RUBY | set(
    "ActionCable ActionController ActionDispatch ActionMailer ActionText ActionView ActiveJob ActiveModel ActiveRecord ActiveStorage "
    "ActiveSupport Arel Aws Benchmark Bundler Capybara Devise FactoryBot Faker Faraday Gem GraphQL HTTParty Haml I18n Liquid Mail Minitest "
    "Money Monitor Net Nokogiri OmniAuth Puma RSpec Rack Rails Rake Redis RestClient Sentry Sequel Sidekiq Sinatra Slim Socket Stripe Thor "
    "Timeout Warden WebMock Zeitwerk".split())
_INITIALIZERS = "config/initializers/"
_GEM = re.compile(r"""(?m)^(?:    ([\w.-]+) \(|[ \t]*gem[ \t(]+['"]([\w.-]+)['"])""")     # of a Gemfile.lock, and of a Gemfile
_OPENS = re.compile(r"(?m)^([ \t]*)(class|module)[ \t]+((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*)([^\n]*)")
_CONSTANT = re.compile(r"\b[A-Z]\w*")
_CLOSED = re.compile(r";[ \t]*end\b")
_FIRST_INSIDE = re.compile(r"\n([ \t]*)(?=[^\s#])")


def _is_only_around_others(text: str, blanks: str, start: int) -> bool:
    """Whether the module opened before `start` has nothing but classes and modules in it."""
    first = _FIRST_INSIDE.search(text, start)
    if not first or len(first.group(1).expandtabs(2)) <= len(blanks.expandtabs(2)):
        return False
    end = re.compile(rf"(?m)^{blanks}end\b").search(text, start)
    own = re.compile(rf"(?m)^{first.group(1)}(?!\s|#|end\b|module\b|class[ \t]+(?!<<))")
    return not own.search(text, start, end.start() if end else len(text))


def _constants(text: str) -> dict[tuple[str, ...], bool]:
    """The whole names of the classes and modules of a file, which its indentation tells, and whether it defines each: `module
    Rails` just around the helpers of the console does not define what `Rails.env` is of."""
    found: dict[tuple[str, ...], bool] = {}
    around: list[tuple[int, tuple[str, ...]]] = []
    for opened in _OPENS.finditer(text):
        blanks, kind, name, rest = opened.groups()
        depth = len(blanks.expandtabs(2))
        while around and around[-1][0] >= depth:
            around.pop()
        whole = (*(() if name.startswith("::") or not around else around[-1][1]), *filter(None, name.split("::")))
        is_closed = bool(_CLOSED.search(rest))
        found[whole] = found.get(whole, False) or kind == "class" or is_closed or not _is_only_around_others(text, blanks, opened.end())
        if not is_closed:
            around.append((depth, whole))
    return found


def _is_called(path: str, whole: tuple[str, ...]) -> int:
    """How many of the last names of the constant the path has: 2 of `search/user.rb` for Search::User."""
    parts = [re.sub(r"[_-]", "", part).lower() for part in posixpath.splitext(path)[0].split("/")]
    count = 0
    for part, name in zip(reversed(parts), reversed(whole)):
        if part != name.lower():
            break
        count += 1
    return count


def _gems(folder: str) -> set[str]:
    """The names of the gems of an application, together and in small letters; none if it does not say them."""
    for name in ("Gemfile.lock", "Gemfile"):
        try:
            with open(os.path.join(folder, name), encoding="utf-8", errors="ignore") as file:
                found = {locked or asked for locked, asked in _GEM.findall(file.read(1_000_000))}
        except OSError:
            continue
        found.update(("i18n", "activerecord", "activesupport", "actionpack") if "rails" in found else ())
        return {re.sub(r"[_-]", "", part).lower() for gem in found for part in (gem, re.split(r"[_-]", gem)[0])}
    return set()


class RubyConstants:
    def __init__(self, texts: ProjectTexts, paths: list[str]):
        self._files: dict[tuple[str, ...], list[str]] = defaultdict(list)
        self._scopes: dict[str, list[tuple[str, ...]]] = {}     # file -> the modules around its code, the innermost first
        self._by_last: dict[str, list[tuple[str, ...]]] = defaultdict(list)
        self._words: dict[str, set[str]] = {}
        self._defined: set[tuple[str, ...]] = set()
        self._root = texts.root
        self._chosen: dict[tuple[str, ...], list[str]] = {}     # `module Spree` is in 3,500 files, and each one asks for it
        self._gems: dict[str, set[str]] = {}     # folder of an application -> its gems
        for path in paths:
            try:
                text = texts.read(path)
            except OSError:
                continue
            names = _constants(text)
            self._words[path] = set(_CONSTANT.findall(text))
            for name, is_defined in names.items():
                self._files[name].append(path)
                if is_defined:
                    self._defined.add(name)
            self._scopes[path] = sorted(names, key=lambda name: (-len(name), name))

        for name in self._files:
            self._by_last[name[-1]].append(name)

    def files_of(self, name: str, importer: str) -> list[str]:
        """The files that define the constant `name` as `importer` sees it, or LineItem for a variable `line_item`."""
        is_variable = name[0].islower()
        if is_variable:
            name = "".join(part[:1].upper() + part[1:] for part in name.split("_"))
        wanted = tuple(filter(None, name.split("::")))
        for scope in (*(() if name.startswith("::") else self._scopes.get(importer, ())), ()):
            if (*scope, *wanted) in self._files:
                return [] if not scope and len(wanted) == 1 and wanted[0] in _OF_RUBY else self._files_with((*scope, *wanted))
        # The only Site there is: `Site.new` where Jekyll is included, and a variable `site` if the file names Jekyll.
        words = self._words.get(importer, set())
        inside = [whole for whole in self._by_last.get(wanted[-1], ())
                  if whole[-len(wanted):] == wanted and (not is_variable or words.issuperset(whole[:-1]))]
        return self._files_with(inside[0]) if len(inside) == 1 and wanted[0] not in _OF_GEMS else []

    def _files_with(self, whole: tuple[str, ...]) -> list[str]:
        if whole not in self._chosen:
            self._chosen[whole] = self._choose(whole)
        return self._chosen[whole]

    def _choose(self, whole: tuple[str, ...]) -> list[str]:
        """A module is opened again in each file that puts something in it: it is of the file with its name, or of the
        only one that has it, if that one defines it."""
        files = [path for path in self._files[whole] if not self._is_patch(path, whole)]
        if not files:
            return []
        most = max(_is_called(path, whole) for path in files)
        return [path for path in files if _is_called(path, whole) == most] if most or len(files) == 1 and whole in self._defined else []

    def _is_patch(self, path: str, whole: tuple[str, ...]) -> bool:
        """`class Delayed::Job` in config/initializers/delayed_job.rb adds something to the one of a gem."""
        folder, is_initializer, _name = path.rpartition(_INITIALIZERS)
        if not is_initializer:
            return False
        if folder not in self._gems:
            self._gems[folder] = _gems(os.path.join(self._root, folder))
        return whole[0].lower() in self._gems[folder]
