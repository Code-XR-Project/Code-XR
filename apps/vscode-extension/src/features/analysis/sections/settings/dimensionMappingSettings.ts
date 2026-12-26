import * as vscode from 'vscode';
import { CodeAnalysisTreeItem } from '../../views/analysisItems';
import type { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import type { DimensionMapping } from '../../../../core/analysis/configuration/analysisConfiguration';
import { type ChartDimension, type ChartMetadata, NO_FIELD, isDimensionOff, requiredFieldType } from '../../../../core/charts/chartModels';
import { chartTemplates } from '../../../../core/charts/templateCharts';
import type { XRFieldDefinition, XRFieldSchemaService } from '../../../../core/analysis/python/xrFieldSchemaService';
import { CHART_TARGETS } from './chartTypeSettings';
import { type AnalysisSetting, errorText, settingCommand, settingRow } from './settingModel';

/** Which metric each dimension of the chart draws, for a file analysis and for a directory one. */
interface MappingTarget {
    label: string;
    contextValue: string;
    command: string;
    commandDescription: string;
    failure: string;
    noDimensionsContextValue: string;
    read(storage: AnalysisConfigurationStorage): Promise<DimensionMapping>;
    write(storage: AnalysisConfigurationStorage, mapping: DimensionMapping): Promise<void>;
}

const TARGETS: Readonly<Record<'file' | 'directory', MappingTarget>> = {
    file: {
        label: 'Dimension Mapping (File)',
        contextValue: 'dimensionMappingFileSetting',
        command: 'codeXR.analysis.selectDimensionMappingFile',
        commandDescription: 'Select dimension mapping for a specific chart dimension',
        failure: 'Failed to select dimension mapping',
        noDimensionsContextValue: 'no-dimensions',
        read: (storage) => storage.getDimensionMappingFile(),
        write: (storage, mapping) => storage.setDimensionMappingFile(mapping),
    },
    directory: {
        label: 'Dimension Mapping (Directory)',
        contextValue: 'dimensionMappingDirectorySetting',
        command: 'codeXR.analysis.selectDimensionMappingDirectory',
        commandDescription: 'Select dimension mapping for directory analysis visualization',
        failure: 'Failed to show dimension mapping selection',
        noDimensionsContextValue: 'no-dimensions-directory',
        read: (storage) => storage.getDimensionMappingDirectory(),
        write: (storage, mapping) => storage.setDimensionMappingDirectory(mapping),
    },
};

const DATA_TYPE_TEXTS: Readonly<Record<ChartDimension['dataType'], string>> = {
    numeric: 'numerical only',
    count: 'whole counts only',
    ratio: 'values from 0 to 1 only',
    text: 'text',
    any: 'any value',
};

type FieldSchema = Pick<XRFieldSchemaService, 'getFields' | 'getFieldsForDataType'>;

export function dimensionMappingSetting(
    target: 'file' | 'directory',
    storage: AnalysisConfigurationStorage,
    schema: FieldSchema,
): AnalysisSetting {
    const texts = TARGETS[target];
    const readChartId = () => CHART_TARGETS[target].readChart(storage);

    return {
        async row() {
            const chartId = await readChartId();
            return settingRow({
                label: texts.label,
                icon: ['symbol-misc', 'charts.purple'],
                tooltip: `Dimensions for ${chartId} chart`,
                description: `Configure ${chartId} dimensions`,
                contextValue: texts.contextValue,
                opens: true,
            });
        },
        children: {
            of: texts.contextValue,
            async rows() {
                const chart = findChart(await readChartId());
                if (!chart) {
                    return [settingRow({
                        label: 'No dimensions available',
                        icon: ['error', 'charts.red'],
                        tooltip: 'This chart type has no configurable dimensions.',
                        contextValue: texts.noDimensionsContextValue,
                    })];
                }
                const fields = await schema.getFields(target, true);
                if (!fields) {
                    return [settingRow({
                        label: 'Python Environment Not Ready',
                        icon: ['warning', 'charts.yellow'],
                        tooltip: 'Code-XR could not load the XR field schema yet. Wait for the Python environment to finish initializing and reopen this setting.',
                        description: 'XR field schema unavailable',
                        contextValue: `${target}-schema-unavailable`,
                    })];
                }
                const mapping = await texts.read(storage);
                const problems = dimensionsWithProblems(chart, mapping, fields);
                return chart.dimensions.map((dimension) => dimensionRow(target, dimension, mapping, fields, problems));
            },
        },
        commands: (refresh) => [settingCommand({
            id: texts.command,
            description: texts.commandDescription,
            failure: (error) => `${texts.failure}: ${errorText(error)}`,
            run: (dimensionName: string) => chooseField(target, storage, schema, dimensionName).finally(refresh),
        })],
    };
}

function dimensionRow(
    target: 'file' | 'directory',
    dimension: ChartDimension,
    mapping: DimensionMapping,
    fields: XRFieldDefinition[],
    problems: ReadonlySet<string>,
): CodeAnalysisTreeItem {
    const mapped = mapping[dimension.name];
    const mappedLabel = fields.find((field) => field.id === mapped)?.label ?? mapped ?? 'Not mapped';
    const required = dimension.required ? 'Required' : 'Optional';
    return settingRow({
        label: `${dimension.label}: ${mappedLabel}`,
        icon: dimensionIcon(dimension, Boolean(mapped), problems.has(dimension.name)),
        tooltip: `(${DATA_TYPE_TEXTS[dimension.dataType]}) • ${required} • ${dimension.description} ${mapped ? `Currently mapped to: ${mappedLabel}.` : 'Click to configure mapping.'}`,
        description: mapped ? `→ ${mappedLabel}` : 'Click to map',
        contextValue: `dimension-${target}-${dimension.name}`,
        command: [TARGETS[target].command, `Map ${dimension.label}`, dimension.name],
    });
}

/** Asks for the field of a dimension and stores it. */
async function chooseField(
    target: 'file' | 'directory',
    storage: AnalysisConfigurationStorage,
    schema: FieldSchema,
    dimensionName: string,
): Promise<void> {
    const chartId = await CHART_TARGETS[target].readChart(storage);
    const chart = findChart(chartId);
    if (!chart) {
        void vscode.window.showErrorMessage('Chart type not found. Please select a valid chart type first.');
        return;
    }
    const dimension = chart.dimensions.find((candidate) => candidate.name === dimensionName);
    if (!dimension) {
        void vscode.window.showErrorMessage(`Dimension ${dimensionName} not found in chart ${chartId}.`);
        return;
    }
    const fields = await schema.getFieldsForDataType(target, dimension.dataType, true);
    if (!fields) {
        void vscode.window.showWarningMessage('Python Environment Not Ready. Code-XR could not load the XR field schema yet.');
        return;
    }

    const mapping = { ...await TARGETS[target].read(storage) };
    const picked = await pickField(dimension, fields, mapping[dimension.name]);
    if (!picked) {
        return;
    }
    if (picked.fieldId === '') {
        delete mapping[dimension.name];
        await TARGETS[target].write(storage, mapping);
        void vscode.window.showInformationMessage(`Cleared mapping for ${dimension.label}`);
        return;
    }

    if (picked.fieldId !== NO_FIELD && !await freeField(dimension, mapping, picked)) {
        return;
    }
    mapping[dimension.name] = picked.fieldId;
    await TARGETS[target].write(storage, mapping);
    void vscode.window.showInformationMessage(`Mapped ${dimension.label} → ${picked.label}`);
}

function pickField(dimension: ChartDimension, fields: XRFieldDefinition[], current?: string) {
    return vscode.window.showQuickPick([clearItem(dimension, current), ...fields.map((field) => ({
        label: field.label,
        description: field.description,
        detail: `${field.valueType === 'numeric' ? 'Numeric' : 'Text'} • ${current === field.id ? 'Currently selected' : field.id}`,
        fieldId: field.id,
    }))], {
        title: `Map ${dimension.label}`,
        placeHolder: `Select a data field for ${dimension.label}`,
        ignoreFocusOut: true,
        canPickMany: false,
        matchOnDescription: true,
        matchOnDetail: true,
    });
}

/** Two dimensions cannot share a field: asks, and takes it from the other one. False when the person says no. */
async function freeField(dimension: ChartDimension, mapping: DimensionMapping, picked: { label: string; fieldId: string }): Promise<boolean> {
    const taken = Object.keys(mapping).find((name) => name !== dimension.name && mapping[name] === picked.fieldId);
    if (!taken) {
        return true;
    }
    const answer = await vscode.window.showWarningMessage(
        `The field "${picked.label}" is already mapped to another dimension. Do you want to proceed? This will clear the previous mapping.`,
        'Proceed',
        'Cancel',
    );
    if (answer !== 'Proceed') {
        return false;
    }
    delete mapping[taken];
    return true;
}

function findChart(id: string): ChartMetadata | undefined {
    return chartTemplates.find((candidate) => candidate.id === id);
}

function dimensionIcon(dimension: ChartDimension, mapped: boolean, problem: boolean): [string, string] {
    if (problem || (!mapped && dimension.required)) {
        return ['warning', 'charts.yellow'];
    }
    return mapped ? ['symbol-field', 'charts.purple'] : ['circle-outline', 'charts.foreground'];
}

/** The mapped dimensions that share their field with another one, or whose field has the wrong type. */
function dimensionsWithProblems(chart: ChartMetadata, mapping: DimensionMapping, fields: XRFieldDefinition[]): Set<string> {
    const used = Object.values(mapping).filter((field) => field && field !== NO_FIELD);
    return new Set(chart.dimensions.filter((dimension) => {
        const mapped = mapping[dimension.name];
        if (!mapped) {
            return false;
        }
        const shared = used.filter((field) => field === mapped).length > 1;
        const expected = requiredFieldType(dimension);
        const wrongType = expected !== null && !isDimensionOff(dimension, mapped)
            && fields.find((field) => field.id === mapped)?.valueType !== expected;
        return shared || wrongType;
    }).map((dimension) => dimension.name));
}

/** The first entry of the field picker: clear the mapping, or `none` for a count/ratio dimension. */
function clearItem(dimension: ChartDimension, current?: string): vscode.QuickPickItem & { fieldId: string } {
    if (dimension.dataType === 'count' || dimension.dataType === 'ratio') {
        // An empty mapping would be refilled with the default: `none` keeps it off.
        return {
            label: '$(circle-slash) None',
            description: 'Turn this dimension off',
            detail: current === NO_FIELD ? 'Currently selected' : 'No windows / no glow',
            fieldId: NO_FIELD,
        };
    }
    return {
        label: '$(clear-all) Clear mapping',
        description: 'Remove the mapping for this dimension',
        detail: dimension.required ? 'Required dimensions must be remapped before launching XR.' : 'This optional dimension will not be mapped.',
        fieldId: '',
    };
}
