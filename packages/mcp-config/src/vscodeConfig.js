// Plain JavaScript with its types declared in vscodeConfig.d.ts, so the VS Code extension's
// compiler (CommonJS, rootDir src) and the Code-XR IDE's (Vite) both consume it without a build step.
import { stripJsonc } from './jsonc.js';

export function vsCodeSnippet(entry, takenNames = [], takenInputIds = []) {
    const name = uniqueKey(entry.id, takenNames);
    const inputs = [];
    const inputId = (key) => {
        return uniqueKey(`${entry.id}-${key.toLowerCase().replace(/_/g, '-')}`, [...takenInputIds, ...inputs.map((input) => input.id)]);
    };
    const ids = new Map();
    for (const input of entry.inputs) {
        const id = inputId(input.key);
        ids.set(input.key, id);
        inputs.push({ type: 'promptString', id, description: `${entry.name}: ${input.label.en}`, ...(input.secret ? { password: true } : {}) });
    }
    if (entry.transport === 'http') {
        const token = entry.inputs.find((input) => input.kind === 'token');
        const tokenId = token ? ids.get(token.key) : undefined;
        return {
            name,
            server: { type: 'http', url: entry.url ?? '', ...(tokenId ? { headers: { Authorization: `Bearer \${input:${tokenId}}` } } : {}) },
            inputs,
        };
    }
    const env = {};
    for (const input of entry.inputs) {
        if (input.kind === 'env') {
            env[input.key] = `\${input:${ids.get(input.key) ?? input.key}}`;
        }
    }
    const args = (entry.args ?? []).map((arg) => arg.replace(/\$\{([a-zA-Z0-9_-]+)\}/g, (match, key) => {
        const id = ids.get(key);
        return id ? `\${input:${id}}` : match;
    }));
    return {
        name,
        server: { type: 'stdio', command: entry.command ?? '', args, ...(Object.keys(env).length > 0 ? { env } : {}) },
        inputs,
    };
}

/**
 * Adds a snippet to the text of an `mcp.json` (an empty file included) and
 * returns the new text. Only plain JSON is rewritten structurally (trailing
 * commas, which VS Code accepts, are fine); a file with comments is refused
 * (null) so the host can show the snippet instead of destroying the
 * person's comments.
 */
export function addToVsCodeMcpJson(fileText, snippet) {
    let root = {};
    if (fileText.trim()) {
        if (/\/\/|\/\*/.test(fileText.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) {
            return null;
        }
        try {
            const parsed = JSON.parse(stripJsonc(fileText));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return null;
            }
            root = parsed;
        } catch {
            return null;
        }
    }
    const servers = root['servers'] && typeof root['servers'] === 'object' && !Array.isArray(root['servers']) ? root['servers'] : {};
    const inputs = Array.isArray(root['inputs']) ? root['inputs'] : [];
    const next = {
        ...root,
        inputs: [...inputs, ...snippet.inputs],
        servers: { ...servers, [snippet.name]: snippet.server },
    };
    if (snippet.inputs.length === 0 && inputs.length === 0) {
        delete next.inputs;
    }
    return `${JSON.stringify(next, null, '\t')}\n`;
}

/** The server names and input ids an `mcp.json` text already uses (empty when it cannot be read). */
export function vsCodeMcpJsonNames(fileText) {
    try {
        const parsed = JSON.parse(stripJsonc(fileText));
        return {
            servers: parsed.servers && typeof parsed.servers === 'object' ? Object.keys(parsed.servers) : [],
            inputs: Array.isArray(parsed.inputs) ? parsed.inputs.map((input) => (input && typeof input === 'object' ? String(input.id ?? '') : '')).filter(Boolean) : [],
        };
    } catch {
        return { servers: [], inputs: [] };
    }
}

function uniqueKey(base, taken) {
    const set = new Set(taken);
    let key = base;
    for (let index = 2; set.has(key); index++) {
        key = `${base}-${index}`;
    }
    return key;
}
