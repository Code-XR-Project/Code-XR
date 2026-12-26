import sys
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[3]
UTILS = ROOT / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

import dependency_analysis_engine
import project_texts
from dependency_analysis_engine import analyze_dependencies, analyze_file_dependencies
from metric_language_contract import get_metric_language_names
from source_text import read_source_text


class DependencyAnalysisTests(unittest.TestCase):
    def setUp(self):
        self.fixture = ROOT / "backend" / "tests" / "fixtures" / "dependency-languages"

    def test_fixture_covers_every_metric_language(self):
        result = analyze_dependencies(str(self.fixture), recursive=True)
        languages = {
            node.get("language")
            for node in result["nodes"]
            if node.get("kind") == "file"
        }
        self.assertEqual(set(get_metric_language_names()), languages)

    def test_dataset_has_resolved_and_external_relations(self):
        result = analyze_dependencies(str(self.fixture), recursive=True)
        node_ids = {node["id"] for node in result["nodes"]}
        self.assertTrue(result["edges"])
        self.assertTrue(all(edge["source"] in node_ids for edge in result["edges"]))
        self.assertTrue(all(edge["target"] in node_ids for edge in result["edges"]))
        self.assertTrue(any(not node["external"] for node in result["nodes"]))
        self.assertTrue(any(node["external"] for node in result["nodes"]))

    def test_metrics_and_capabilities_are_explicit(self):
        result = analyze_dependencies(str(self.fixture), recursive=True)
        self.assertEqual(set(get_metric_language_names()), set(result["capabilities"]))
        for node in result["nodes"]:
            self.assertIn("fanIn", node["metrics"])
            self.assertIn("fanOut", node["metrics"])
            self.assertIn("cycleSize", node["metrics"])
        for language in result["capabilities"].values():
            self.assertEqual(
                {"import", "include", "require", "inheritance", "implementation", "call", "contains"},
                set(language),
            )

    def test_file_dependencies_include_symbols_containment_and_calls(self):
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary)
            target = project / "sample.py"
            target.write_text(
                "class Worker:\n"
                "    def run(self):\n"
                "        return helper()\n\n"
                "def helper():\n"
                "    return 1\n",
                encoding="utf-8",
            )
            result = analyze_file_dependencies(str(target), project_root=str(project))
            symbol_kinds = {
                node.get("symbolKind")
                for node in result["nodes"]
                if node.get("kind") == "symbol"
            }
            self.assertTrue(
                {"module", "class", "method", "function"}.issubset(symbol_kinds),
                f"Unexpected symbol kinds: {sorted(str(kind) for kind in symbol_kinds)}",
            )
            self.assertTrue(any(edge["kind"] == "contains" for edge in result["edges"]))
            self.assertTrue(any(edge["kind"] == "call" for edge in result["edges"]))
            self.assertFalse(any(node.get("label") == "def" for node in result["nodes"]))

    def test_private_cache_is_hash_based_and_drops_stale_entries(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache_path = Path(temporary) / "dependency-cache.json"
            first = analyze_dependencies(
                str(self.fixture),
                recursive=True,
                cache_path=str(cache_path),
            )
            first_cache = json.loads(cache_path.read_text(encoding="utf-8"))
            second = analyze_dependencies(
                str(self.fixture),
                recursive=True,
                cache_path=str(cache_path),
            )
            second_cache = json.loads(cache_path.read_text(encoding="utf-8"))
            self.assertEqual(first["edges"], second["edges"])
            self.assertEqual(first_cache, second_cache)
            self.assertTrue(all(entry["hash"] for entry in second_cache["files"].values()))

    def test_incremental_refresh_reads_only_added_or_changed_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary) / "project"
            project.mkdir()
            changed = project / "changed.py"
            unchanged = project / "unchanged.py"
            removed = project / "removed.py"
            changed.write_text("import unchanged\n", encoding="utf-8")
            unchanged.write_text("VALUE = 1\n", encoding="utf-8")
            removed.write_text("VALUE = 2\n", encoding="utf-8")
            cache_path = Path(temporary) / "dependency-cache.json"
            request_path = Path(temporary) / "refresh.json"
            analyze_dependencies(str(project), recursive=True, cache_path=str(cache_path))

            changed.write_text("import added\n", encoding="utf-8")
            added = project / "added.py"
            added.write_text("VALUE = 3\n", encoding="utf-8")
            removed.unlink()
            request_path.write_text(json.dumps({
                "sourceRevision": 2,
                "forceFullScan": False,
                "changedFiles": [str(changed)],
                "addedFiles": [str(added)],
                "removedFiles": [str(removed)],
            }), encoding="utf-8")

            original_read = dependency_analysis_engine._read_text
            with mock.patch.object(
                dependency_analysis_engine,
                "_read_text",
                wraps=original_read,
            ) as read_text:
                result = analyze_dependencies(
                    str(project),
                    recursive=True,
                    cache_path=str(cache_path),
                    refresh_request_path=str(request_path),
                )

            read_paths = {Path(call.args[0]).name for call in read_text.call_args_list}
            self.assertEqual({"changed.py", "added.py"}, read_paths)
            relative_paths = {
                node.get("relativePath")
                for node in result["nodes"]
                if node.get("kind") == "file"
            }
            self.assertEqual({"changed.py", "unchanged.py", "added.py"}, relative_paths)

    def test_a_file_that_is_away_for_a_moment_stays_in_the_graph(self):
        # A rebase takes the files of the branch away and brings them back the
        # same: nobody says that they changed, so no later refresh found them.
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary) / "project"
            project.mkdir()
            texts = {"main.py": "import mine\nimport other\n", "mine.py": "import other\n", "other.py": "VALUE = 1\n"}
            for name, text in texts.items():
                (project / name).write_text(text, encoding="utf-8")
            cache_path, request_path = Path(temporary) / "cache.json", Path(temporary) / "refresh.json"

            def refresh(**changes):
                request_path.write_text(json.dumps({"sourceRevision": 1, "forceFullScan": False, **changes}), encoding="utf-8")
                result = analyze_dependencies(
                    str(project), recursive=True, cache_path=str(cache_path), refresh_request_path=str(request_path))
                return [node["relativePath"] for node in result["nodes"] if node["kind"] == "file"], len(result["edges"])

            analyze_dependencies(str(project), recursive=True, cache_path=str(cache_path))
            (project / "mine.py").unlink()
            self.assertEqual((["main.py", "mine.py", "other.py"], 3), refresh(changedFiles=[str(project / "main.py")]))
            # One that changed, or is new, and was away when its turn came is read by the next run.
            with mock.patch.object(dependency_analysis_engine, "AWAY_SECONDS", 0.0):
                refresh(changedFiles=[str(project / "mine.py")], addedFiles=[str(project / "new.py")])
            (project / "mine.py").write_text("VALUE = 2\n", encoding="utf-8")
            (project / "new.py").write_text("import mine\n", encoding="utf-8")
            self.assertEqual((["main.py", "mine.py", "new.py", "other.py"], 3), refresh())
            # One that comes back during the run is in that one.
            (project / "new.py").unlink()
            back = threading.Timer(0.3, (project / "new.py").write_text, ["import mine\nimport other\n"])
            back.start()
            self.assertEqual((["main.py", "mine.py", "new.py", "other.py"], 4), refresh(changedFiles=[str(project / "new.py")]))
            back.join()
            # And one that is said to be gone is gone.
            (project / "mine.py").unlink()
            self.assertNotIn("mine.py", refresh(removedFiles=[str(project / "mine.py")])[0])

    def test_a_type_whose_file_is_away_for_a_moment_keeps_its_links(self):
        # A `git stash` and `pop` during the graph of another save. Nobody says that Contracts.kt changed, as it did not.
        for name, contracts, cart in (
            ("Contracts.kt", "package shop\ninterface Store\n", "package shop\nclass Cart : Store\n"),
            ("Contracts.swift", "protocol Store {}\n", "class Cart: Store {}\n"),
            ("Contracts.php", "<?php\nnamespace Shop;\ninterface Store {}\n", "<?php\nnamespace Shop;\nclass Cart implements Store {}\n"),
        ):
            for meanwhile in (None, "\n"):
                with self.subTest(name=name, meanwhile=meanwhile), tempfile.TemporaryDirectory() as temporary:
                    project = Path(temporary) / "project"
                    project.mkdir()
                    other = project / f"Other{Path(name).suffix}"
                    (project / name).write_text(contracts, encoding="utf-8")
                    (project / f"Cart{Path(name).suffix}").write_text(cart, encoding="utf-8")
                    other.write_text("\n", encoding="utf-8")
                    cache_path, request_path = Path(temporary) / "cache.json", Path(temporary) / "refresh.json"
                    analyze_dependencies(str(project), recursive=True, cache_path=str(cache_path))
                    request_path.write_text(json.dumps({"changedFiles": [str(other)]}), encoding="utf-8")
                    (project / name).unlink()
                    if meanwhile:
                        (project / name).write_text(meanwhile, encoding="utf-8")
                    back = threading.Timer(0.3, (project / name).write_text, [contracts])
                    back.start()
                    result = analyze_dependencies(
                        str(project), recursive=True, cache_path=str(cache_path), refresh_request_path=str(request_path))
                    back.join()
                    self.assertEqual([edge["target"] for edge in result["edges"]],
                                     [node["id"] for node in result["nodes"] if node["label"] == name])

    def test_a_file_that_nobody_may_read_is_not_waited_for(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in (("Base.kt", "package shop\nopen class Base\n"), ("Cart.kt", "package shop\nclass Cart : Base()\n"),
                               ("Keys.kt", "package shop\nclass Keys\n")):
                Path(folder, name).write_text(text, encoding="utf-8")

            def read(file_path, errors="strict"):
                if file_path.endswith("Keys.kt"):
                    raise PermissionError("Permission denied")
                return read_source_text(file_path, errors)

            with mock.patch.object(dependency_analysis_engine, "read_source_text", read), \
                    mock.patch.object(project_texts, "read_source_text", read), \
                    mock.patch.object(dependency_analysis_engine, "_wait_for_texts") as wait:
                result = analyze_dependencies(folder, recursive=True)
            self.assertEqual(1, sum(edge["kind"] == "inheritance" for edge in result["edges"]))
            wait.assert_not_called()

    def test_a_file_locked_for_a_moment_is_read_again(self):
        """An antivirus of Windows holds a file just written: its graph was empty until its next save."""
        denied = {}

        def read(file_path, errors="strict"):
            name = Path(file_path).name
            if denied.get(name, 0) > 0:
                denied[name] -= 1
                raise PermissionError("Permission denied")
            return read_source_text(file_path, errors)

        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as store, \
                mock.patch.object(dependency_analysis_engine, "read_source_text", read), \
                mock.patch.object(project_texts, "read_source_text", read):
            for name, text in (("cart.py", "import prices\n"), ("prices.py", "A = 1\n"), ("shop.py", "import cart\n")):
                Path(folder, name).write_text(text, encoding="utf-8")
            cache, request = Path(store, "cache.json"), Path(store, "request.json")

            def graph(*changed):
                request.write_text(json.dumps({"changedFiles": [str(Path(folder, name)) for name in changed]}), encoding="utf-8")
                result = analyze_dependencies(folder, recursive=True, cache_path=str(cache), refresh_request_path=str(request) if changed else None)
                return result["edges"], [node["metrics"]["totalLines"] for node in result["nodes"]], result["warnings"]

            whole = graph()
            self.assertEqual(2, len(whole[0]))
            cache.unlink()
            denied["cart.py"] = 1
            self.assertEqual(whole, graph())
            denied["cart.py"] = 1
            self.assertEqual(whole, graph("cart.py"))
            # Held for longer than the graph waits: the next save of another file reads it.
            denied["cart.py"] = 10_000
            self.assertIn("cart.py: Permission denied", graph("cart.py")[2])
            denied["cart.py"] = 0
            self.assertEqual(whole, graph("shop.py"))

    def test_graph_metrics_count_a_self_edge_once_and_parallel_edges_each(self):
        # relationCount is "edges touching the node": a self-edge touches it once,
        # two edges of different kinds between the same pair count twice.
        nodes = [
            {"id": "a", "external": False, "metrics": {}},
            {"id": "b", "external": False, "metrics": {}},
            {"id": "x", "external": True, "metrics": {}},
        ]
        edges = [
            {"source": "a", "target": "a"},
            {"source": "a", "target": "b"},
            {"source": "a", "target": "b"},
            {"source": "b", "target": "a"},
            {"source": "b", "target": "x"},
        ]
        dependency_analysis_engine._add_graph_metrics(nodes, edges)
        metrics = {node["id"]: node["metrics"] for node in nodes}
        self.assertEqual(
            {"a": 4, "b": 4, "x": 1},
            {node_id: values["relationCount"] for node_id, values in metrics.items()},
        )
        self.assertEqual(
            {"fanIn": 2, "fanOut": 2, "degree": 2, "dependentCount": 2, "cycleSize": 2, "relationCount": 4},
            metrics["a"],
        )
        self.assertEqual(0, metrics["x"]["cycleSize"])


if __name__ == "__main__":
    unittest.main()
