import { StringDecoder } from 'string_decoder';
import { JSONRPC_PARSE_ERROR, type JsonRpcMessage, type McpTransport } from './mcpProtocol';

/**
 * The MCP stdio transport (#632): one JSON-RPC message per line on stdin and
 * stdout, as the protocol's stdio binding defines it. Diagnostics never go
 * to stdout. A line that is not JSON is answered with a parse error.
 */

export interface StdioStreams {
    readonly input: NodeJS.ReadableStream;
    readonly output: NodeJS.WritableStream;
}

export function createStdioTransport(streams: StdioStreams = { input: process.stdin, output: process.stdout }): McpTransport {
    let handler: ((message: unknown) => void) | null = null;
    let buffer = '';
    // A character can fall across two reads.
    const decoder = new StringDecoder('utf8');
    const send = (message: JsonRpcMessage): Promise<void> => new Promise((resolve, reject) => {
        streams.output.write(`${JSON.stringify(message)}\n`, (error) => (error ? reject(error) : resolve()));
    });
    const onData = (chunk: Buffer | string): void => {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, '').trim();
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf('\n');
            if (!line) {
                continue;
            }
            let message: unknown;
            try {
                message = JSON.parse(line);
            } catch {
                void send({ jsonrpc: '2.0', id: null, error: { code: JSONRPC_PARSE_ERROR, message: 'Parse error: a line was not JSON.' } }).catch(() => undefined);
                continue;
            }
            handler?.(message);
        }
    };
    return {
        send,
        onMessage(next) {
            handler = next;
            streams.input.on('data', onData);
        },
        async close() {
            streams.input.off('data', onData);
            handler = null;
        },
    };
}
