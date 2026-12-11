import * as path from 'path';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { addMcpServerFromCatalog, OPEN_USER_MCP_JSON_COMMAND, type AddFromCatalogDeps, type McpJsonEditor } from '../addMcpServerFromCatalog';
import { SEPARATOR_KIND, type CatalogPick } from '../mcpCatalogPicks';

/**
 * #709: "Code-XR: Add MCP Server from Catalog…" (the flow is in
 * ../addMcpServerFromCatalog.ts). This file only adapts it to the vscode
 * API: the QuickPick, VS Code's own command that opens the user mcp.json
 * (feature-detected: MCP arrived after this extension's 1.98 engine floor),
 * an unsaved edit in that editor, and the untitled fallback document.
 */

export const ADD_MCP_SERVER_FROM_CATALOG_COMMAND = 'codeXR.mcp.addServerFromCatalog';

/** The editor VS Code just opened, when it holds an mcp.json. */
export function mcpJsonEditorOf(editor: vscode.TextEditor | undefined, api: typeof vscode = vscode): McpJsonEditor | undefined {
    if (!editor || path.posix.basename(editor.document.uri.path) !== 'mcp.json') {
        return undefined;
    }
    return {
        text: editor.document.getText(),
        async replace(text, focus) {
            const document = editor.document;
            const whole = new api.Range(document.positionAt(0), document.positionAt(document.getText().length));
            if (!(await editor.edit((builder) => builder.replace(whole, text)))) {
                return false;
            }
            const at = text.indexOf(focus);
            if (at >= 0) {
                const position = document.positionAt(at);
                editor.selection = new api.Selection(position, position);
                editor.revealRange(new api.Range(position, position), api.TextEditorRevealType.InCenter);
            }
            return true;
        },
    };
}

export function vscodeCatalogDeps(api: typeof vscode = vscode): AddFromCatalogDeps {
    return {
        async pick(items) {
            const rows = items.map((item) => (item.kind === SEPARATOR_KIND ? { ...item, kind: api.QuickPickItemKind.Separator } : item));
            const picked = await api.window.showQuickPick(rows as (vscode.QuickPickItem & CatalogPick)[], {
                title: 'Add MCP Server from Catalog',
                placeHolder: 'Pick a server to add to your VS Code MCP configuration (you review the entry before saving)',
                matchOnDescription: true,
                matchOnDetail: true,
            });
            return picked;
        },
        async hasCommand(id) {
            return (await api.commands.getCommands(true)).includes(id);
        },
        async openUserMcpJson() {
            // `legacy: true` asks newer VS Code for its own user mcp.json rather than a picker of user files; older ones ignore it.
            await api.commands.executeCommand(OPEN_USER_MCP_JSON_COMMAND, { legacy: true });
            return mcpJsonEditorOf(api.window.activeTextEditor, api);
        },
        async showUntitled(content) {
            const document = await api.workspace.openTextDocument({ language: 'jsonc', content });
            await api.window.showTextDocument(document, { preview: false });
        },
        info(message) {
            void api.window.showInformationMessage(message);
        },
    };
}

export function getMcpCatalogCommandRegistrations(): ExtensionCommandRegistration[] {
    return [{
        id: ADD_MCP_SERVER_FROM_CATALOG_COMMAND,
        module: 'MCP_CATALOG',
        description: 'Add a well-known MCP server from the Code-XR catalogue to the VS Code MCP configuration, for review before saving',
        handler: async () => {
            await addMcpServerFromCatalog(vscodeCatalogDeps());
        },
        errorMessage: 'The MCP server could not be added',
    }];
}
