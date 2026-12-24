import {
    SINGLE_FILE_RUNTIME_ASSETS,
    copyRuntimeAssetToOutput,
    readRuntimeAssetContent,
} from './singleFileRuntimeAssets';

// The panel of people beside the virtual screen (#1228).
const ASSET = SINGLE_FILE_RUNTIME_ASSETS.peoplePanel;

export const PEOPLE_PANEL_RUNTIME_OUTPUT_NAME = ASSET.outputName;

export async function copyPeoplePanelRuntimeToOutput(extensionPath: string, outputDirectory: string): Promise<string> {
    return copyRuntimeAssetToOutput(ASSET, extensionPath, outputDirectory);
}

export async function readPeoplePanelRuntimeContent(extensionPath: string): Promise<string> {
    return readRuntimeAssetContent(ASSET, extensionPath);
}
