# @codexr/connectors

What "connected" means, defined once for both hosts (#708, #782). Plain JavaScript (`// @ts-check`) with a hand-written declaration file beside each module, so the VS Code extension's compiler (CommonJS, `rootDir: src`) and the Code-XR IDE's (Vite, bundler resolution) both consume it without a build step. No Node, DOM or `vscode` import: the hosts inject the file probes and every user-facing string.

| Module | What it holds |
|---|---|
| `src/connectorStatus.js` (+ `.d.ts`) | The status of an AI agent, a model provider and an MCP server as a dot tone, a health (connected / attention / idle) and a word key the host translates; the summary counts and their text; the filter; monograms |
| `src/cliAgents.js` (+ `.d.ts`) | Claude Code, Codex and Gemini CLI as command-line tools: their command, the vendor's install and sign-in commands, and `detectCliAgent`, which finds the command on PATH and looks for evidence of a sign-in (a credentials file or a key variable exists; nothing is read, run or sent) |

## Consumers

The IDE imports `@codexr/connectors/<module>.js` (the npm workspace link; `exports` maps it to `src/`). The extension imports the file by relative path, like `packages/user-preferences`, because its compiler's `rootDir` is `src`.

- **Code-XR IDE**: `renderer/connectors/connectorsModel.ts` maps the word keys to its i18n catalogue (the Connectors page); `main/agentSessions/agentCatalog.ts` looks commands up on PATH with `findOnPath`.
- **VS Code extension**: `features/ai-agents/services/connectorsStatus.ts` builds the read-only "Connectors" group of the AI AGENTS view with `detectCliAgent` and the same status mapping.
