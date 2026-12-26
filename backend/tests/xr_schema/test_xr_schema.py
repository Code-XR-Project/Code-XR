import importlib.util
import tempfile
import unittest
from pathlib import Path
import sys

PROJECT_ROOT = Path(__file__).resolve().parents[3]
PYTHON_ROOT = PROJECT_ROOT / 'backend' / 'src'
for extra_path in [PYTHON_ROOT, PYTHON_ROOT / 'utils']:
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

from xr_field_schema import FILE_METRIC_FIELD_IDS, FUNCTION_METRIC_FIELD_IDS  # noqa: E402

MAIN_MODULE_PATH = PYTHON_ROOT / 'main.py'


execute_schema_request = None
run_code_analysis = None


def _load_module(name, module_path):
    spec = importlib.util.spec_from_file_location(name, module_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def setUpModule():
    global execute_schema_request, run_code_analysis
    main_module = _load_module('analysis_main', MAIN_MODULE_PATH)
    execute_schema_request = main_module.execute_schema_request
    run_code_analysis = main_module.run_code_analysis



class XRSchemaContractTests(unittest.TestCase):
    def test_main_schema_mode_returns_expected_contract_sizes(self):
        file_schema = execute_schema_request('file')
        directory_schema = execute_schema_request('directory')

        self.assertEqual(file_schema['schemaVersion'], 1)
        self.assertEqual(file_schema['analysisMode'], 'xr')
        self.assertEqual(file_schema['targetType'], 'file')
        # 13 original fields + 6 per-function metrics of epic #219 + recentLines/heat of #383 (all numeric).
        self.assertEqual(len(file_schema['fields']), 21)
        self.assertEqual(sum(1 for field in file_schema['fields'] if field['valueType'] == 'numeric'), 16)

        self.assertEqual(directory_schema['schemaVersion'], 1)
        self.assertEqual(directory_schema['analysisMode'], 'xr')
        self.assertEqual(directory_schema['targetType'], 'directory')
        # 25 original fields + 6 file aggregates of epic #219 + recentCommits/heat of #383 (all numeric).
        self.assertEqual(len(directory_schema['fields']), 33)
        self.assertEqual(sum(1 for field in directory_schema['fields'] if field['valueType'] == 'numeric'), 29)

    def test_new_metric_fields_are_appended_without_touching_the_old_ones(self):
        file_ids = [field['id'] for field in execute_schema_request('file')['fields']]
        directory_ids = [field['id'] for field in execute_schema_request('directory')['fields']]
        self.assertEqual(
            [field_id for field_id in file_ids if field_id not in FUNCTION_METRIC_FIELD_IDS],
            ['functionName', 'lineStart', 'lineEnd', 'lineCount', 'spanLines', 'complexity', 'complexityBand',
             'parameters', 'maxNestingDepth', 'cyclomaticDensity', 'filePath', 'fileName', 'treePath',
             'recentLines', 'heat'],
        )
        self.assertEqual(len([i for i in directory_ids if i not in FILE_METRIC_FIELD_IDS]), 27)
        self.assertEqual(directory_ids[-2:], ['recentCommits', 'heat'])
        for field_id in FUNCTION_METRIC_FIELD_IDS:
            self.assertIn(field_id, file_ids)
        for field_id in FILE_METRIC_FIELD_IDS:
            self.assertIn(field_id, directory_ids)

    def test_guests_receive_no_field_that_nobody_looked_at(self):
        """Every field of a row reaches the guests of a shared scene, who are told that they do not see the code.

        One that is missing here is new: if it carries source text or a path of this computer, take it away in
        core/server/remote/guestView.ts, and then add it to its list.
        """
        shared = {'timestamp', 'modifiedAtMs', 'modifiedAtIso', 'language', 'status', 'totalLines', 'codeLines', 'commentLines',
                  'blankLines', 'commentRatio', 'codeRatio', 'blankRatio', 'classCount', 'functionCount', 'maxComplexity',
                  'cyclomaticComplexityNumber', 'cyclomaticComplexityDensity', 'highComplexityFunctions',
                  'criticalComplexityFunctions', 'averageFunctionParameters', 'maxFunctionParameters', 'averageFunctionLines',
                  'maxFunctionLines', 'averageFunctionNestingDepth', 'maxFunctionNestingDepth', 'fileSizeBytes'}
        # Blanked for the guests (#1488).
        blanked = {'qualifiedName'}
        looked_at = {'file': shared | blanked | set(FILE_METRIC_FIELD_IDS), 'directory': shared}
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'sample.py'
            target.write_text('def sample(value="x"):\n    return value\n', encoding='utf-8')
            for kind, place in (('file', target), ('directory', Path(folder))):
                known = {field['id'] for field in execute_schema_request(kind)['fields']} | looked_at[kind]
                rows = run_code_analysis('xr', kind, str(place))
                self.assertEqual({name for row in rows for name in row} - known, set(), kind)

    def test_file_livepanel_and_xr_payloads_match(self):
        with tempfile.NamedTemporaryFile(mode='w', suffix='.py', delete=False) as handle:
            handle.write(
                'def sample(value, flag):\n'
                '    if flag:\n'
                '        for item in value:\n'
                '            return item\n'
                '    return value\n'
            )
            file_path = handle.name

        try:
            livepanel_payload = run_code_analysis('livePanel', 'file', file_path)
            xr_payload = run_code_analysis('xr', 'file', file_path)
            self.assertEqual(livepanel_payload, xr_payload)
            self.assertEqual(len(livepanel_payload), 1)
            self.assertEqual(livepanel_payload[0]['functionName'], 'sample')
            self.assertEqual(livepanel_payload[0]['maxNestingDepth'], 2)
            self.assertEqual(livepanel_payload[0]['parameters'], 2)
            self.assertIn('treePath', livepanel_payload[0])
            self.assertIn('modifiedAtMs', livepanel_payload[0])
            self.assertIn('modifiedAtIso', livepanel_payload[0])
            # Every field the schema offers to a chart axis is in the data row.
            for field in execute_schema_request('file')['fields']:
                self.assertIn(field['id'], livepanel_payload[0])
            self.assertEqual(livepanel_payload[0]['cognitiveComplexity'], 3)     # if +1, nested for +2
            self.assertGreater(livepanel_payload[0]['halsteadVolume'], 0)
            self.assertTrue(0 < livepanel_payload[0]['maintainabilityIndex'] <= 100)
        finally:
            Path(file_path).unlink(missing_ok=True)

    def test_directory_xr_payload_is_flat_file_array(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            file_path = Path(temp_dir) / 'sample.py'
            file_path.write_text('def sample(value, flag):\n    return value\n', encoding='utf-8')

            payload = run_code_analysis('xr', 'directory', temp_dir, deep=False)
            self.assertEqual(len(payload), 1)
            self.assertEqual(payload[0]['relativePath'], 'sample.py')
            self.assertIn('maxFunctionNestingDepth', payload[0])
            self.assertIn('averageFunctionParameters', payload[0])
            self.assertIn('modifiedAtMs', payload[0])
            self.assertIn('modifiedAtIso', payload[0])
            for field in execute_schema_request('directory')['fields']:
                self.assertIn(field['id'], payload[0])
            self.assertEqual(payload[0]['maxCognitiveComplexity'], 0)
            self.assertGreater(payload[0]['totalHalsteadVolume'], 0)


if __name__ == '__main__':
    unittest.main()
