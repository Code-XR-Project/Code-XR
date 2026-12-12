import { assembleRuntimeContent, writeAssembledRuntimeToOutput } from './runtimeAssembly';

export const FUTURES_RUNTIME_OUTPUT_NAME = 'futuresRuntime.js';

// The Alternative futures runtime is a multi-part runtime (see runtimeAssembly.ts): its
// source lives as ordered parts under futures/futuresRuntime/.
export async function copyFuturesRuntimeToOutput(
    extensionPath: string,
    outputDirectory: string,
): Promise<string> {
    return writeAssembledRuntimeToOutput(
        extensionPath, 'futures', FUTURES_RUNTIME_OUTPUT_NAME, outputDirectory,
    );
}

export async function readFuturesRuntimeContent(extensionPath: string): Promise<string> {
    return assembleRuntimeContent(extensionPath, 'futures', FUTURES_RUNTIME_OUTPUT_NAME);
}
