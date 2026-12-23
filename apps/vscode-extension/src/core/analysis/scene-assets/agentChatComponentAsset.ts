import {
    SINGLE_FILE_RUNTIME_ASSETS,
    copyRuntimeAssetToOutput,
    readRuntimeAssetContent,
} from './singleFileRuntimeAssets';

// The conversation with the AI beside the virtual screen (#1202).
const ASSET = SINGLE_FILE_RUNTIME_ASSETS.agentChat;

export const AGENT_CHAT_RUNTIME_OUTPUT_NAME = ASSET.outputName;

export async function copyAgentChatRuntimeToOutput(extensionPath: string, outputDirectory: string): Promise<string> {
    return copyRuntimeAssetToOutput(ASSET, extensionPath, outputDirectory);
}

export async function readAgentChatRuntimeContent(extensionPath: string): Promise<string> {
    return readRuntimeAssetContent(ASSET, extensionPath);
}
