import { MCP_CATALOG, MCP_CATALOG_CATEGORIES, type McpCatalogCategory, type McpCatalogEntry } from '../../../../../packages/mcp-config/src/catalog.js';
import type { VsCodeMcpSnippet } from '../../../../../packages/mcp-config/src/vscodeConfig.js';

/**
 * #709: what "Code-XR: Add MCP Server from Catalog…" shows. The catalogue
 * itself lives in packages/mcp-config, shared with the Code-XR IDE; this
 * module only turns it into QuickPick rows (one separator per category, a
 * detail line saying what each server needs) and into the explained snippet
 * shown when the entry cannot go straight into the user's mcp.json.
 * No vscode import, so the unit tests read it as is.
 */

export const CATEGORY_LABELS: Readonly<Record<McpCatalogCategory, string>> = {
    code: 'Code',
    browser: 'Browser and web',
    data: 'Databases',
    docs: 'Docs',
    productivity: 'Productivity',
    search: 'Search',
    reasoning: 'Reasoning and memory',
    design: 'Design',
};

const RUNTIME_NEEDS: Readonly<Record<McpCatalogEntry['runtime'], string>> = {
    node: 'Node.js (starts with npx)',
    python: 'uv (starts with uvx)',
    app: 'its desktop app, running',
    none: 'nothing local: it runs at the vendor',
};

/** `QuickPickItemKind.Separator`, written as its value so this module needs no vscode import. */
export const SEPARATOR_KIND = -1;

export interface CatalogPick {
    readonly label: string;
    readonly kind?: number;
    readonly description?: string;
    readonly detail?: string;
    /** The catalogue id; absent on separators. */
    readonly entryId?: string;
}

/** One line: where it runs and what it asks for, secrets named as such. */
export function needsText(entry: McpCatalogEntry): string {
    const needs = [`Needs ${RUNTIME_NEEDS[entry.runtime]}`];
    if (entry.inputs.length > 0) {
        const asks = entry.inputs.map((input) => `${input.label.en}${input.secret ? ' (secret)' : ''}${input.required ? '' : ' (optional)'}`);
        needs.push(`asks for ${asks.join(', ')}`);
    }
    return needs.join('; ');
}

/** The rows of the QuickPick: categories in the catalogue's order, each as a separator over its servers. */
export function catalogPicks(entries: readonly McpCatalogEntry[] = MCP_CATALOG): CatalogPick[] {
    const picks: CatalogPick[] = [];
    for (const category of MCP_CATALOG_CATEGORIES) {
        const inCategory = entries.filter((entry) => entry.category === category);
        if (inCategory.length === 0) {
            continue;
        }
        picks.push({ label: CATEGORY_LABELS[category], kind: SEPARATOR_KIND });
        for (const entry of inCategory) {
            picks.push({
                label: entry.name,
                description: `${entry.publisher}${entry.official ? ' · official' : ''} · ${entry.transport === 'http' ? 'remote' : 'local'}`,
                detail: `${entry.description.en} ${needsText(entry)}.${entry.note ? ` ${entry.note.en}` : ''}`,
                entryId: entry.id,
            });
        }
    }
    return picks;
}

/** Why the snippet is shown instead of being inserted into the user's mcp.json. */
export type SnippetReason = 'no-mcp' | 'not-opened' | 'comments';

const REASONS: Readonly<Record<SnippetReason, string>> = {
    'no-mcp': 'This VS Code has no MCP configuration command, so it cannot run MCP servers yet; a newer VS Code can.',
    'not-opened': 'VS Code did not open its MCP configuration (MCP may be turned off), so the entry is shown here instead.',
    comments: 'Your mcp.json has comments, which Code-XR does not rewrite, so the entry is shown here instead.',
};

/** The untitled document: a short explanation as comments, then the entry as an mcp.json of its own. */
export function snippetDocument(entry: McpCatalogEntry, snippet: VsCodeMcpSnippet, reason: SnippetReason): string {
    const body: Record<string, unknown> = { servers: { [snippet.name]: snippet.server } };
    if (snippet.inputs.length > 0) {
        body['inputs'] = snippet.inputs;
    }
    const lines = [
        `// ${entry.name} as an MCP server for VS Code (Code-XR catalogue).`,
        `// ${REASONS[reason]}`,
        `// Add "${snippet.name}" under "servers"${snippet.inputs.length > 0 ? ' and the "inputs" entries under "inputs"' : ''} of your mcp.json`,
        '// (Command Palette: "MCP: Open User Configuration", or .vscode/mcp.json in a workspace).',
    ];
    if (snippet.inputs.length > 0) {
        lines.push('// VS Code asks for each input when the server first starts, and keeps the secret ones in its secret storage.');
    }
    lines.push(`// ${needsText(entry)}. Docs: ${entry.docsUrl}`);
    return `${lines.join('\n')}\n${JSON.stringify(body, null, '\t')}\n`;
}

/** The message after the entry was inserted, unsaved, into the user's mcp.json. */
export function insertedMessage(entry: McpCatalogEntry, snippet: VsCodeMcpSnippet): string {
    const asks = snippet.inputs.length > 0 ? ' VS Code asks for its inputs when the server first starts.' : '';
    return `${entry.name} was added to your MCP configuration as "${snippet.name}". Review it and save the file to use it.${asks}`;
}
