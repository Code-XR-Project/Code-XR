import * as fs from 'fs';
import * as path from 'path';
import { readLiveReloadScript } from '../../../platform/liveReloadScripts';
import { resolveTemplatePath } from '../../../platform/templatePaths';
import { assembleRuntimeContent } from './runtimeAssembly';

/** A file a scene loads by name from its own folder, made from a source under `templates/`. */
export interface SceneAsset {
    readonly outputName: string;
    read(extensionPath: string): Promise<string>;
}

/** A runtime kept as ordered parts under `components/codexr/<folder>/<name>/` (runtimeAssembly.ts). */
function parts(folder: string, outputName: string): SceneAsset {
    return { outputName, read: (extensionPath) => assembleRuntimeContent(extensionPath, folder, outputName) };
}

/** A runtime kept as one file; `label` opens the "<label> not found at <path>" refusal. */
function singleFile(folder: readonly string[], outputName: string, label: string): SceneAsset {
    return {
        outputName,
        read: async (extensionPath) => fs.promises.readFile(
            assertSourceExists(resolveTemplatePath(extensionPath, 'components', ...folder, outputName), label), 'utf8',
        ),
    };
}

function assertSourceExists(sourcePath: string, label: string): string {
    if (!fs.existsSync(sourcePath)) {
        throw new Error(`${label} not found at ${sourcePath}`);
    }
    return sourcePath;
}

export const COLLABORATION_RUNTIME = parts('collaboration', 'codexrCollaborationRuntime.js');

/** What every A-Frame page loads. The text font (#664) comes first, so every text of the scene can use it. */
const SHARED_SCENE_ASSETS: readonly SceneAsset[] = [
    parts('text-font', 'codexrTextFontRuntime.js'),
    singleFile(['codexr', 'avatar'], 'codexrAvatarRuntime.js', 'Code-XR avatar runtime'),
    COLLABORATION_RUNTIME,
    parts('virtual-screen', 'virtualScreenRuntime.js'),
    singleFile(['codexr', 'virtual-screen'], 'codexrMultiScreenManagerRuntime.js', 'Virtual screen manager runtime'),
    singleFile(['codexr', 'pointer-policy'], 'codexrPointerPolicyRuntime.js', 'Code-XR pointer-policy runtime'),
    singleFile(['codexr', 'immersive-rig'], 'codexrImmersiveRigRuntime.js', 'Code-XR immersive-rig runtime'),
];

/** The runtimes of the XR scene, for a file and for a directory. A new runtime is a row here and a tag in xr-visualization.html. */
export const XR_SCENE_ASSETS: readonly SceneAsset[] = [
    ...SHARED_SCENE_ASSETS,
    parts('common', 'codexrCommonRuntime.js'),
    // The city of every analysis: the chart registers before the scene reads its entities, Agent Flow builds on it.
    parts('city', 'codexrCityRuntime.js'),
    singleFile(['common'], 'codexrGitRefPickerRuntime.js', 'Code-XR Git ref picker runtime'),
    singleFile(['codexr', 'xr-room'], 'codexrRoomRuntime.js', 'Code-XR room runtime'),
    parts('xr-chart-mapping-ui', 'xrChartMappingUiRuntime.js'),
    parts('xr-chart-debug', 'xrChartDebugRuntime.js'),
    parts('analysis-table', 'analysisTableRuntime.js'),
    parts('analysis-mode', 'analysisModeRuntime.js'),
    parts('historical-comparison', 'historicalComparisonRuntime.js'),
    parts('project-evolution', 'projectEvolutionRuntime.js'),
    singleFile(['codexr', 'render-budget'], 'renderBudgetRuntime.js', 'Render budget runtime'),
    singleFile(['codexr', 'dependency-visual-budget'], 'dependencyVisualBudgetRuntime.js', 'Dependency visual budget runtime'),
    parts('dependency-graph', 'dependencyGraphRuntime.js'),
    parts('agent-flow', 'agentFlowRuntime.js'),
    parts('forecast', 'forecastRuntime.js'),
    parts('futures', 'futuresRuntime.js'),
    parts('drill-down', 'drillDownRuntime.js'),
    // Talking to the AI (#619, #1159), the video call with it (#1165) and the conversation beside it (#1202).
    parts('voice', 'codexrVoiceRuntime.js'),
    singleFile(['codexr', 'agent-call'], 'codexrAgentCallRuntime.js', 'Code-XR agent call runtime'),
    singleFile(['codexr', 'agent-chat'], 'codexrAgentChatRuntime.js', 'Code-XR agent chat runtime'),
    singleFile(['codexr', 'people-panel'], 'codexrPeoplePanelRuntime.js', 'Code-XR people panel runtime'),
    // One content model, drawn on the guide screen of the room and by guide.html, a static page beside the scene.
    parts('guide-screen', 'guideScreenRuntime.js'),
    {
        outputName: 'guide.html',
        read: (extensionPath) => fs.promises.readFile(resolveTemplatePath(extensionPath, 'guide', 'guide.html'), 'utf8'),
    },
    parts('logo', 'codexrLogoRuntime.js'),
    singleFile(['codexr', 'debug'], 'codexrDebugRuntime.js', 'Code-XR debug runtime'),
];

/** The runtimes of the DOM scene. */
export const DOM_SCENE_ASSETS: readonly SceneAsset[] = [
    ...SHARED_SCENE_ASSETS,
    singleFile(['codexr', 'dom-scene'], 'codexrDomSceneCollaborationRuntime.js', 'Code-XR DOM scene collaboration runtime'),
];

/** File name -> text of every asset; the first one with no source rejects. */
export async function readSceneAssets(assets: readonly SceneAsset[], extensionPath: string): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    for (const asset of assets) {
        files.set(asset.outputName, await asset.read(extensionPath));
    }
    return files;
}

const ROOM_TEXTURES_OUTPUT_FOLDER = 'assets/codexr/xr-room/textures';

/** Path in the scene folder -> text of every texture of the XR room (SVG). */
export async function readRoomTextures(extensionPath: string): Promise<Map<string, string>> {
    const folder = assertSourceExists(
        resolveTemplatePath(extensionPath, 'components', 'codexr', 'xr-room', 'textures'),
        'Code-XR room texture directory',
    );
    const files = new Map<string, string>();
    for (const relative of await fs.promises.readdir(folder, { recursive: true })) {
        const source = path.join(folder, relative);
        if ((await fs.promises.stat(source)).isFile()) {
            files.set(`${ROOM_TEXTURES_OUTPUT_FOLDER}/${relative.split(path.sep).join('/')}`, await fs.promises.readFile(source, 'utf8'));
        }
    }
    return files;
}

/** What the page of an XR scene loads by name from its own folder, besides its data. `main.js` is missing when its source is. */
export async function readXRSceneCompanions(extensionPath: string): Promise<Map<string, string>> {
    const liveReload = readLiveReloadScript(extensionPath, 'xr');
    return new Map([
        ...(liveReload === null ? [] : [['main.js', liveReload] as const]),
        ...await readSceneAssets(XR_SCENE_ASSETS, extensionPath),
        ...await readRoomTextures(extensionPath),
    ]);
}
