# Avatar picker (#548)

Both hosts let a person choose the avatar the others see in a collaborative XR room from a gallery of previews instead of a list of colour names:

- **Code-XR IDE**: Code-XR view → Settings → Avatar (`apps/ide/src/renderer/codexr/settingsSection.ts`).
- **VS Code extension**: `Code-XR: Choose Avatar` (`codeXR.collaboration.selectAvatar`), also the Avatar row of the COLLABORATION group, opens a webview panel (`features/collaboration/views/avatarPickerPanel.ts`, page in `avatarPickerPage.ts`).

## One source

`apps/vscode-extension/src/core/collaboration/avatarGallery.ts` (pure) holds the cards: Automatic, then `COLLABORATION_AVATARS` in order, each with its preview; the preview URI guard; and the arrow-key rule both pickers use. The IDE renderer imports that module alone through a dedicated alias (`viteConfigs.mjs`, `tsconfig.web.json`, the renderer's `no-restricted-imports` exception); the rest of `core/collaboration` stays out of the renderer. The sidecar does not import it, so it does not carry the previews.

## Previews

`core/collaboration/avatarPreviews.ts` is **generated**: WebP data URIs, 192 x 192 px, about 50 KB in total. `apps/vscode-extension/scripts/render-avatar-previews.mjs` renders the bundled avatar model (`resources/avatars/robot-expressive.glb`, CC0) in its Idle pose with Three.js in headless Chromium and tints it like `codexrAvatarRuntime.js` does (material colour lerped 0.55 towards the palette colour). Automatic is the model's grey silhouette.

Re-run it by hand when the model, the palette or the tint changes:

```bash
npm i --no-save three@0.170          # from the repository root; three is not a dependency
node apps/vscode-extension/scripts/render-avatar-previews.mjs
# Another Chromium than the one Playwright pins: CODEXR_CHROMIUM=/path/to/chrome
```

`test/collaboration/avatarGallery.test.cjs` (extension) and `test/codexrSettings.test.ts` (IDE) fail if a palette id has no preview, two cards share one, or the previews pass 80 KiB.

## Security

- IDE: images are data URIs (`img-src 'self' data:`), set only after `isAvatarPreviewUri`; colours go through CSSOM (`style.setProperty`) from the core's fixed palette.
- Extension panel: CSP `default-src 'none'; img-src data:; style-src 'nonce-…'; script-src 'nonce-…'`. Card colours are rules of the nonce'd style block (style attributes would be refused); the host accepts a posted pick only for a known avatar id (`isAvatarPickMessage`).

## Accessibility

Both galleries are a `radiogroup` of `radio` cards with roving focus: Tab reaches the selected card, the arrow keys move and wrap, Home and End jump to the ends, Enter or Space picks. In the IDE the names are localized (`codexr.settings.avatar.*` in `messages.en.ts` / `messages.es.ts`), together with the rest of the Settings section.
