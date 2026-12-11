import { assembleRuntimeContent, writeAssembledRuntimeToOutput } from './runtimeAssembly';

export const FORECAST_RUNTIME_OUTPUT_NAME = 'forecastRuntime.js';

// The Code Forecast runtime is a multi-part runtime (see runtimeAssembly.ts): its
// source lives as ordered parts under forecast/forecastRuntime/.
export async function copyForecastRuntimeToOutput(
    extensionPath: string,
    outputDirectory: string,
): Promise<string> {
    return writeAssembledRuntimeToOutput(
        extensionPath, 'forecast', FORECAST_RUNTIME_OUTPUT_NAME, outputDirectory,
    );
}

export async function readForecastRuntimeContent(extensionPath: string): Promise<string> {
    return assembleRuntimeContent(extensionPath, 'forecast', FORECAST_RUNTIME_OUTPUT_NAME);
}
