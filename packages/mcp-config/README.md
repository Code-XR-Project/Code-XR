# @codexr/mcp-config

Model Context Protocol server configuration shared by the Code-XR IDE and the VS Code extension (#709). Every module is plain TypeScript with **no Node, DOM, Tauri or `vscode` import**; anything that touches the disk, the network or a secret store belongs to the host.

| Module | What it holds |
|---|---|
| `src/catalog.ts` | `MCP_CATALOG`: a curated list of well-known servers (GitHub, Filesystem, Git, Playwright, Chrome DevTools, Fetch, Context7, Memory, Sequential thinking, Time, Postgres, SQLite, Sentry, Linear, Notion, Figma Dev Mode, Brave Search) with publisher, English and Spanish description, category, transport, command / URL, the inputs each needs (secret env vars, paths, a bearer token) and its docs URL. `searchCatalog`, `resolveCatalogEntry` (fills the inputs, reports missing required ones). |
| `src/importConfig.ts` | `parseMcpConfig(text, existing)`: reads pasted `{"mcpServers": ...}` (Claude Desktop, Claude Code, Cursor, Windsurf), `{"servers": ...}` (VS Code `mcp.json`, `type` stdio / http / sse), a bare map or one server object. Returns each entry with its problems (errors stop it, warnings inform), skips duplicates of existing servers, and returns env values so the host can store them as secrets. |
| `src/jsonc.ts` | Lenient JSON: comments, trailing commas, a fragment pasted without its braces. |
| `src/vscodeConfig.ts` | A catalogue entry as a VS Code `mcp.json` server plus `promptString` inputs (secrets with `password: true`, so VS Code keeps them in its secret storage and nothing secret is written to the file); `addToVsCodeMcpJson` for plain-JSON files. |

Rules the catalogue keeps (checked by the tests): unique ids and monograms, `npx` for Node servers and `uvx` for Python ones, every `${key}` argument placeholder backed by an `arg` input, remote servers only take a bearer token, docs over https. Package names and URLs come from each project's README; never add an entry from memory.

## Consumers

- **Code-XR IDE** (`apps/ide`): imported as `@codexr/mcp-config/<module>.ts` (alias in `scripts/viteConfigs.mjs`, `tsconfig.*.json` and the unit-test loader). The MCP panel (`src/renderer/agents/mcpSection.ts`) shows the catalogue and the import dialog; the main process (`src/main/agents/mcp/mcpRegistry.ts`) parses imports again itself, since the page is not trusted.
- **VS Code extension**: not wired into a command yet. The extension compiles `src/` as CommonJS with `rootDir: src` (tsc and ts-loader), while this package is ESM TypeScript with `.ts` import specifiers (what the IDE and Node's type stripping need), so importing it from `src/` needs a build decision first: either a `paths` alias plus `rewriteRelativeImportExtensions` and a wider `rootDir`, or a webpack-only alias with the type declarations generated as the IDE does for the extension's core. The planned "Code-XR: Add MCP Server from Catalog…" command (QuickPick over `MCP_CATALOG`, then `vsCodeSnippet` + `addToVsCodeMcpJson` into the user or workspace `mcp.json`, opened unsaved for the person to review) only needs those two calls once the import works. The extension's unit run already exercises the package (`apps/vscode-extension/test/mcp_config/mcpConfigPackage.test.cjs`).

Tests live with the IDE (`apps/ide/test/mcpConfig.test.ts`).
