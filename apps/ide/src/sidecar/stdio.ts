/**
 * #482: the sidecar's stdout is the JSON-RPC channel to the Rust core, so
 * nothing else may write there. This module, imported first by the entry,
 * keeps the real stdout writer for the protocol and sends everything else
 * (console.log of the main-process code, child output, warnings) to stderr,
 * which the core passes through to its own stderr.
 */
const protocolWrite = process.stdout.write.bind(process.stdout);

process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

/** Writes one protocol line (a JSON message) to the real stdout. */
export function writeProtocolLine(line: string): void {
    protocolWrite(`${line}\n`);
}
