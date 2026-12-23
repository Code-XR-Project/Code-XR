/**
 * What to show of a failure: the message of an error, or the value itself.
 * A rejected `window.codexr` call arrives as "Error invoking remote method
 * '<channel>': Error: <reason>" (src/bridge/ipcCalls.ts), and `String(error)`
 * adds another "Error: " in front (#579); only the reason is kept.
 */
export function errorText(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.replace(/^(Error: )?Error invoking remote method '[^']*': (Error: )?/, '');
}
