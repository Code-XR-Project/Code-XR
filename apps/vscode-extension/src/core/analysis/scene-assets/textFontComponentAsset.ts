import { assembleRuntimeContent, writeAssembledRuntimeToOutput } from './runtimeAssembly';

export const TEXT_FONT_RUNTIME_OUTPUT_NAME = 'codexrTextFontRuntime.js';

// The scenes' text font (#664) is a multi-part runtime (see runtimeAssembly.ts):
// the MSDF atlas, generated offline by scripts/fonts/build-text-font-atlas.mjs,
// plus the part that makes it A-Frame's default text font. Loaded first by
// every A-Frame page (the XR scenes and the DOM scene).
export async function copyTextFontRuntimeToOutput(
    extensionPath: string,
    outputDirectory: string,
): Promise<string> {
    return writeAssembledRuntimeToOutput(
        extensionPath, 'text-font', TEXT_FONT_RUNTIME_OUTPUT_NAME, outputDirectory,
    );
}

export async function readTextFontRuntimeContent(extensionPath: string): Promise<string> {
    return assembleRuntimeContent(extensionPath, 'text-font', TEXT_FONT_RUNTIME_OUTPUT_NAME);
}
