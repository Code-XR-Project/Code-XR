'use strict';

/**
 * A small MCP client over a child `codexr mcp` process (newline-delimited
 * JSON-RPC on stdio), for the kit's tests and manual checks.
 */
const path = require('node:path');
const { spawn } = require('node:child_process');

const KIT_BIN = path.resolve(__dirname, '..', '..', 'dist', 'codexr.js');

function startMcp({ root, env = {}, args = [], bin = KIT_BIN } = {}) {
    const child = spawn(process.execPath, [bin, 'mcp', '--root', root, ...args], {
        env: { ...process.env, CODEXR_NO_BROWSER: '1', ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pending = new Map();
    let buffer = '';
    let stderr = '';
    let nextId = 1;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line) {
                continue;
            }
            const message = JSON.parse(line);
            const waiter = pending.get(message.id);
            if (waiter) {
                pending.delete(message.id);
                waiter.resolve(message);
            }
        }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    const request = (method, params, timeoutMs = 240_000) => new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`${method} timed out. stderr:\n${stderr}`));
        }, timeoutMs);
        pending.set(id, { resolve: (message) => { clearTimeout(timer); resolve(message); } });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const call = async (name, args = {}, timeoutMs) => (await request('tools/call', { name, arguments: args }, timeoutMs)).result;
    const close = async () => {
        child.stdin.end();
        return exited;
    };
    return { child, request, call, close, stderr: () => stderr };
}

const textOf = (result) => (result?.content ?? []).map((block) => block.text).join('\n');

module.exports = { startMcp, textOf, KIT_BIN };
