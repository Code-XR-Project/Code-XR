import {
    SINGLE_FILE_RUNTIME_ASSETS,
    copyRuntimeAssetToOutput,
    readRuntimeAssetContent,
} from './singleFileRuntimeAssets';

// The video call with the AI on the virtual screen, in Agent Flow (#1165).
const ASSET = SINGLE_FILE_RUNTIME_ASSETS.agentCall;

export const AGENT_CALL_RUNTIME_OUTPUT_NAME = ASSET.outputName;

export async function copyAgentCallRuntimeToOutput(extensionPath: string, outputDirectory: string): Promise<string> {
    return copyRuntimeAssetToOutput(ASSET, extensionPath, outputDirectory);
}

export async function readAgentCallRuntimeContent(extensionPath: string): Promise<string> {
    return readRuntimeAssetContent(ASSET, extensionPath);
}
