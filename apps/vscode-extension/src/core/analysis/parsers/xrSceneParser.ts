import { liveReloadPageScriptPath, readLiveReloadScript } from '../../../platform/liveReloadScripts';
import { getLogger } from '../../../platform/logging/sink';
import type { DimensionMapping } from '../../charts/chartModels';
import { DimensionValidator } from '../../charts/processing/dimensionValidator';
import { TemplateProcessor } from '../../charts/processing/templateProcessor';
import { chartTemplates } from '../../charts/templateCharts';
import type { XRFieldTypeMap } from '../../charts/xrFieldModels';
import type { CoreContext } from '../../host/hostPaths';
import { getHost } from '../../host/hostRegistry';
import { AnalysisConfigurationStorage } from '../configuration/analysisConfigurationStorage';
import { XRFieldSchemaService } from '../python/xrFieldSchemaService';
import { readRoomTextures, readSceneAssets, XR_SCENE_ASSETS } from '../scene-assets/sceneAssets';
import type { TargetType, UnifiedAnalysisSession } from '../session/analysisSession';

const logger = getLogger('XR_SCENE_PARSER');

export interface XRSceneConfiguration {
    chartType: string;
    mappings: DimensionMapping[];
}

/** The chart of a file or directory scene and the field each of its dimensions draws, as stored. */
export async function readXRSceneConfiguration(context: CoreContext, target: TargetType): Promise<XRSceneConfiguration> {
    const storage = AnalysisConfigurationStorage.getInstance(context);
    const [chartType, stored] = target === 'file'
        ? [await storage.getChartTypeFile(), await storage.getDimensionMappingFile()]
        : [await storage.getDirectoryChartType(), await storage.getDimensionMappingDirectory()];
    return { chartType, mappings: Object.entries(stored ?? {}).map(([dimension, dataField]) => ({ dimension, dataField })) };
}

/** Every file of the XR scene of a session, by its path in the scene folder. */
export async function buildXRSceneFiles(session: UnifiedAnalysisSession, context: CoreContext, payload: unknown[]): Promise<Map<string, string>> {
    const configuration = await readXRSceneConfiguration(context, session.targetType);
    if (session.targetType === 'directory') {
        return assembleScene(session, context, payload, configuration);
    }
    if (payload.length === 0) {
        // Constants, types or an empty `__init__.py`: nothing failed, so the configuration is not to blame (the launch reports it).
        throw new Error(`${session.targetName} has no functions, and the XR scene of a file draws its functions. LivePanel can open it.`);
    }
    try {
        await tellConfiguration(context, configuration);
        return await assembleScene(session, context, payload, configuration);
    } catch (error) {
        void getHost().notifier.notify('error',
            `XR Analysis Configuration Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw error;
    }
}

async function assembleScene(
    session: UnifiedAnalysisSession,
    context: CoreContext,
    payload: unknown[],
    { chartType, mappings }: XRSceneConfiguration,
): Promise<Map<string, string>> {
    const isFile = session.targetType === 'file';
    const schema = XRFieldSchemaService.getInstance(context);
    const babiaUi = await AnalysisConfigurationStorage.getInstance(context).getXRBabiaUiConfig();
    const { html, error } = await TemplateProcessor.generateXRVisualization(
        chartType,
        mappings,
        isFile ? `XR Analysis: ${session.targetName || 'analysis'}` : `Directory Analysis: ${session.targetName}`,
        'data.json',
        context,
        payload,
        {
            babiaUiVisibleByDefault: babiaUi.visibleByDefault,
            xrTargetType: session.targetType,
            fieldTypeMap: await schema.getFieldTypeMap(session.targetType),
            fieldKindMap: await schema.getFieldKindMap(session.targetType),
        },
    );
    if (html === undefined) {
        throw new Error(`${isFile ? 'Template' : 'HTML'} generation failed: ${error}`);
    }

    const files = new Map([['index.html', html], ['data.json', JSON.stringify(payload, null, 2)]]);
    const liveReload = readLiveReloadScript(context.extensionPath, 'xr');
    if (liveReload !== null) {
        files.set('main.js', liveReload);
    } else if (!isFile) {
        // Kept as it was: the scene of a file opens without live reload, the one of a directory does not open.
        throw new Error(`XR live reload script not found under: ${liveReloadPageScriptPath(context.extensionPath, 'xr')}`);
    }
    for (const assets of [await readSceneAssets(XR_SCENE_ASSETS, context.extensionPath), await readRoomTextures(context.extensionPath)]) {
        assets.forEach((content, name) => files.set(name, content));
    }
    return files;
}

/** Tells the person which chart a file scene uses and whether its mapping is complete. */
async function tellConfiguration(context: CoreContext, { chartType, mappings }: XRSceneConfiguration): Promise<void> {
    const chart = chartTemplates.find((candidate) => candidate.id === chartType);
    if (!chart) {
        throw new Error(`Chart type "${chartType}" not found in available charts.`);
    }
    // With the schema's field types a mapping that names a field that does not exist is caught too.
    const fieldTypes: XRFieldTypeMap | undefined = await XRFieldSchemaService.getInstance(context).getFieldTypeMap('file').catch(() => undefined);
    const validation = DimensionValidator.validateMappings(chart, mappings, fieldTypes);
    const required = chart.dimensions.filter((dimension) => dimension.required).length;
    const summary = `${chartType} chart with ${mappings.length}/${chart.dimensions.length} dimensions mapped (${required} required)`;
    if (validation.isValid) {
        void getHost().notifier.notify('info', `XR config ready: ${summary}`);
    } else {
        void getHost().notifier.notify('warning', `XR config needs attention: ${summary}`);
    }
    logger.debug('Current XR file configuration', { chartType, mappings, validation });
}
