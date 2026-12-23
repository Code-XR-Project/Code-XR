# SRV: servers, sharing, collaboration, hosts

Tree audited: `the audited tree`. Read-only; nothing there was edited. No test suite was run: the only checks run were `tsc --noEmit` on the extension and a `git merge-tree` re-merge of the preview merges.
Short paths: `core/`, `features/`, `app/` = `apps/vscode-extension/src/...`; `kit/` = `apps/agent-kit/`; `ide/` = `apps/ide/`.
Confidence: C = confirmed in the code / by grep; P = probable, checked by reading only.

Answer to the main question: most of the sharing logic is already shared (terms, QR, tunnel, invitations, people, expulsion). What each host still writes alone is: opening to the LAN (SRV-2), the state of a share (SRV-6), the order in which things stop (SRV-5), following who is in a room (SRV-4) and starting the core without VS Code (SRV-7).

---

## SRV-1. The preview merge dropped half of Active Servers | bug (merge) | C | do first
**Where:** `features/active-servers/views/handleServerActions.ts`, `features/active-servers/views/activeServerItems.ts`, `test/servers/serverActionHandlers.test.cjs`, `test/servers/fixtures/serverActionHandlers.transcripts.json`, `test/tooling/guardrail-baseline.json`. Merge commit `e1505b8cc` (parents `afd1dbc59`, `156b70de7`).
**Evidence:** re-merging both parents gives conflicts in these 5 files, and the committed result equals parent 2 whole. Lost from parent 1 (#1217, #1219, #1220, #1226):
- handlers `openWhereLaunched`, `toggleLan`, `toggleGuestChat`. `activeServersCommands.ts:17,22,28` still registers commands for them, and line 153 calls `ServerActionHandlers[command.action]`, so the three commands throw at run time.
- `codeXR.activeServers.open` is also what the core's `openServer` signal runs (`app/host/vscodeHost.ts`, `signalToCommand`), so "show the running server" fails too.
- the `confirmSharing()` question before `startRemoteAccess`: a server is now shared with the internet without the consent text.
- `copyUrl` / `copyLanUrl` with the keyed link. They now build `http(s)://<ip>:<port>` (`handleServerActions.ts:94,143`, `activeServerItems.ts:173`), but servers bind 127.0.0.1 and the network needs the key: the copied address opens nothing.
- the "Local network: closed" and guest-chat rows (`test/servers/lanLinks.test.cjs:128` still expects the first).
- **the tree does not compile:** `activeServersCommands.ts(153,27): TS7053 Property 'openWhereLaunched' does not exist`.
Merge `cb0b7c537` likewise took parent 2 whole for `templates/components/COMPONENTS.md` and `guardrail-baseline.json`: check them in the real merge. `afd1dbc59` is clean.
**Change:** resolve these files by hand. Start from `git show e1505b8cc^1:<path>` and add what parent 2 brought (CONNECTION_LABELS, `keptOut`, `request.code`, the removal wording). Regenerate the guardrail baseline and transcripts from the result.
**Consequence for the clean-up:** any dead-code list made on this tree is wrong for `confirmSharing`, `confirmGuestsReadChat`, `RemoteAccessManager.setGuestsReadChat`, `openServerWhereLaunched`. They are ALIVE; do not delete.
**Risk:** high if skipped. **Tests:** activeServersCommands, serverActionHandlers, lanLinks (take both sides' cases). **Size:** 2 files by hand, about 150 lines.

## SRV-2. Opening a scene to the local network is written twice | duplicate | C
**Where:** core `core/server/lanLinks.ts` (`openToLan`, `closeToLan`, `LanLink`); kit `kit/src/runtime/kitRuntime.ts` (`openForHeadset` ~627-655, `closeNetwork`, `networkCertificate`, `headsetAccess` ~838-859, type `HeadsetAccess`).
**Evidence:** same URL builder (`at(host)`), same split into best address and others, same `named`, same "not on any network" sentence (core exports it as `NO_NETWORK`), same key creation, both ending in `serverInstance.openToNetwork`. The kit never calls `registry.updateLanLink`, so the core's `server.lan` stays null for its scenes.
**Change:** `openToLan(serverId, { addresses?, key?, certificate? })`, returning also `problem` (the core drops it today). The kit keeps only: mapping to `AgentActionError`, its key, and "close first if the certificate changed".
**What could break:** (a) the kit's key survives a change of scene until the network is closed; the core's lives with `server.lan`: pass the key in. (b) the kit passes the certificate of its settings; the extension lets the server choose: the option must stay `undefined`, not a default. (c) setting `server.lan` fires a registry event that `SceneShare` listens to: it only compares `remoteAccess`, so harmless, but check.
**Risk:** medium. **Tests:** lanLinks.test.cjs (real servers), networkListener.test.cjs, kit share.test.cjs:74. kit launcherCommands.test.cjs fakes the runtime, so it does NOT cover `openForHeadset`: write a characterization first (same key after a scene change, new key after off, reopen on a certificate change, `problem` returned). **Size:** -50 lines.

## SRV-3. The IDE's "turn the setting on for one share" is zombie | dead + stale | C
**Where:** `ide/src/main/analysis/sceneShare.ts:59-97` (`SerialQueue` doc, `ShareOnceDeps`, `startShareOnce`); `ide/src/main/analysis/analysisService.ts:62-68, 117, 170-184, 500, 515`.
**Evidence:** the comments say the core refuses `startSharing` unless the setting is on. Since #1226 (`2102be9f6`), `startSharing` does not check it; `autoStartSharing` is the only gate that reads it (`remoteAccessManager.ts:111-160, 317`). Turning it on now creates the very race the queue protects from. Side effect: if the person declines the cloudflared download, `declined()` sees `enabled: true` and shows "'Internet link with every analysis' was turned off... from Active Servers" in the IDE, which has no such setting.
**Change:** call `manager.startSharing(serverId)` directly; delete `startShareOnce`. Keep `prepareServerSettings` forcing the setting off (it still means "share every new server"). Keep `SerialQueue`: launches use it. Whether shares still go through it is a separate decision; keeping them there changes nothing.
**What could break:** only that wrong notice disappears. **Risk:** low. **Tests:** ide sceneShare.test.ts:90-114 pins the function being removed; replace with "a share never touches the setting". **Size:** -40 lines.

## SRV-4. The same server interface is declared five times; "who is in the room" is followed twice | duplicate | C
**Where:** the real type is `ActiveServerRuntime` (`core/server/registry/activeServerModel.ts:77`). Copies: `RemoteCapableServer` (`remoteAccessManager.ts:50`), `PairingAuthority` and `ParticipantHostRuntime` (`handleServerActions.ts:28,34`), `ParticipantAwareServer` (`ActiveServersSectionProvider.ts:12`), `ParticipantHost` (`ide/src/main/codexr/serversService.ts:26`; its comment "the registry's runtime type does not declare it" is false).
Same bookkeeping twice: `ActiveServersSectionProvider.reconcileParticipantSubscriptions` (179-199) and `serversService.followParticipants` (171-190).
**Change:** add `createInvitation`, `setRemotePublicUrl`, `endRemoteSessions` to `ActiveServerRuntime`, delete the copies and casts. Add one `followParticipants(onChange): dispose` in `core/server/registry/`.
**What could break:** the IDE swallows a throwing server (try/catch) and debounces; keep both in the helper / IDE. Keep "capable or not" run-time checks: test doubles are partial.
**Risk:** low (types) / medium (helper). **Tests:** serverActionHandlers, activeServersCommands, ide codexrServers.test.ts. No test found naming the subscription bookkeeping: characterize add / remove / re-add first. **Size:** -60 lines.

## SRV-5. Each host writes the stop order; some paths skip it | duplicate | C (code), P (effect)
**Where:** "tunnel first, then server" in `handleServerActions.stopServer/stopAllServers`, `ide/.../analysisService.ts:473, 559, 602`, kit `stopScene/closeScene/dispose` (~735-812; `sharing.stop` is called twice in `stopScene`). NOT done in `launchPipeline.ts:303`, `serverWatcherIntegration.ts:160`, `activeAnalyses.ts:75` (default stopper, used by the extension's Active Analyses), nor awaited in `analysisService.ts:969`.
**Evidence:** `ServerControl.stopServer` knows nothing of the share. `RemoteAccessManager` reacts to `serverRemoved`, after the server is gone, so the pause that lets guests receive the goodbye (`closeToGuests`, `GOODBYE_MS`) cannot help. The room does send `session-ended` on dispose, but `closeAllConnections()` follows at once; whether that frame crosses the tunnel was not measured.
**Change:** a "before stop" hook on `ServerControl` that `RemoteAccessManager` registers (no import from server to remote-access), then remove the per-host calls.
**What could break:** stopping a shared server with guests takes `GOODBYE_MS` longer on the three paths; `stopAllServers` must run the hook in parallel; the tunnel must not end twice with two notices (`notify=false`). This is a small behaviour change: own commit and a CHANGELOG line.
**Risk:** medium. **Tests:** serverLifecycle.test.cjs, kit share.test.cjs:179, kit lifecycle.test.cjs. Write first: "a shared server stopped by each path ends its share before its listener". **Size:** about +25/-25.

## SRV-6. The state of one share is kept in two places | duplicate | C
**Where:** kit `sceneShare.ts` `Share.{url, advice, chat}` vs the registry's `remoteAccess.{invitationUrl, linkAdvice, guestsReadChat}` (`remoteAccessModel.ts`).
**Evidence:** `SceneShare.showChat` calls `server.setRemoteChatVisible` directly instead of `RemoteAccessManager.setGuestsReadChat`, so `guestsReadChat` is never set for the kit. `setRemoteChatVisible(false)` runs both in `SceneShare.start` and in `startSharing`.
**Change:** read url and advice from the registry, use `setGuestsReadChat`. Keep in the kit what is really its own: followers, notices, the three automatic new codes (the extension asks instead: a host decision).
**What could break:** `showChat` with no share is silent today; `setGuestsReadChat` throws. The extra registry event must not produce a notice; `advice` must still be compared with its previous value.
**Risk:** low-medium. **Tests:** kit share.test.cjs:47, 102, 179. **Size:** -15 lines.

## SRV-7. Starting the core without VS Code is written twice | duplicate | C
**Where:** kit `kitRuntime.ts` constructor + `initialize` (~215-275); `ide/.../analysisService.ts:135-184` + `ide/src/main/core/coreRuntime.ts:58`.
**Evidence:** both build a `CoreContext` from host paths, bind 127.0.0.1, initialize the same four singletons, set a launch notifier, and store `launch: {openMode: 'lateralPanel', autoOpen: true}` plus `remoteAccess.enabled = false`. `lateralPanel` is used to mean "plain HTTP, and call me when it is up".
**Change:** `core/host/headlessCore.ts` with `coreContextOf(host)` and `prepareHeadlessSettings(settings)`. Do not merge the notifiers.
**What could break:** the kit writes settings always, the IDE only when they differ; order (bind host before any launch); the IDE's disposables. **Risk:** medium. **Tests:** kit lifecycle/host, ide smoke. **Size:** -30 lines. `enabledByDefaultApplied` is only read at `analysisService.ts:175`: it can go with SRV-3 if saved files stay readable (remoteAccessImplementation.test.cjs:70 pins the old marker).

## SRV-8. "Server Configuration" says it changed something and does not | bug + dead | C
**Where:** `features/servers/commands/serverCommands.ts:18-26, 51-84` (`configureServer`, `LegacyServerConfig`, `currentServerConfig`); command `codexr.server.configure` (`package.json:103`).
**Evidence:** it writes a module variable nobody reads, then shows "Configuration updated to ...". Already noted in `.claude/docs/v1.2.1/ROADMAP.md:723`, never fixed. Real people reach it: three "Configure" buttons for missing certificates (`serverCommands.ts:364,378,392`) and the "Configure Certificates" button of `httpsCustomServer.ts:61` through the `openServerSettings` signal.
**Change:** `configureServer` runs the real `handleHttpModeClick`, which asks for the files and saves them. Keep the command id. Delete the variable and interface.
**Risk:** low, but visible: CHANGELOG. **Tests:** ids pinned by featureBaseline.snapshot.json and codeXRHost.test.cjs:140; the behaviour itself has no test: add one. **Size:** -35 lines.

## SRV-9. Settings travel as display text | needless indirection | C
**Where:** `ServerSettingsManager.getLegacyConfig/updateFromLegacyConfig(updates: any)` (`serverSettingsManager.ts:227-310`), `features/servers/views/configurationItems.ts`, `serverItems.ts`, `ServersSectionProvider.ts:87,95`, `handleConfigurationClicks.ts`.
**Evidence:** `'HTTPS (custom certificates)'` is both label and value; `updates: any` hides typos. Its only users are those four view files. They are ALIVE (AUDIT.md:130, 363): reshape, do not delete.
**Change:** typed `ServerSettings` in the manager; the label function moves to `features/servers/views`.
**What could break:** the row text `HTTPS (custom certificates) [Cert: ..., Key: ...]` must stay identical. **Risk:** low-medium. **Tests:** serverConfigReaders.test.cjs pins the two readers by name. No test found for the click handlers: write a before/after table of every option first. **Size:** -60 lines. After SRV-8.

## SRV-10. `RemoteAccessManager` has two jobs | oversized | C
**Where:** `core/remote-access/remoteAccessManager.ts` (658 lines): sharing my scene, and entering somebody else's (`joinInvitation` 409-488, `parseInvitationUrl` 604, `postJson` 622, `guestConnections`).
**Change:** move the guest half to `core/remote-access/guestSession.ts` (about 170 lines). `joinInvitation` stays as a one-line delegate, since `collaborationCommands.ts` calls it.
**What could break:** `dispose()` must still release guest subscriptions. **Risk:** low-medium. **Tests:** remoteAccessImplementation.test.cjs reads this file as TEXT at 144 and 301: retarget those. No behaviour test of joining was found: write one against a local server first. **Size:** move only.

## SRV-11. Custom certificate that fell back is reported as the person's own | bug (small) | C (code), P (seen by the person)
**Where:** `core/server/httpsCustomServer.ts:88-111`; `lanLinks.ts` drops `problem`.
**Evidence:** when the pair is missing or invalid the server swaps in the generated paths and sets `usingFallbackCerts`, but `networkCertificate()` still answers `kind: 'own'`. The LAN link then says `certificate: 'own'`, and the hint to accept the certificate warning is not shown.
**Change:** return `{ kind: 'generated' }` when `usingFallbackCerts`. **Risk:** low. **Tests:** httpsCertificates, lanLinks: add the case. **Size:** 1 line. Own commit, apart from the refactor.

## SRV-12. An older copy of "my address on this network" | duplicate | C
**Where:** `core/server/networkUtils.ts:17-46` (`getLocalIPAddress`, `getPrimaryExternalUrl`) vs `core/server/lanAddress.ts`.
**Evidence:** the old one returns the first interface, which on Windows is often WSL or Docker. After SRV-1 is resolved its only user is `ide/.../serversService.ts:94`, where the bind host is always 127.0.0.1 (`coreRuntime.ts:58`), so `lanUrl` is always null.
**Change:** after SRV-1, delete both. `lanUrl` and the "copy LAN" action in the IDE are unreachable: delete them, or give the IDE the keyed link (a feature, so not now). Keep `getLocalhostUrl`.
**Risk:** low. **Tests:** 2 test references to `getLocalIPAddress`; ide codexrServers.test.ts. **Size:** -40 lines.

## SRV-13. Dead methods and pass-through layers | dead | C (grep over apps, templates, acceptance)
No user in src or tests: `fileToServerMap.{findFileByServerRef, findFileByTempDir, getAllMappings, getAllFileUris}`; `activeServerRegistry.{hasServer, getStats}`; `serverSettingsManager.{restoreServerSettings, getExtensionContext}`; `LaunchResult` (`multiServerLauncher.ts:26`, only re-exported); `LiveChannelEnvelope`; `DICTATION_MESSAGE_TYPES` (`dictationHost.ts:17`).
Tests only, decide with the test: `getServerCount`, `isLiveMessageType`, `clientCount`, `activeChannels` (the last two are how liveChannelHub.test.cjs observes the hub: keep).
`launchServerWithFile.ts`: only the function is imported; every re-export is unused, but virtualScreenRuntime.test.cjs:76,177-178 matches two of those names as text: retarget it in a prior commit. `context: any` should be `CoreContext`.
`serverFactory.launchServerByType`: three config literals identical but for the certificate paths; one shared object.
**Risk:** low. **Size:** about -110 lines.

## SRV-14. The same small helper in several files | duplicate | C
- Name cleaning: `sanitizeDisplayName` (`participantIdentity.ts`) is line for line `sanitizeCollaborationName` (`collaborationProfile.ts`), a module that file already imports. Delete the copy.
- `escapeHtml`: identical in `avatarPickerPage.ts:26`, `headsetPage.ts:33`, `headsetQr.ts:62` (`escapeXml`), `briefingPage.ts:50` (exported). `pairingPage.ts:274` differs (named entities, no `'`): leave it, or accept a byte change in the page.
- Read one cookie: `networkListener.hasCookie`, `remoteSessionAuthority.readCookie`, `expelledPeople.deviceOf` (regex, only `[\w-]`), `visitorName.answerOf`. One `cookieOf(request, name)` in `core/server/http/httpRespond.ts`; the callers keep their validation.
- Constant-time compare: `networkListener.sameKey` (lower-cases the input), `kit/src/runtime/sceneLink.ts:31`, `remoteSessionAuthority.constantTimeEqual` (hex). Share only the buffer part.
- Quick-tunnel address: `quickTunnelAddress.ts:15` (`HOST`), `remoteAccessManager.ts:613` (`endsWith`, looser), `ide/.../sceneShare.ts:26`. One exported predicate. The manager's check would become stricter: decide explicitly.
- `createAuthenticatedBrowserUrl` with a `typeof` fallback: `serverOpenActions.ts:22,65` and `ide/.../analysisService.ts:1005`, though the type makes it mandatory. One `authenticatedUrlOf(server)`; keep the fallback, test doubles are partial.
**Risk:** low, but the cookie and key ones are security code: one commit each. **Tests:** remoteSessionAuthority, networkListener, anonymousNames, sceneLink. **Size:** -50 lines.

## SRV-15. Repeats inside the kit; `kitRuntime.ts` is 870 lines | duplicate + oversized | C
- `askYesNo` in `main.ts:244` and `host/headlessHost.ts:119`. NOT equal: the second answers "no" when input closes; the first has no such handling. Keep the second.
- Unquote regex in `kitSettings.ts:80`, `launcherReports.ts:149`, `launcherConfig.ts:62`, `launcherCommand.ts:188`; `~` expansion in two with different regexes (`~` alone works only in export).
- `sessionOf` in `launcherCommand.ts:437` (returns '') and `agentVoice.ts:40` (returns null).
- Python-environment consent sentence in `main.ts:84,145` and `kitRuntime.ts:328`.
- Hooks: "join the text blocks of a result" in `launcher.js:85`, `share.js:34`, `completion.js:105`, `voice.js:54,56`. `voice.js` has its own `connect()` beside `server.js`: read both before joining them, since voice listens for a long time.
- After SRV-2, 6 and 7, split `kitRuntime.ts`: Agent Flow following, and the link between chats (`answerOther`, `askOwner`, `replaceOther`), are separable.
**Risk:** low (helpers), medium (split). **Tests:** kit settings, launcherCommands, voice, plugin, sceneLink, cli. New hook files must also reach the staged plugin (`scripts/stagePlugin.cjs`; plugin.test.cjs).

## SRV-16. Comments that say something false | stale | C
- `kitRuntime.ts:56`: `--lan` "binds every interface like the extension does". The extension binds loopback plus a keyed link since #1220.
- IDE comments of SRV-3 and SRV-4.
- `remoteAccessModel.ts` `tunnelOriginUrl`: "Servers listen on 0.0.0.0"; they listen on 127.0.0.1 (the IPv4 reasoning still holds).
- `serverControl.ts` and `httpServer.ts:46-49`, `vscodeHost.ts` (`signalToCommand`): a doc comment left above the wrong declaration.
- `fileToServerMap.ts`: "SSE notifications"; it is a WebSocket now.
**Product question, not a refactor:** `codexr --lan` serves on 0.0.0.0 with no key, while everything else needs the link.

## Low value, listed so nobody rediscovers it
- `resetToDefault` (`serverCommands.ts`) resets the network and internet settings without closing links already open, unlike the two switches (P; decide if it is wanted).
- Live sockets are pinged twice: by `attachWebSocketEndpoint` (25 s) and by `LiveChannelHub.heartbeat` (15 s). Harmless; the hub's message is needed by the browser.
- `HttpsServerBase` forwards about 20 methods to its `HttpServer`. Verbose but explicit and typed; not worth the risk now.
- `ServerRegistrar` is a singleton around one call, but its validation is real and multiServerLauncher.test.cjs:313 patches its prototype.

## Suggested order
SRV-1, then 8 and 11 (bugs, own commits), 13, 14, 16, 3, 12, 4, 2, 6, 5, 7, 9, 10, 15.

## Looked at and fine
`sharingTerms`/`sharingConsent`, `headsetQr` (one QR for all), `quickTunnelAddress`, `publicLinkCheck`, `cloudflaredBinaryManager`, `invitationLink`, `remoteSessionAuthority`, `guestView`, `remotePairingApi`, `remoteAccessPolicy`, `peopleAdmin`, `expelledPeople`, `nameChange`, `visitorName`, `roomAudience`, `roomRegistry`, `networkListener`, `httpsTlsOptions`, `live/*`, `ws/*`, `core/host/*`, `core/collaboration/*`, `app/host/vscodeHost`, `app/startup`, `features/collaboration` commands and items. Kit: `sceneStop`, `sceneLink`, `sceneExport`, `cleanChats`, `stagePlugin.cjs`, `completion.js`. `HttpServer.stop()` disposing before `close()` is deliberate (it fixed a deadlock): keep.
`collaborationRoomServer.ts` (813) and `httpServer.ts` (807) are long but already split by responsibility.

## Not looked at
`core/server/analysis/*` (bridges), `core/server/broadcast/*`, `roomSharedState`/`roomResume` in depth, most of `portManager` and `generatedHttpsCertificateManager`; kit `turnSnapshots.ts`, `cli/args.ts`, `view/*`, `mcp/cityPayload.ts`, `vendor`, `spike`. The IDE only by grep and the parts named above; `ide/src/main/remote` does not exist.
