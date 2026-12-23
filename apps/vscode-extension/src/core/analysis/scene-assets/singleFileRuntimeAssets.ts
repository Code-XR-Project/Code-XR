import * as fs from 'fs';
import * as path from 'path';
import { resolveTemplatePath } from '../../../platform/templatePaths';

/**
 * Scene runtimes shipped as one JS file, copied verbatim from
 * `templates/components/<folder...>/<outputName>` (the output name is also the
 * source file name). Multi-part runtimes go through runtimeAssembly.ts instead.
 *
 * Each `*ComponentAsset.ts` keeps its named exports as thin wrappers over this
 * table, so call sites and the customComponents barrel are unchanged.
 */
export interface SingleFileRuntimeAsset {
    readonly outputName: string;
    /** Folders under `templates/components/`. */
    readonly folder: readonly string[];
    /** First words of the "<label> not found at <path>" refusal. */
    readonly label: string;
}

export const SINGLE_FILE_RUNTIME_ASSETS = {
    agentCall: { outputName: 'codexrAgentCallRuntime.js', folder: ['codexr', 'agent-call'], label: 'Code-XR agent call runtime' },
    agentChat: { outputName: 'codexrAgentChatRuntime.js', folder: ['codexr', 'agent-chat'], label: 'Code-XR agent chat runtime' },
    peoplePanel: { outputName: 'codexrPeoplePanelRuntime.js', folder: ['codexr', 'people-panel'], label: 'Code-XR people panel runtime' },
    avatar: { outputName: 'codexrAvatarRuntime.js', folder: ['codexr', 'avatar'], label: 'Code-XR avatar runtime' },
    codexrDebug: { outputName: 'codexrDebugRuntime.js', folder: ['codexr', 'debug'], label: 'Code-XR debug runtime' },
    common: { outputName: 'codexrCommonRuntime.js', folder: ['common'], label: 'Code-XR common runtime' },
    gitRefPicker: {
        outputName: 'codexrGitRefPickerRuntime.js', folder: ['common'], label: 'Code-XR Git ref picker runtime',
    },
    dependencyVisualBudget: {
        outputName: 'dependencyVisualBudgetRuntime.js',
        folder: ['codexr', 'dependency-visual-budget'],
        label: 'Dependency visual budget runtime',
    },
    immersiveRig: {
        outputName: 'codexrImmersiveRigRuntime.js', folder: ['codexr', 'immersive-rig'], label: 'Code-XR immersive-rig runtime',
    },
    pointerPolicy: {
        outputName: 'codexrPointerPolicyRuntime.js', folder: ['codexr', 'pointer-policy'], label: 'Code-XR pointer-policy runtime',
    },
    /** The room also needs its textures/ folder: see codexrRoomComponentAsset.ts. */
    room: { outputName: 'codexrRoomRuntime.js', folder: ['codexr', 'xr-room'], label: 'Code-XR room runtime' },
    renderBudget: { outputName: 'renderBudgetRuntime.js', folder: ['codexr', 'render-budget'], label: 'Render budget runtime' },
} as const satisfies Record<string, SingleFileRuntimeAsset>;

export function resolveRuntimeAssetSourcePath(asset: SingleFileRuntimeAsset, extensionPath: string): string {
    return resolveTemplatePath(extensionPath, 'components', ...asset.folder, asset.outputName);
}

/**
 * The one existence check of the asset family: the path, or
 * `<label> not found at <path>` when nothing is there.
 */
export function assertSourceExists(sourcePath: string, label: string): string {
    if (!fs.existsSync(sourcePath)) {
        throw new Error(`${label} not found at ${sourcePath}`);
    }
    return sourcePath;
}

export function assertRuntimeAssetSourceExists(asset: SingleFileRuntimeAsset, extensionPath: string): string {
    return assertSourceExists(resolveRuntimeAssetSourcePath(asset, extensionPath), asset.label);
}

export async function copyRuntimeAssetToOutput(
    asset: SingleFileRuntimeAsset,
    extensionPath: string,
    outputDirectory: string,
): Promise<string> {
    const sourcePath = assertRuntimeAssetSourceExists(asset, extensionPath);
    const outputPath = path.join(outputDirectory, asset.outputName);
    await fs.promises.copyFile(sourcePath, outputPath);
    return outputPath;
}

export async function readRuntimeAssetContent(asset: SingleFileRuntimeAsset, extensionPath: string): Promise<string> {
    return fs.promises.readFile(assertRuntimeAssetSourceExists(asset, extensionPath), 'utf8');
}
