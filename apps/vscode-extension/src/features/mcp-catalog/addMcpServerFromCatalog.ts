import { catalogEntry } from '../../../../../packages/mcp-config/src/catalog.js';
import { addToVsCodeMcpJson, vsCodeMcpJsonNames, vsCodeSnippet } from '../../../../../packages/mcp-config/src/vscodeConfig.js';
import { catalogPicks, insertedMessage, snippetDocument, type CatalogPick, type SnippetReason } from './mcpCatalogPicks';

/**
 * #709: "Code-XR: Add MCP Server from Catalog…". The person picks a server
 * from the shared catalogue (packages/mcp-config); on a VS Code with MCP the
 * entry is inserted into the user's mcp.json, opened by VS Code's own
 * command, as an unsaved edit for the person to review and save; otherwise
 * (no MCP in this VS Code, the file did not open, the file has comments) the
 * entry is shown in an untitled document with a short explanation.
 *
 * Nothing is ever saved or written to disk here: the only change is an edit
 * in an open editor, which the person saves or discards. Secrets never pass
 * through Code-XR either: the entry declares them as VS Code `promptString`
 * inputs (`password: true`), which VS Code asks for when the server starts.
 */

/** VS Code's command for the user's MCP configuration (src/vs/workbench/contrib/mcp/common/mcpCommandIds.ts). */
export const OPEN_USER_MCP_JSON_COMMAND = 'workbench.mcp.openUserMcpJson';

/** An editor holding the user's mcp.json, as the flow needs it. */
export interface McpJsonEditor {
    readonly text: string;
    /** Replaces the whole text as an unsaved edit and puts the cursor on `focus`; false when the editor refused it. */
    replace(text: string, focus: string): Promise<boolean>;
}

export interface AddFromCatalogDeps {
    pick(items: CatalogPick[]): Promise<CatalogPick | undefined>;
    hasCommand(id: string): Promise<boolean>;
    /** Runs the open command and returns the editor it opened, or undefined when no mcp.json editor came up. */
    openUserMcpJson(): Promise<McpJsonEditor | undefined>;
    showUntitled(content: string): Promise<void>;
    info(message: string): void;
}

export type AddFromCatalogOutcome =
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'inserted'; readonly entryId: string; readonly name: string }
    | { readonly kind: 'snippet'; readonly entryId: string; readonly reason: SnippetReason };

export async function addMcpServerFromCatalog(deps: AddFromCatalogDeps): Promise<AddFromCatalogOutcome> {
    const picked = await deps.pick(catalogPicks());
    const entry = picked?.entryId ? catalogEntry(picked.entryId) : undefined;
    if (!entry) {
        return { kind: 'cancelled' };
    }
    let reason: SnippetReason = 'no-mcp';
    let taken: { servers: string[]; inputs: string[] } = { servers: [], inputs: [] };
    if (await deps.hasCommand(OPEN_USER_MCP_JSON_COMMAND)) {
        reason = 'not-opened';
        const editor = await deps.openUserMcpJson();
        if (editor) {
            taken = vsCodeMcpJsonNames(editor.text);
            const snippet = vsCodeSnippet(entry, taken.servers, taken.inputs);
            const next = addToVsCodeMcpJson(editor.text, snippet);
            if (next === null) {
                reason = 'comments';
            } else if (await editor.replace(next, `"${snippet.name}": {`)) {
                deps.info(insertedMessage(entry, snippet));
                return { kind: 'inserted', entryId: entry.id, name: snippet.name };
            }
        }
    }
    await deps.showUntitled(snippetDocument(entry, vsCodeSnippet(entry, taken.servers, taken.inputs), reason));
    return { kind: 'snippet', entryId: entry.id, reason };
}
