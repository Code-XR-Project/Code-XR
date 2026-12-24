/** What to show of a failure: an error's message (without the "Error: " `String(error)` puts in front), or the value itself. */
export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
