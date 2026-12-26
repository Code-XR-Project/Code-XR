import type * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { readXRSceneCompanions } from '../../../core/analysis/scene-assets/sceneAssets';
import type { ChartMetadata, DimensionMapping } from '../../../core/charts/chartModels';
import { BabiaChartRegistry } from '../../../core/charts/chartRegistry';
import { TemplateProcessor } from '../../../core/charts/processing/templateProcessor';
import type { XRFieldKindMap, XRFieldTypeMap } from '../../../core/charts/xrFieldModels';
import { JsonFieldAnalyzer, type JsonFieldInfo } from './jsonFieldAnalyzer';
import { prepareRowsForScene } from './jsonText';

export interface VisualizationDescription {
    chart: ChartMetadata;
    mappings: DimensionMapping[];
    fields: readonly JsonFieldInfo[];
    title: string;
}

/** The fields that the chart draws as a number. */
export function measuredFields(chart: ChartMetadata, mappings: readonly DimensionMapping[]): string[] {
    const measures = new Set(chart.dimensions.filter(({ dataType }) => dataType !== 'any' && dataType !== 'text').map(({ name }) => name));
    return mappings.filter(({ dimension }) => measures.has(dimension)).map(({ dataField }) => dataField);
}

/** Writes, beside the `data.json` of a visualization, its page and everything the page loads. Returns why it could not, if so. */
export async function writeVisualizationScene(context: vscode.ExtensionContext, folder: string, description: VisualizationDescription): Promise<string | undefined> {
    const { chart, mappings, title } = description;
    const { html, error } = await TemplateProcessor.generateXRVisualization(chart.id, mappings, title, './data.json', context, undefined, fieldsOfData(description));
    if (html === undefined) {
        return error ?? 'Unknown error';
    }
    // The page draws the chart with the scene runtimes: without them beside it the room is empty.
    for (const [name, content] of await readXRSceneCompanions(context.extensionPath)) {
        const target = path.join(folder, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
    }
    fs.writeFileSync(path.join(folder, 'index.html'), html, 'utf8');
    return undefined;
}

/**
 * Up to 1.2.1 a visualization was stored without what its page loads, and it
 * opened with no chart. Its page still says which chart and fields it draws:
 * written again from them, it opens. Any other visualization is left as it is.
 */
export async function completeStoredVisualization(context: vscode.ExtensionContext, folder: string, title: string): Promise<void> {
    const htmlPath = path.join(folder, 'index.html');
    const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
    const runtime = 'xrChartMappingUiRuntime.js';
    if (!html.includes(runtime) || fs.existsSync(path.join(folder, runtime))) {
        return;
    }
    const [, chartId, drawn] = /data-codexr-active-chart-id="([^"]+)"\s+babia-[a-z]+="([^"]+)"/.exec(html) ?? [];
    const chart = BabiaChartRegistry.getInstance().getAllCharts().find(({ id }) => id === chartId);
    const dataPath = path.join(folder, 'data.json');
    const { fields } = await JsonFieldAnalyzer.analyzeJsonFile(dataPath);
    const mappings = (chart?.dimensions ?? []).flatMap(({ name }) => {
        const dataField = new RegExp(`(?:^|;)\\s*${name}: ([^;]+)`).exec(drawn ?? '')?.[1].trim();
        return dataField && fields.some((field) => field.name === dataField) ? [{ dimension: name, dataField }] : [];
    });
    if (chart?.dimensions.every(({ name, required }) => !required || mappings.some(({ dimension }) => dimension === name))) {
        prepareRowsForScene(dataPath, measuredFields(chart, mappings));
        await writeVisualizationScene(context, folder, { chart, mappings, fields, title });
    }
}

/** The fields of the file, for the controller of the scene: the chart is drawn from the fields it knows. */
function fieldsOfData({ chart, mappings, fields }: VisualizationDescription): { fieldTypeMap: XRFieldTypeMap; fieldKindMap: XRFieldKindMap } {
    const fieldTypeMap: XRFieldTypeMap = {};
    for (const field of fields) {
        fieldTypeMap[field.name] = field.isNumeric ? 'numeric' : 'text';
    }
    // A JSON file does not declare its counts and ratios: the person did, by choosing the field for one.
    const fieldKindMap: XRFieldKindMap = {};
    for (const { dimension, dataField } of mappings) {
        const kind = chart.dimensions.find((candidate) => candidate.name === dimension)?.dataType;
        if (kind === 'count' || kind === 'ratio') {
            fieldKindMap[dataField] = kind;
        }
    }
    return { fieldTypeMap, fieldKindMap };
}
