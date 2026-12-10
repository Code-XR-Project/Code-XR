import { assembleRuntimeContent, writeAssembledRuntimeToOutput } from './runtimeAssembly';

export const VOICE_RUNTIME_OUTPUT_NAME = 'codexrVoiceRuntime.js';

// Voice commands in the XR scene (#619): push-to-talk, the typed command box
// and the command grammar. A multi-part runtime (see runtimeAssembly.ts): its
// source lives as ordered parts under voice/codexrVoiceRuntime/.
export async function copyVoiceRuntimeToOutput(
    extensionPath: string,
    outputDirectory: string,
): Promise<string> {
    return writeAssembledRuntimeToOutput(
        extensionPath, 'voice', VOICE_RUNTIME_OUTPUT_NAME, outputDirectory,
    );
}

export async function readVoiceRuntimeContent(extensionPath: string): Promise<string> {
    return assembleRuntimeContent(extensionPath, 'voice', VOICE_RUNTIME_OUTPUT_NAME);
}
