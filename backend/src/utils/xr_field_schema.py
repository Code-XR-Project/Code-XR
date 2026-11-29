#!/usr/bin/env python3
"""
Shared XR field schema and derived metric helpers.
"""

from typing import Any, Dict, Iterable, List

XR_SCHEMA_VERSION = 1


def _text_field(field_id: str, label: str, description: str) -> Dict[str, str]:
    return {
        "id": field_id,
        "label": label,
        "description": description,
        "valueType": "text",
    }


def _numeric_field(field_id: str, label: str, description: str) -> Dict[str, str]:
    return {
        "id": field_id,
        "label": label,
        "description": description,
        "valueType": "numeric",
    }


# Epic #383: what kind of number a numeric field holds, for the chart
# dimensions that only accept one kind. babia-boats `windows` draws one window
# per unit, so it takes whole counts; `glow` is an emissive intensity, so it
# takes values from 0 to 1. Fields not listed carry no `valueKind`.
COUNT_FIELD_IDS = frozenset({
    "lineCount", "spanLines", "complexity", "parameters", "maxNestingDepth", "cognitiveComplexity", "recentLines",
    "totalLines", "codeLines", "commentLines", "blankLines", "classCount", "functionCount", "maxComplexity",
    "highComplexityFunctions", "criticalComplexityFunctions", "maxFunctionParameters", "maxFunctionLines",
    "maxFunctionNestingDepth", "maxCognitiveComplexity", "recentCommits",
})
RATIO_FIELD_IDS = frozenset({"heat", "commentRatio", "codeRatio", "blankRatio"})


def _with_value_kind(field: Dict[str, str]) -> Dict[str, str]:
    if field["valueType"] != "numeric":
        return field
    if field["id"] in COUNT_FIELD_IDS:
        return {**field, "valueKind": "count"}
    if field["id"] in RATIO_FIELD_IDS:
        return {**field, "valueKind": "ratio"}
    return field


_HEAT_DESCRIPTION = (
    "How hot it is right now, 0-1: recent git activity (the 90 days before the last commit, plus uncommitted "
    "changes) over the hottest one in this analysis. 0 without git."
)


# Epic #219: metrics added on top of the original contract. They are only ever
# ADDITIONAL keys: every older field keeps its id, type and meaning. One list
# per level, so the engines and the schema cannot drift apart.
FUNCTION_METRIC_FIELDS: List[Dict[str, str]] = [
    _numeric_field(
        "cognitiveComplexity", "Cognitive Complexity",
        "How hard the function is to understand (SonarSource): +1 for each if, loop, switch or catch plus 1 "
        "for each level it is nested, +1 per else and per run of && / ||. 0 means straight-line code.",
    ),
    _numeric_field(
        "halsteadVolume", "Halstead Volume",
        "Information content of the function in bits: length x log2(vocabulary) of its operators and operands.",
    ),
    _numeric_field(
        "halsteadDifficulty", "Halstead Difficulty",
        "How error-prone the function is to write or change: distinct operators / 2 x operand uses / distinct "
        "operands.",
    ),
    _numeric_field(
        "halsteadEffort", "Halstead Effort",
        "Mental effort to write the function: Halstead difficulty x volume.",
    ),
    _numeric_field(
        "halsteadBugs", "Halstead Estimated Bugs",
        "Bugs the function is expected to contain, estimated as Halstead volume / 3000.",
    ),
    _numeric_field(
        "maintainabilityIndex", "Maintainability Index",
        "How easy the function is to maintain, 0-100 (Visual Studio scale): 20 or more is good, 10-19 moderate, "
        "under 10 hard. Combines Halstead volume, cyclomatic complexity and lines of code.",
    ),
]

FILE_METRIC_FIELDS: List[Dict[str, str]] = [
    _numeric_field("averageCognitiveComplexity", "Average Cognitive Complexity",
                   "Average cognitive complexity across functions."),
    _numeric_field("maxCognitiveComplexity", "Max Cognitive Complexity",
                   "Cognitive complexity of the hardest-to-understand function."),
    _numeric_field("averageMaintainabilityIndex", "Average Maintainability Index",
                   "Average maintainability index (0-100) across functions; 0 when the file has no functions."),
    _numeric_field("minMaintainabilityIndex", "Min Maintainability Index",
                   "Maintainability index of the least maintainable function; 0 when the file has no functions."),
    _numeric_field("totalHalsteadVolume", "Total Halstead Volume",
                   "Sum of the Halstead volume of every function."),
    _numeric_field("totalHalsteadBugs", "Total Halstead Estimated Bugs",
                   "Sum of the estimated bugs (Halstead volume / 3000) of every function."),
]

FUNCTION_METRIC_FIELD_IDS = [field["id"] for field in FUNCTION_METRIC_FIELDS]
FILE_METRIC_FIELD_IDS = [field["id"] for field in FILE_METRIC_FIELDS]


XR_FILE_FIELDS: List[Dict[str, str]] = [
    _text_field("functionName", "Function Name", "Display name of the function or method."),
    _numeric_field("lineStart", "Line Start", "First line of the function span."),
    _numeric_field("lineEnd", "Line End", "Last line of the function span."),
    _numeric_field("lineCount", "Line Count", "Number of lines reported for the function."),
    _numeric_field("spanLines", "Span Lines", "Physical line span from start to end."),
    _numeric_field("complexity", "Complexity", "Cyclomatic complexity of the function."),
    _text_field("complexityBand", "Complexity Band", "Complexity severity bucket."),
    _numeric_field("parameters", "Parameters", "Number of parameters in the function signature."),
    _numeric_field("maxNestingDepth", "Max Nesting Depth", "Maximum nesting depth detected in the function."),
    _numeric_field("cyclomaticDensity", "Cyclomatic Density", "Complexity divided by function line count."),
    *FUNCTION_METRIC_FIELDS,
    _text_field("filePath", "File Path", "Normalized file path for the analyzed file."),
    _text_field("fileName", "File Name", "Analyzed file name."),
    _text_field("treePath", "Tree Path", "Synthetic hierarchy used by BabiaXR boats."),
    _numeric_field("recentLines", "Recent Lines",
                   "Lines of the function last changed in the 90 days before the last commit, or not committed yet."),
    _numeric_field("heat", "Heat", _HEAT_DESCRIPTION),
]


XR_DIRECTORY_FIELDS: List[Dict[str, str]] = [
    _text_field("fileName", "File Name", "Name of the analyzed file."),
    _text_field("filePath", "File Path", "Normalized full path to the analyzed file."),
    _text_field("relativePath", "Relative Path", "Normalized path relative to the analysis root."),
    _text_field("language", "Language", "Detected programming language."),
    _numeric_field("totalLines", "Total Lines", "Total number of lines in the file."),
    _numeric_field("codeLines", "Code Lines", "Number of lines considered code."),
    _numeric_field("commentLines", "Comment Lines", "Number of comment lines."),
    _numeric_field("blankLines", "Blank Lines", "Number of blank lines."),
    _numeric_field("commentRatio", "Comment Ratio", "Comment lines divided by total lines."),
    _numeric_field("codeRatio", "Code Ratio", "Code lines divided by total lines."),
    _numeric_field("blankRatio", "Blank Ratio", "Blank lines divided by total lines."),
    _numeric_field("classCount", "Class Count", "Number of classes or equivalent structures."),
    _numeric_field("functionCount", "Function Count", "Number of functions detected in the file."),
    _numeric_field("maxComplexity", "Max Complexity", "Maximum cyclomatic complexity found in the file."),
    _numeric_field("cyclomaticComplexityNumber", "Mean Complexity", "Average cyclomatic complexity for the file."),
    _numeric_field("cyclomaticComplexityDensity", "Complexity Density", "Mean complexity divided by code lines."),
    _numeric_field("highComplexityFunctions", "High Complexity Functions", "Functions with complexity greater than 10."),
    _numeric_field("criticalComplexityFunctions", "Critical Complexity Functions", "Functions with complexity greater than 25."),
    _numeric_field("averageFunctionParameters", "Average Function Parameters", "Average parameter count across functions."),
    _numeric_field("maxFunctionParameters", "Max Function Parameters", "Maximum parameter count in any function."),
    _numeric_field("averageFunctionLines", "Average Function Lines", "Average line count across functions."),
    _numeric_field("maxFunctionLines", "Max Function Lines", "Maximum line count across functions."),
    _numeric_field("averageFunctionNestingDepth", "Average Function Nesting Depth", "Average nesting depth across functions."),
    _numeric_field("maxFunctionNestingDepth", "Max Function Nesting Depth", "Maximum nesting depth across functions."),
    *FILE_METRIC_FIELDS,
    _numeric_field("fileSizeBytes", "File Size (Bytes)", "File size in bytes."),
    _numeric_field("recentCommits", "Recent Commits",
                   "Commits that touched the file in the 90 days before the last commit (+1 if it has uncommitted changes)."),
    _numeric_field("heat", "Heat", _HEAT_DESCRIPTION),
]


XR_FIELDS_BY_TARGET = {
    "file": XR_FILE_FIELDS,
    "directory": XR_DIRECTORY_FIELDS,
}


def get_xr_schema(target_type: str) -> Dict[str, Any]:
    if target_type not in XR_FIELDS_BY_TARGET:
        raise ValueError(f"Unsupported XR schema target: {target_type}")

    return {
        "schemaVersion": XR_SCHEMA_VERSION,
        "analysisMode": "xr",
        "targetType": target_type,
        "fields": [_with_value_kind(field.copy()) for field in XR_FIELDS_BY_TARGET[target_type]],
    }


def build_complexity_band(complexity: Any) -> str:
    try:
        numeric_complexity = float(complexity)
    except (TypeError, ValueError):
        numeric_complexity = 0.0

    if numeric_complexity > 25:
        return "critical"
    if numeric_complexity > 10:
        return "high"
    return "normal"


def safe_ratio(part: Any, total: Any, digits: int = 3) -> float:
    try:
        numerator = float(part)
        denominator = float(total)
    except (TypeError, ValueError):
        return 0.0

    if denominator <= 0:
        return 0.0

    return round(numerator / denominator, digits)


def summarize_function_metrics(functions: Iterable[Dict[str, Any]]) -> Dict[str, float]:
    function_list = list(functions or [])
    if not function_list:
        return {
            "averageFunctionParameters": 0.0,
            "maxFunctionParameters": 0,
            "averageFunctionLines": 0.0,
            "maxFunctionLines": 0,
            "averageFunctionNestingDepth": 0.0,
            "maxFunctionNestingDepth": 0,
            "highComplexityFunctions": 0,
            "criticalComplexityFunctions": 0,
            **{field_id: 0 for field_id in FILE_METRIC_FIELD_IDS},
        }

    parameter_counts = [int(func.get("parameters", 0) or 0) for func in function_list]
    line_counts = [int(func.get("lineCount", 0) or 0) for func in function_list]
    nesting_depths = [int(func.get("maxNestingDepth", 0) or 0) for func in function_list]
    complexities = [float(func.get("complexity", 0) or 0) for func in function_list]
    cognitive = [int(func.get("cognitiveComplexity", 0) or 0) for func in function_list]
    maintainability = [float(func.get("maintainabilityIndex", 0) or 0) for func in function_list]

    return {
        "averageFunctionParameters": round(sum(parameter_counts) / len(parameter_counts), 2),
        "maxFunctionParameters": max(parameter_counts) if parameter_counts else 0,
        "averageFunctionLines": round(sum(line_counts) / len(line_counts), 2),
        "maxFunctionLines": max(line_counts) if line_counts else 0,
        "averageFunctionNestingDepth": round(sum(nesting_depths) / len(nesting_depths), 2),
        "maxFunctionNestingDepth": max(nesting_depths) if nesting_depths else 0,
        "highComplexityFunctions": sum(1 for complexity in complexities if complexity > 10),
        "criticalComplexityFunctions": sum(1 for complexity in complexities if complexity > 25),
        "averageCognitiveComplexity": round(sum(cognitive) / len(cognitive), 2),
        "maxCognitiveComplexity": max(cognitive),
        "averageMaintainabilityIndex": round(sum(maintainability) / len(maintainability), 1),
        "minMaintainabilityIndex": min(maintainability),
        "totalHalsteadVolume": round(sum(float(func.get("halsteadVolume", 0) or 0) for func in function_list), 2),
        "totalHalsteadBugs": round(sum(float(func.get("halsteadBugs", 0) or 0) for func in function_list), 4),
    }
