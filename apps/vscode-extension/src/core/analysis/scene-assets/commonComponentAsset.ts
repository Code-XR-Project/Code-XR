import { assembleRuntimeContent, writeAssembledRuntimeToOutput } from './runtimeAssembly';

export const CODEXR_COMMON_RUNTIME_OUTPUT_NAME = 'codexrCommonRuntime.js';

export async function copyCodeXrCommonRuntimeToOutput(extensionPath: string, outputDirectory: string): Promise<string> {
    return writeAssembledRuntimeToOutput(extensionPath, 'common', CODEXR_COMMON_RUNTIME_OUTPUT_NAME, outputDirectory);
}

export async function readCodeXrCommonRuntimeContent(extensionPath: string): Promise<string> {
    return assembleRuntimeContent(extensionPath, 'common', CODEXR_COMMON_RUNTIME_OUTPUT_NAME);
}
