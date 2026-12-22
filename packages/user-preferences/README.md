# @codexr/user-preferences

User preferences that both hosts offer (#714), defined once: key, type, default, options, labels and validation. Plain JavaScript (`// @ts-check`) with a hand-written declaration file beside it, so the VS Code extension's compiler (CommonJS, `rootDir: src`) and the Code-XR IDE's (Vite, bundler resolution) both consume it without a build step. No Node, DOM or `vscode` import.

| Module | What it holds |
|---|---|
| `src/scenePreferences.js` (+ `.d.ts`) | The XR scene's voice defaults (`voice.enabled`, `voice.language`, `voice.engine`, `voice.aiInterpretation`), how Agent Flow starts (`agentFlow.*`, #1154), `scenePreferencesPayload` (what the core writes into every scene as `#codexr-scene-preferences`), and `extensionConfigurationProperties` (what the extension's `package.json` must contribute under `codeXR.*`) |

## Consumers

- **Code-XR IDE**: `@codexr/user-preferences/<module>.js` (alias in `scripts/viteConfigs.mjs`, `tsconfig.*.json` and the unit-test loader). `shared/settings.ts` maps each entry into a setting of the same key (category Voice); the main process hands the payload to the core on start-up and on every change.
- **VS Code extension**: contributes each entry as `codeXR.<key>` (a unit test compares `package.json` with `extensionConfigurationProperties`), reads them and hands the payload to the core on activation and on every configuration change.
- **Claude Code plugin** (`apps/agent-kit`): offers the `agentFlow.*` ones in Claude Code's `/config` (`src/settings/kitSettings.ts`) and pushes a change to the open scene.
- **Core** (`apps/vscode-extension/src/core/charts/scenePreferences.ts`): keeps the payload opaque and writes it into each generated scene; the voice runtime (`templates/components/codexr/voice/codexrVoiceRuntime/registration.js`) and the Agent Flow runtime (`agentFlowRuntime/hostPreferences.js`) read it when they mount.

Values reach scenes loaded after a change. Each host also calls `pushScenePreferences` on a change, which Agent Flow follows in the scenes already open.
