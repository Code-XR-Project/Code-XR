# @codexr/mcp-config

Model Context Protocol server configuration shared by the Code-XR IDE and the VS Code extension (#709). Every module is plain JavaScript with a hand-written declaration file beside it (`<module>.js` + `<module>.d.ts`, the same arrangement as `packages/user-preferences`), so the VS Code extension's compiler (CommonJS, `rootDir: src`) and the Code-XR IDE's (Vite, bundler resolution) both consume it without a build step. **No Node, DOM, Tauri or `vscode` import**; anything that touches the disk, the network or a secret store belongs to the host.

| Module | What it holds |
|---|---|
| `src/catalog.js` (+ `.d.ts`) | `MCP_CATALOG`: a curated list of well-known servers (GitHub, Filesystem, Git, Playwright, Chrome DevTools, Fetch, Context7, Memory, Sequential thinking, Time, Postgres, SQLite, Sentry, Linear, Notion, Figma Dev Mode, Brave Search) with publisher, English and Spanish description, category, transport, command / URL, the inputs each needs (secret env vars, paths, a bearer token) and its docs URL. `searchCatalog`, `resolveCatalogEntry` (fills the inputs, reports missing required ones). |
| `src/importConfig.js` (+ `.d.ts`) | `parseMcpConfig(text, existing)`: reads pasted `{"mcpServers": ...}` (Claude Desktop, Claude Code, Cursor, Windsurf), `{"servers": ...}` (VS Code `mcp.json`, `type` stdio / http / sse), a bare map or one server object. Returns each entry with its problems (errors stop it, warnings inform), skips duplicates of existing servers, and returns env values so the host can store them as secrets. |
| `src/jsonc.js` (+ `.d.ts`) | Lenient JSON: comments, trailing commas, a fragment pasted without its braces. |
| `src/vscodeConfig.js` (+ `.d.ts`) | A catalogue entry as a VS Code `mcp.json` server plus `promptString` inputs (secrets with `password: true`, so VS Code keeps them in its secret storage and nothing secret is written to the file); `addToVsCodeMcpJson` for plain-JSON files. |

Rules the catalogue keeps (checked by the tests): unique ids and monograms, `npx` for Node servers and `uvx` for Python ones, every `${key}` argument placeholder backed by an `arg` input, remote servers only take a bearer token, docs over https. Package names and URLs come from each project's README; never add an entry from memory.

## Consumers

- **Code-XR IDE** (`apps/ide`): imported as `@codexr/mcp-config/<module>.js` (alias in `scripts/viteConfigs.mjs`, `tsconfig.*.json` and the unit-test loader, which marks the package's files as ES modules). The MCP panel (`src/renderer/agents/mcpSection.ts`) shows the catalogue and the import dialog; the main process (`src/main/agents/mcp/mcpRegistry.ts`) parses imports again itself, since the page is not trusted.
- **VS Code extension** (`apps/vscode-extension`): imported by relative path (`../../../../../packages/mcp-config/src/<module>.js`), exactly as `user-preferences` is; tsc reads the `.d.ts`, webpack bundles the `.js`. The command *Code-XR: Add MCP Server from Catalog…* (`src/features/mcp-catalog/`) lists `MCP_CATALOG` in a QuickPick grouped by category and, on a VS Code with MCP support, opens the user `mcp.json` (`workbench.mcp.openUserMcpJson`) and inserts `vsCodeSnippet` with `addToVsCodeMcpJson` as an unsaved edit for the person to review and save; on an older VS Code, or when that file has comments, it shows the snippet in an untitled JSON document with a short explanation instead. It never writes the file itself. Tests: `test/mcp_config/`.

Tests live with the IDE (`apps/ide/test/mcpConfig.test.ts`).
