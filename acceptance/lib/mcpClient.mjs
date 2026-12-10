// A minimal MCP client over stdio (JSON-RPC, one message per line), enough to
// call the Code-XR MCP server the IDE hands every agent chat (AF10) exactly as
// an agent would: initialize, list the tools, call one.
import { spawn } from 'node:child_process';

export class McpStdioClient {
    /** @param {string} command @param {string[]} args */
    static async start(command, args, { env = process.env } = {}) {
        const client = new McpStdioClient(spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env }));
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codexr-acceptance', version: '1' } });
        client.notify('notifications/initialized');
        return client;
    }

    constructor(child) {
        this.child = child;
        this.pending = new Map();
        this.nextId = 0;
        this.stderr = '';
        let buffer = '';
        child.stdout.on('data', (chunk) => {
            buffer += chunk;
            let index;
            while ((index = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (!line) { continue; }
                let message;
                try { message = JSON.parse(line); } catch { continue; }
                this.pending.get(message.id)?.(message);
                this.pending.delete(message.id);
            }
        });
        child.stderr.on('data', (chunk) => { this.stderr += chunk; });
    }

    request(method, params, timeoutMs = 30000) {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method}: no answer in ${timeoutMs} ms ${this.stderr.slice(-300)}`)); }, timeoutMs);
            this.pending.set(id, (message) => {
                clearTimeout(timer);
                if (message.error) { reject(new Error(`${method}: ${message.error.message}`)); } else { resolve(message.result); }
            });
            this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
    }

    notify(method, params) {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
    }

    async tools() { return (await this.request('tools/list', {})).tools.map((tool) => tool.name); }

    /** A tool's text answer. */
    async call(name, args = {}) {
        const result = await this.request('tools/call', { name, arguments: args });
        return (result.content || []).map((part) => part.text || '').join('\n');
    }

    close() { this.child.kill(); }
}
