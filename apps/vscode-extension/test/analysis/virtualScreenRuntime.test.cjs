const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, requireAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { assertAbsent, readConcatenated } = require(path.join(projectRoot, 'test', 'helpers', 'sourceText.cjs'));
// The collaboration room server and the modules split out of it: negative
// guards on "the room" read all of them, so code moving between them cannot
// slip past a guard.
const ROOM_SERVER_FILES = [
    'src/core/server/collaboration/collaborationRoomServer.ts',
    'src/core/server/collaboration/roomTypes.ts',
    'src/core/server/collaboration/roomMessageCodec.ts',
    'src/core/server/collaboration/participantIdentity.ts',
    'src/core/server/collaboration/roomRegistry.ts',
    'src/core/server/collaboration/roomSharedState.ts',
];
// The screen broadcast server and the modules split out of it (same reason).
const BROADCAST_SERVER_FILES = [
    'src/core/server/broadcast/screenBroadcastSignalingServer.ts',
    'src/core/server/broadcast/mediaFrame.ts',
    'src/core/server/broadcast/relayPolicy.ts',
    'src/core/server/broadcast/broadcastTypes.ts',
];
const runtimeSource = readAssembledRuntime('virtual-screen', 'virtualScreenRuntime.js');
const runtimeModule = requireAssembledRuntime('virtual-screen', 'virtualScreenRuntime.js');

function readProjectFile(...segments) {
    return fs.readFileSync(path.join(projectRoot, ...segments), 'utf8');
}

test('XR and DOM templates expose the shared virtual screen runtime with broadcast signaling config', () => {
    const xrTemplate = readProjectFile('templates', 'xr', 'file', 'xr-visualization.html');
    const domTemplate = readProjectFile('templates', 'xr', 'html', 'dom-visualization-template.html');

    assert.match(xrTemplate, /<script id="codexr-tooling-config-collaboration" type="application\/json">/);
    assert.match(xrTemplate, /"roomSignalingPath":"\/codexr-room"/);
    assert.match(xrTemplate, /"sessionEndpoint":"\/api\/collaboration\/session"/);
    assert.match(xrTemplate, /src="\.\/codexrCollaborationRuntime\.js(?:\?v=\$\{nonce\})?"/);
    assert.match(xrTemplate, /src="\.\/codexrAvatarRuntime\.js(?:\?v=\$\{nonce\})?"/);
    assert.doesNotMatch(xrTemplate, /codexrCollaborationUiRuntime/);
    assert.match(xrTemplate, /<script id="codexr-tooling-config-virtual-screen" type="application\/json">/);
    assert.match(xrTemplate, /"broadcastEnabled":true/);
    assert.match(xrTemplate, /"signalingPath":"\/codexr-broadcast"/);
    assert.match(xrTemplate, /"followAnchorSelector":"#rig"/);
    assert.match(xrTemplate, /src="\.\/virtualScreenRuntime\.js(?:\?v=\$\{nonce\})?"/);
    assert.match(xrTemplate, /src="\.\/codexrMultiScreenManagerRuntime\.js(?:\?v=\$\{nonce\})?"/);
    assert.match(xrTemplate, /codexr-multi-screen-manager="maxScreens: 5; wall: west"/);

    assert.match(domTemplate, /<script id="codexr-tooling-config-collaboration" type="application\/json">/);
    assert.match(domTemplate, /cursorPresenceEnabled":true/);
    assert.match(domTemplate, /roomSignalingPath":"\/codexr-room"/);
    assert.match(domTemplate, /sessionEndpoint":"\/api\/collaboration\/session"/);
    assert.match(domTemplate, /window\.__CODEXR_VIRTUAL_SCREEN_CONFIG__ = \{/);
    assert.match(domTemplate, /broadcastEnabled: true/);
    assert.match(domTemplate, /signalingPath: '\/codexr-broadcast'/);
    assert.match(domTemplate, /followAnchorSelector: '#cameraRig'/);
    assert.match(domTemplate, /codexr-multi-screen-manager="maxScreens: 5; wall: west; showPanel: false"/);
    assert.match(domTemplate, /src="\.\/codexrCollaborationRuntime\.js"/);
    assert.match(domTemplate, /src="\.\/codexrAvatarRuntime\.js"/);
    assert.doesNotMatch(domTemplate, /codexrCollaborationUiRuntime/);
    assert.match(domTemplate, /src="\.\/virtualScreenRuntime\.js"/);
    assert.match(domTemplate, /src="\.\/codexrMultiScreenManagerRuntime\.js"/);
    assert.match(domTemplate, /src="\.\/codexrDomSceneCollaborationRuntime\.js"/);
});

test('virtual screen runtime includes WebRTC broadcasting primitives and shared-room collaboration hooks', () => {
    const multiScreenManagerSource = readProjectFile('templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js');
    const collaborationRuntimeSource = readAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js');
    const avatarRuntimeSource = readProjectFile('templates', 'components', 'codexr', 'avatar', 'codexrAvatarRuntime.js');
    const httpServerSource = readProjectFile('src', 'core', 'server', 'httpServer.ts');
    const sessionApiSource = readProjectFile('src', 'core', 'server', 'collaboration', 'collaborationSessionApi.ts');
    const broadcastServerSource = readProjectFile('src', 'core', 'server', 'broadcast', 'screenBroadcastSignalingServer.ts');

    assert.match(runtimeSource, /broadcastEnabled: true/);
    assert.match(runtimeSource, /signalingPath: '\/codexr-broadcast'/);
    assert.match(runtimeSource, /roomSignalingPath: '\/codexr-room'/);
    assert.match(runtimeSource, /sessionEndpoint: '\/api\/collaboration\/session'/);
    assert.match(runtimeSource, /CodeXRCollaborationRuntime/);
    assert.match(runtimeSource, /function cloneVector\(/);
    assert.match(runtimeSource, /placeInFrontOfUserOnInit/);
    assert.match(runtimeSource, /deferInitialSharedState/);
    assert.match(runtimeSource, /function flushInitialSharedState\(/);
    assert.match(runtimeSource, /function ensureRemoteAudioSource\(/);
    assert.match(runtimeSource, /function syncRemoteAudioPlayback\(/);
    assert.match(runtimeSource, /audioUnlockRequired/);
    assert.match(runtimeSource, /systemAudio: 'include'/);
    assert.match(runtimeSource, /windowAudio: 'system'/);
    assert.doesNotMatch(runtimeSource, /preferCurrentTab/);
    assert.match(runtimeSource, /ownerPeerId/);
    assert.match(runtimeSource, /normalizeBroadcastState/);
    assert.match(runtimeSource, /setManagerCallbacks/);
    assert.match(runtimeSource, /roomId: payload\?\.roomId \|\| getResolvedRoomId\(\)/);
    assert.match(runtimeSource, /sendEntityState/);
    assert.match(runtimeSource, /sendEntityTransform/);
    assert.match(runtimeSource, /new win\.WebSocket/);
    assert.match(runtimeSource, /new win\.RTCPeerConnection/);
    assert.match(runtimeSource, /stun:stun\.cloudflare\.com:3478/);
    assert.match(runtimeSource, /restrictive NAT/);
    assert.match(runtimeSource, /viewer-join/);
    assert.match(runtimeSource, /signal-offer/);
    assert.match(runtimeSource, /signal-answer/);
    assert.match(runtimeSource, /signal-ice/);
    assert.match(runtimeSource, /function restoreState\(/);
    assert.match(runtimeSource, /function destroy\(/);
    assert.match(runtimeSource, /broadcastRole/);
    assert.match(runtimeSource, /broadcastStatus/);
    assert.match(runtimeSource, /screenId/);
    assert.match(runtimeSource, /collaborationSource/);
    assert.match(runtimeSource, /gestureOwnerPeerId/);
    assert.match(runtimeSource, /broadcast,/);

    assert.match(multiScreenManagerSource, /registerManager/);
    assert.match(multiScreenManagerSource, /applyCollaborationSnapshot/);
    assert.match(multiScreenManagerSource, /ensureRemoteScreen/);
    assert.match(multiScreenManagerSource, /buildManagedScreenId/);
    assert.match(multiScreenManagerSource, /bringScreenInFrontOfUser/);
    assert.match(multiScreenManagerSource, /schedulePlaceScreenInFrontOfUser/);
    assert.match(multiScreenManagerSource, /this\.schedulePlaceScreenInFrontOfUser\(instanceId/);
    assert.match(multiScreenManagerSource, /deferInitialSharedState: true/);
    assert.match(multiScreenManagerSource, /runtime\?\.flushInitialSharedState\?\.\(\)/);
    assert.match(multiScreenManagerSource, /const canDelete = entry\.managed === true && !this\.wellKnownScreens\?\.has\(entry\.instanceId\)/);
    assert.match(multiScreenManagerSource, /setManagerCallbacks/);
    assert.match(multiScreenManagerSource, /onStateChange/);
    assert.match(multiScreenManagerSource, /onTransformChange/);
    assert.doesNotMatch(multiScreenManagerSource, /placeInFrontOfUser: true/);
    assert.doesNotMatch(multiScreenManagerSource, /managed-\$\{this\.nextManagedInstance\}/);
    assert.doesNotMatch(multiScreenManagerSource, /Spawn Zone/);
    assert.doesNotMatch(multiScreenManagerSource, /Add and Bring stack here/);
    assert.doesNotMatch(multiScreenManagerSource, /Focus/);
    assert.match(multiScreenManagerSource, /showPanel: \{ type: 'boolean', default: true \}/);
    assert.match(collaborationRuntimeSource, /room-join/);
    assert.match(collaborationRuntimeSource, /room-snapshot/);
    assert.match(collaborationRuntimeSource, /entity-transform/);
    assert.match(collaborationRuntimeSource, /presence-update/);
    assert.match(collaborationRuntimeSource, /cursorPresenceEnabled/);
    assert.match(collaborationRuntimeSource, /getPresenceLabel/);
    assert.match(collaborationRuntimeSource, /displayName/);
    assert.doesNotMatch(collaborationRuntimeSource, /identity-update/);
    assert.match(collaborationRuntimeSource, /participant-kick/);
    assert.match(collaborationRuntimeSource, /host-transfer/);
    assert.match(collaborationRuntimeSource, /presenter-started/);
    assert.doesNotMatch(collaborationRuntimeSource, /followParticipant/);
    assert.doesNotMatch(collaborationRuntimeSource, /teleportToParticipant/);
    assert.doesNotMatch(collaborationRuntimeSource, /profile-config-updated/);
    // The body is published at the eye point (the head), not at the rig (RIG-3).
    assert.match(collaborationRuntimeSource, /body: getBodyPose\(\)/);
    assert.match(collaborationRuntimeSource, /getTrackedControllerPose/);
    assert.match(collaborationRuntimeSource, /ray:/);
    assert.match(avatarRuntimeSource, /codexr-avatar/);
    assert.match(avatarRuntimeSource, /configureAsset/);
    assert.doesNotMatch(avatarRuntimeSource, /codexr-avatar-assets-consent-required/);
    assert.match(avatarRuntimeSource, /setAttribute\('rotation', '0 180 0'\)/);
    assert.match(avatarRuntimeSource, /horizontalDistance/);
    assert.match(avatarRuntimeSource, /!this\.modelActive/);
    assert.match(avatarRuntimeSource, /animation-mixer/);
    assert.match(avatarRuntimeSource, /lodDistance/);
    assert.match(broadcastServerSource, /roomId/);
    assert.match(broadcastServerSource, /DEFAULT_ROOM_ID/);
    assert.match(broadcastServerSource, /getScreenKey/);
    assert.match(broadcastServerSource, /roomId \|\| client\.roomId/);

    assert.match(httpServerSource, /CollaborationRoomServer/);
    assert.match(sessionApiSource, /case '\/collaboration\/session'/);
    assert.match(sessionApiSource, /case '\/collaboration\/avatar-model'/);
    // The session descriptor and room-id derivation live in the extracted
    // CollaborationSessionApi module.
    assert.match(sessionApiSource, /CollaborationProfileManager/);
    assert.match(sessionApiSource, /roomId: `codexr-session:\$\{activeServerId\}`/);
    assert.match(httpServerSource, /new CollaborationRoomServer\(server, ROOM_PATH/);
    assert.match(httpServerSource, /ScreenBroadcastSignalingServer/);
    assert.match(httpServerSource, /new ScreenBroadcastSignalingServer\(/);
});

test('virtual screen runtime requests screen audio and exposes broadcast-aware state without a DOM', async () => {
    let capturedOptions = null;
    const fakeWindow = {
        __CODEXR_VIRTUAL_SCREEN_CONFIG__: {
            screenId: 'default',
            broadcastEnabled: true,
            signalingPath: '/codexr-broadcast',
        },
        location: {
            protocol: 'https:',
            host: 'localhost:8443',
            hostname: 'localhost',
        },
        isSecureContext: true,
        WebSocket: function MockWebSocket() {},
        RTCPeerConnection: function MockPeerConnection() {},
        navigator: {
            mediaDevices: {
                async getDisplayMedia(options) {
                    capturedOptions = options;
                    return {
                        getTracks() {
                            return [];
                        },
                        getVideoTracks() {
                            return [];
                        },
                        getAudioTracks() {
                            return [];
                        },
                    };
                },
            },
        },
    };

    const runtime = runtimeModule.createRuntime(fakeWindow);
    const screenOptions = runtime.buildCaptureOptions('screen');
    const windowOptions = runtime.buildCaptureOptions('window');

    assert.equal(screenOptions.monitorTypeSurfaces, 'include');
    assert.equal(windowOptions.monitorTypeSurfaces, 'exclude');
    assert.equal(screenOptions.audio, true);
    assert.equal('preferCurrentTab' in screenOptions, false);

    await runtime.requestCapture('screen');
    assert.deepEqual(capturedOptions, screenOptions);

    const state = runtime.getState();
    assert.equal(state.mode, 'idle');
    assert.equal(state.presentationMode, 'expanded');
    assert.equal(state.screenId, 'default');
    assert.equal(state.ownerPeerId, null);
    assert.equal(state.broadcastRole, 'none');
    assert.equal(state.broadcastStatus, 'idle');
    assert.equal(state.hasAudio, false);
    assert.equal(state.audioUnlockRequired, false);
    assert.equal(typeof runtime.restoreState, 'function');
    assert.equal(typeof runtime.placeInFrontOfUser, 'function');
    assert.equal(typeof runtime.flushInitialSharedState, 'function');
    assert.equal(typeof runtime.destroy, 'function');
});

test('analysis asset pipeline packages collaboration, screen, manager, and DOM shared runtimes together', () => {
    const { XR_SCENE_ASSETS, DOM_SCENE_ASSETS } = require('../../out/core/analysis/scene-assets/sceneAssets.js');
    const names = (assets) => assets.map(({ outputName }) => outputName);
    const shared = ['virtualScreenRuntime.js', 'codexrMultiScreenManagerRuntime.js', 'codexrCollaborationRuntime.js', 'codexrAvatarRuntime.js'];
    for (const shipped of [names(XR_SCENE_ASSETS), names(DOM_SCENE_ASSETS)]) {
        assert.deepEqual(shared.filter((name) => !shipped.includes(name)), []);
        assert.deepEqual(shipped.filter((name) => /CollaborationUi/.test(name)), []);
    }
    assert.ok(names(DOM_SCENE_ASSETS).includes('codexrDomSceneCollaborationRuntime.js'));

    assert.doesNotMatch(runtimeSource, /request-host-start/);
    assert.doesNotMatch(runtimeSource, /virtualScreenSupportsHostBroadcast/);
});

test('virtual screen supports fixed-content subtypes through the provider seam', () => {
    // Config surface + provider registry are part of the public API.
    assert.match(runtimeSource, /contentKind: 'broadcast'/);
    assert.match(runtimeSource, /function registerContentProvider/);
    assert.match(runtimeSource, /function getContentProvider/);
    assert.equal(typeof runtimeModule.registerContentProvider, 'function');
    assert.equal(typeof runtimeModule.getContentProvider, 'function');
    assert.equal(runtimeModule.registerContentProvider('test-provider', () => {}), true);
    assert.equal(typeof runtimeModule.getContentProvider('test-provider'), 'function');
    assert.equal(runtimeModule.getContentProvider('missing-provider'), null);
    // Invalid registrations are rejected.
    assert.equal(runtimeModule.registerContentProvider('', () => {}), false);
    assert.equal(runtimeModule.registerContentProvider('no-build', null), false);

    // Fixed screens swap the video surface for the provider-filled content slot,
    // never build the share button, and skip the hidden <video> element.
    assert.match(runtimeSource, /isFixedContent\(refs\.config\)/);
    assert.match(runtimeSource, /codexrVirtualScreenContent/);
    assert.match(runtimeSource, /refs\.shareButton = isFixedContent\(refs\.config\)/);
    assert.match(runtimeSource, /Fixed-content screens never stream/);
    // Content scales with the screen width against its design width.
    assert.match(runtimeSource, /refs\.config\.contentDesignWidth \|\| width/);

    // The subtype markers travel with the shared entity so remote peers can
    // materialize (or safely skip) fixed screens.
    assert.match(runtimeSource, /contentKind: refs\.config\.contentKind \|\| 'broadcast'/);
    assert.match(runtimeSource, /contentProviderId: refs\.config\.contentProviderId \|\| ''/);
    assert.match(runtimeSource, /contentDesignWidth: refs\.config\.contentDesignWidth \|\| 0/);

    const managerSource = readProjectFile(
        'templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js',
    );
    // Well-known screens (default, guide…) sync in place and are never treated
    // as removable remote screens; unknown fixed providers are skipped instead
    // of materializing as dead video screens.
    assert.match(managerSource, /registerWellKnownScreen/);
    assert.match(managerSource, /this\.wellKnownScreens = new Set\(this\.runtimeFactory\?\.getWellKnownScreenIds\?\.\(\) \|\| \['default'\]\)/);
    assert.match(managerSource, /wellKnownScreens\?\.has\(sharedState\.entityId\)/);
    assert.match(managerSource, /skipping fixed screen without a registered provider/);
    assert.match(managerSource, /contentKind: sharedState\.contentKind === 'fixed' \? 'fixed' : 'broadcast'/);
});

test('hidden screen chrome leaves the raycaster world (raycastable ⇔ visible)', () => {
    // A-Frame's raycaster intersects entities regardless of `visible`, so the
    // runtime must drop the raycast class whenever it hides interactive chrome.
    assert.match(runtimeSource, /function setInteractive/);
    assert.match(runtimeSource, /entity\.classList\?\.toggle\(RAYCAST_CLASS, !!on\)/);
    assert.match(runtimeSource, /function scheduleRaycasterRefresh/);
    assert.match(runtimeSource, /refreshObjects\?\.\(\)/);

    // Raycast-only surfaces must never write depth: with depthWrite the
    // near-invisible planes clip every transparent object behind them (the
    // diagonal-cut artifact seen while dragging a screen across the room).
    const utilityPlaneMaterial = 'color: #FFFFFF; opacity: 0.001; transparent: true; side: double; depthWrite: false;';
    const utilityPlaneCount = runtimeSource.split(utilityPlaneMaterial).length - 1;
    assert.equal(utilityPlaneCount, 2, 'interactionPlane and dragPlane must both be depth-inert');

    // The 28x18 drag plane is the worst offender: it must be created WITHOUT
    // the raycast class and only gain it while a drag is active.
    assert.match(runtimeSource, /class: 'codexr-screen-drag-plane'/);
    assert.doesNotMatch(runtimeSource, /babiaxraycasterclass codexr-screen-drag-plane/);
    assert.match(runtimeSource, /setInteractive\(refs\.dragPlane, true\)/);
    assert.match(runtimeSource, /setInteractive\(refs\.dragPlane, false\)/);
    assert.match(runtimeSource, /setInteractive\(refs\.dragPlane, !!state\.drag\)/);

    // Every interactive chrome element follows the same rule in refreshUi.
    assert.match(runtimeSource, /setInteractive\(refs\.interactionPlane, expanded\)/);
    assert.match(runtimeSource, /setInteractive\(refs\.shareButton, showShareButton\)/);
    assert.match(runtimeSource, /setInteractive\(refs\.audioUnlockButton, showAudioUnlock\)/);
    assert.match(runtimeSource, /setInteractive\(button, headerVisible\)/);
    assert.match(runtimeSource, /setInteractive\(handle, expanded && chromeVisible\)/);
    assert.match(runtimeSource, /setInteractive\(handle, chromeVisible\)/);
    assert.match(runtimeSource, /setInteractive\(refs\.legendToggle, showLegend\)/);
});

test('dependency graph parks the normal charts without leaving raycastable ghosts', () => {
    const graphSource = readAssembledRuntime('dependency-graph', 'dependencyGraphRuntime.js');
    // Fallback parking (no surface runtime) must suspend raycast classes on the
    // hidden subtree and restore them on unpark — same marker attribute as the
    // historical-comparison runtime so cross-runtime handoffs line up.
    assert.match(graphSource, /data-codexr-raycast-suspended/);
    assert.match(graphSource, /function suspendSubtreeRaycast/);
    assert.match(graphSource, /function restoreSubtreeRaycast/);
    assert.match(graphSource, /suspendSubtreeRaycast\(element\)/);
    assert.match(graphSource, /forEach\(restoreSubtreeRaycast\)/);
});

test('screens control panel: guarded delete, min/exp, rich rows, gated refresh', () => {
    const managerSource = readProjectFile(
        'templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js',
    );
    // Well-known screens (default, guide) are never deletable; only managed
    // screens (Add Screen / remote copies) get the Del button.
    assert.match(managerSource, /entry\.managed === true && !this\.wellKnownScreens\?\.has\(entry\.instanceId\)/);
    assert.doesNotMatch(managerSource, /canDelete = entry\.instanceId !== 'default'/);
    // Min/Exp toggle drives the runtime's (room-shared) presentation mode.
    assert.match(managerSource, /entry\.runtime\?\.expand\?\.\(\)/);
    assert.match(managerSource, /entry\.runtime\?\.minimize\?\.\(\)/);
    // Rich rows: accent chip per kind + owner lookup for remote screens.
    assert.match(managerSource, /const PANEL_KINDS = \{/);
    assert.match(managerSource, /getParticipant\?\.\(entry\.ownerPeerId\)\?\.displayName/);
    // The 350 ms poll only rebuilds when the content signature changes.
    assert.match(managerSource, /computePanelSignature/);
    assert.match(managerSource, /signature === this\.panelSignature/);
    // Layout is constant-driven and the plane resizes to the row count.
    assert.match(managerSource, /const PANEL_LAYOUT = \{/);
    assert.match(managerSource, /panelPlane\?\.setAttribute\('height', String\(height\)\)/);
});

test('well-known screen ids are reserved at script load and survive materialization races', () => {
    // Parent registry: subtypes reserve their id when their script loads,
    // before any collaboration snapshot can replay.
    assert.match(runtimeSource, /const WELL_KNOWN_SCREEN_IDS = new Set\(\['default'\]\)/);
    assert.match(runtimeSource, /function reserveWellKnownScreenId/);
    assert.match(runtimeSource, /function getWellKnownScreenIds/);
    assert.equal(typeof runtimeModule.reserveWellKnownScreenId, 'function');
    assert.equal(runtimeModule.reserveWellKnownScreenId('test-screen'), true);
    assert.ok(runtimeModule.getWellKnownScreenIds().includes('test-screen'));
    assert.ok(runtimeModule.getWellKnownScreenIds().includes('default'));
    assert.equal(runtimeModule.reserveWellKnownScreenId(''), false);

    const managerSource = readProjectFile(
        'templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js',
    );
    // Manager seeds its set from the registry (not a hardcoded list) and
    // destroys any race-materialized copy before adopting the local runtime.
    assert.match(managerSource, /new Set\(this\.runtimeFactory\?\.getWellKnownScreenIds\?\.\(\) \|\| \['default'\]\)/);
    assert.match(managerSource, /stale\.runtime\.destroy\?\.\(\)/);
    // Geometry survives materialization: aspectRatio flows shared-state →
    // ensureRemoteScreen → buildRuntimeInitConfig.
    assert.match(runtimeSource, /aspectRatio: refs\.config\.aspectRatio \|\| 0/);
    assert.match(managerSource, /aspectRatio: Number\(sharedState\.aspectRatio\) \|\| 0/);
    assert.match(managerSource, /aspectRatio: Number\(options\?\.aspectRatio\) > 0/);

    // Server never resurrects an entity from a bare transform.
    const serverSource = readConcatenated(ROOM_SERVER_FILES);
    assert.match(serverSource, /Never resurrect an entity from a bare transform/);
    assertAbsent(readConcatenated(ROOM_SERVER_FILES), /room\.entities\.get\(key\) \|\| \{ entityKind, entityId \}/, {
        canary: /Never resurrect an entity from a bare transform/,
    });
});

test('collision bumpers stop look-at, drag, and resize at walls and screens', () => {
    // Config surface: enabled by default, room-derived bounds with override.
    assert.match(runtimeSource, /collisionEnabled: true/);
    assert.match(runtimeSource, /collisionMargin: 0\.05/);
    assert.match(runtimeSource, /merged\.collisionEnabled = userConfig\?\.collisionEnabled !== false/);
    // Bounds derive from the codexr-room shell; collisionBounds overrides.
    assert.match(runtimeSource, /function getCollisionBounds/);
    assert.match(runtimeSource, /querySelector\('\[codexr-room\]'\)/);
    assert.match(runtimeSource, /refs\.config\.collisionBounds/);
    // Other screens are thin oriented-box obstacles.
    assert.match(runtimeSource, /function getScreenObstacles/);
    assert.match(runtimeSource, /function orientedBoxesOverlap/);
    // Rotation bumper: full look-at first, then shrinking slerp fractions,
    // else hold the pose (a stop, never a limit while clear of obstacles).
    assert.match(runtimeSource, /function constrainOrientation/);
    assert.match(runtimeSource, /\[0\.5, 0\.25, 0\.1\]/);
    assert.match(runtimeSource, /constrainOrientation\(\s*rootWorldPosition,\s*computeFaceUserQuaternion/);
    // Movement bumper slides along the obstacle instead of sticking.
    assert.match(runtimeSource, /function constrainPosition/);
    assert.match(runtimeSource, /constrainPosition\(\s*intersectionPoint\.clone\(\)/);
    // Resize bumper: growth into an obstacle is refused, shrinking is free.
    assert.match(runtimeSource, /nextWidth > state\.screenWidth/);
    // The fixed-cone experiment is fully removed (no legacy).
    assert.doesNotMatch(runtimeSource, /lookAtMaxAngleDeg/);
    assert.doesNotMatch(runtimeSource, /mountQuaternion/);
    assert.doesNotMatch(runtimeSource, /rotateTowards/);

    // Screens sit back on the wall; the bumper is what keeps them out of it.
    const xrTemplate = readProjectFile('templates', 'xr', 'file', 'xr-visualization.html');
    assert.match(xrTemplate, /"anchoredPosition":\{"x":0,"y":4\.2,"z":-22\}/);
});

test('one placement registry: added and brought screens land on a free spot (PANELS-3/5/9)', () => {
    // Placement (add, Bring) searches beside its target instead of stacking.
    assert.match(runtimeSource, /function findFreePlacement/);
    assert.match(runtimeSource, /applyFollowTransform\(\{ resolveFreeSpot: true \}\)/);
    assert.match(runtimeSource, /options\?\.resolveFreeSpot === true\s*\? findFreePlacement\(/);
    // Following is a bumper too, no longer a pass-through.
    assert.match(runtimeSource, /: constrainPosition\(desiredWorldPosition\)/);
    // The registry: other screens, any shown panel tagged as an obstacle, and
    // the table plus the volume its charts stand in.
    assert.match(runtimeSource, /querySelectorAll\?\.\('\[data-codexr-panel-obstacle\]'\)/);
    assert.match(runtimeSource, /'#codexr-analysis-table-geometry'/);
    assert.match(runtimeSource, /DEFAULT_TABLE_CHART_HEADROOM = 2\.2/);
    // A screen already inside an obstacle is never frozen by the bumpers.
    assert.equal((runtimeSource.match(/if \(isCurrentPoseBlocked\(\)\) \{/g) || []).length, 2);
    // Mode overlays register themselves while shown.
    const overlay = readProjectFile('templates', 'components', 'codexr', 'project-evolution', 'projectEvolutionRuntime', 'overlayAndPanel.js');
    assert.match(overlay, /'data-codexr-panel-obstacle': 'project-evolution-overlay'/);
});

test('placement never stacks screens in view nor leaves the room (#103, PANELS-3/9)', () => {
    // A screen in front of (or behind) another in the view direction is
    // blocked even when the boxes do not intersect.
    assert.match(runtimeSource, /function hidesAnotherPanel\(box, viewer\)/);
    assert.match(runtimeSource, /!violatesCollision\(points\) && !\(viewer && hidesAnotherPanel\(points\.box, viewer\)\)/);
    assert.equal((runtimeSource.match(/obstacle\.occluder = true;/g) || []).length, 2, 'screens and tagged panels occlude; the table does not');
    // Placement passes the viewer and tests the pose the screen will take.
    assert.match(runtimeSource, /findFreePlacement\(\s*desiredWorldPosition,\s*computeFaceUserQuaternion\(desiredWorldPosition, cameraWorldPosition\),\s*cameraWorldPosition,\s*\)/);
    // Every spot tried is clamped into the room; nothing free keeps the
    // clamped target, never the raw one.
    assert.match(runtimeSource, /function clampIntoRoom\(position, orientation\)/);
    assert.match(runtimeSource, /const start = inRoom\(targetWorldPosition\);/);
    assert.match(runtimeSource, /const candidate = inRoom\(start\.clone\(\)/);
    assert.doesNotMatch(runtimeSource, /Nothing free keeps the target, so/);
    // The non-screen panels go through the shared registry.
    const overlay = readProjectFile('templates', 'components', 'codexr', 'project-evolution', 'projectEvolutionRuntime', 'overlayAndPanel.js');
    assert.match(overlay, /CodeXRCommonRuntime\?\.resolvePanelPlacement/);
    assert.match(overlay, /resolve\(overlay, OVERLAY_PREFERRED_POSITION, \{ size: OVERLAY_SIZE, viewer: viewer, preferUp: true \}\)/);
    assert.doesNotMatch(overlay, /position: '0 3\.35 -18'/);
    const controller = readProjectFile('templates', 'components', 'codexr', 'xr-chart-mapping-ui', 'xrChartMappingUiRuntime', 'placementGeometry.js');
    assert.match(controller, /CodeXRCommonRuntime\.resolvePanelPlacement/);
    assert.match(controller, /resolve\(refs\.panel, targetPosition, \{ avoidTable: false \}\)/);
    // The browser harness drives each case in the real room.
    const runner = readProjectFile('test', 'runners', 'run-xr-panel-placement-harness.cjs');
    assert.match(runner, /async function bringDefaultThenGuide/);
    assert.match(runner, /async function bringNextToWall/);
    assert.match(runner, /async function sharedPanelPlacement/);
    assert.match(readProjectFile('package.json'), /"test:harnesses": "[^"]*npm run test:xr-panel-placement-harness"/);
});

test('added screens use the scene screen config and their display name (PANELS-8)', () => {
    const source = readProjectFile('templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js');
    let definition = null;
    const sceneConfig = {
        anchoredPosition: { x: 0, y: 4.2, z: -22 },
        followOffset: { x: 0, y: 0.8, z: -2.4 },
        sizeSteps: [3.2, 4.8],
        collisionBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 5, z: 5 } },
    };
    const fakeRoot = {
        AFRAME: { components: {}, registerComponent(name, def) { definition = def; } },
        document: {
            getElementById: (id) => (id === 'codexr-tooling-config-virtual-screen'
                ? { textContent: JSON.stringify(sceneConfig) }
                : null),
            querySelector: () => null,
        },
        addEventListener() {},
    };
    new Function('globalThis', source)(fakeRoot);
    assert.ok(definition, 'the manager registers its component');
    const context = {
        ...definition,
        runtimeFactory: { readSceneConfig: runtimeModule.readSceneConfig },
        collaborationClient: null,
    };
    const config = definition.buildRuntimeInitConfig.call(context, 'screen:peer:3', { displayName: 'vscreen 3' });
    assert.deepEqual(config.followOffset, sceneConfig.followOffset);
    assert.deepEqual(config.sizeSteps, sceneConfig.sizeSteps);
    assert.deepEqual(config.collisionBounds, sceneConfig.collisionBounds);
    assert.equal(config.labels.idle, 'vscreen 3: choose source independently.');
    assert.equal(typeof runtimeModule.readSceneConfig, 'function');
});

test('AR frees the screens from the invisible room shell', () => {
    // In AR the room is hidden and functionally gone (its pieces drop the
    // raycast class in codexrRoomRuntime); the bumpers must not keep pinning
    // screens against walls nobody can see. The check is live, BEFORE the
    // cache, so desktop/VR keep the cached room bounds exactly as before —
    // and an explicit collisionBounds override still applies (it describes
    // the caller's own space, not the virtual room).
    assert.match(runtimeSource, /getScene\(\)\?\.is\?\.\('ar-mode'\) && !refs\.config\.collisionBounds/);
    // Screen-vs-screen obstacles are untouched by the AR branch.
    assert.match(runtimeSource, /function getScreenObstacles/);
});

test('grab-and-reach: the grabbing hand\'s stick pushes/pulls the screen per frame', () => {
    // The handler only RECORDS the deflection — thumbstickmoved fires on axis
    // CHANGE, so applying per event froze the screen while the stick was held
    // (the shipped behaviour the emulator exposed). Motion happens per frame.
    assert.match(runtimeSource, /state\.drag\.depthStickY = Math\.abs\(axisY\) < 0\.15 \? 0 : axisY/);
    assert.doesNotMatch(runtimeSource, /adjustDragDepth\(axisY/);
    assert.match(runtimeSource, /function applyStickDepth/);
    assert.match(runtimeSource, /applyStickDepth\(\);\s*\n\s*updateDragDepthSmoothing\(\)/);
    // Stick forward (negative y) pushes AWAY (Quest convention), stick right
    // (positive x) slides the screen to the user's right — both scaled by
    // time, not by event count, at the same speed.
    assert.match(runtimeSource, /adjustDragDepth\(-deflectionY \* speed \* dtSeconds\)/);
    assert.match(runtimeSource, /adjustDragLateral\(deflectionX \* speed \* dtSeconds\)/);
    assert.match(runtimeSource, /state\.drag\.depthStickX = Math\.abs\(axisX\) < 0\.15 \? 0 : axisX/);
    // The sideways axis is horizontal and perpendicular to the depth axis
    // (depth x up), so it degenerates safely for an overhead screen.
    assert.match(runtimeSource, /\.cross\(new global\.THREE\.Vector3\(0, 1, 0\)\)/);
    // Depth shifts the interaction plane (that is what slides the ray-plane
    // intersection); lateral must shift ONLY the screen reference — an
    // in-plane plane shift does not move the intersection at all.
    assert.match(runtimeSource, /const rootOffsetVector = currentDepthVector\.clone\(\)/);
    assert.match(runtimeSource, /rootOffsetVector\.add\(state\.drag\.lateralAxis\.clone\(\)/);
    assert.match(runtimeSource, /currentStartPoint = state\.drag\.startPoint\.clone\(\)\.add\(currentDepthVector\)/);
    assert.match(runtimeSource, /currentStartRootWorldPosition = state\.drag\.startRootWorldPosition\.clone\(\)\.add\(rootOffsetVector\)/);
    assert.match(runtimeSource, /controllerDepthSpeed: 1\.8/);
    assert.doesNotMatch(runtimeSource, /controllerDepthStep/);
    // The depth target is clamped: bounded lead (the collision bumper is a
    // physical stop — unbounded accumulation made reversing dead) and a
    // minimum pull distance so the screen stops before the user's head.
    assert.match(runtimeSource, /dragDepthMaxLead: 1\.2/);
    assert.match(runtimeSource, /dragDepthMinDistance: 0\.6/);
    assert.match(runtimeSource, /Math\.min\(Math\.max\(target, current - maxLead\), current \+ maxLead\)/);
    assert.match(runtimeSource, /minDistance - state\.drag\.startDepthDistance/);
    // The per-frame depth log died with the per-event step: adjustDragDepth
    // now runs every frame and must not spam the console.
    assert.doesNotMatch(runtimeSource, /VIRTUAL_SCREEN: depth update/);
    // Same rule for the follow loop and the move drag (1.2.1, W2-57): both run
    // per animation frame / pointer move and must not log on the success path.
    assert.doesNotMatch(runtimeSource, /\[CodeXR\]\[VirtualScreen\] applyFollowTransform', \{/);
    assert.doesNotMatch(runtimeSource, /VIRTUAL_SCREEN: move update/);
    assert.doesNotMatch(runtimeSource, /VIRTUAL_SCREEN: drag intersection missing/);
});

test('a controller drag claims its stick and owns the pointer for its duration', () => {
    // The grabbing hand's stick is claimed away from aframe-extras locomotion
    // (the gate lives in codexr-immersive-rig; lazy global lookup because
    // screens load before the rig runtime) and the scene is marked so
    // codexr-pointer-policy does not hand the laser away mid-grab.
    assert.match(runtimeSource, /CodeXRStickGateRuntime\?\.claim\?\.\(state\.drag\.gateHand\)/);
    assert.match(runtimeSource, /CodeXRStickGateRuntime\?\.release\?\.\(state\.drag\.gateHand\)/);
    assert.match(runtimeSource, /addState\('codexr-screen-drag'\)/);
    assert.match(runtimeSource, /removeState\?\.\('codexr-screen-drag'\)/);
    // Claim/release and state add/remove are paired through endDrag, which
    // runs on every drag-end path (handle/scene/window mouseup and blur).
    assert.match(runtimeSource, /ownsSceneDragState/);
    // Only the two known controller ids map to a claimable hand.
    assert.match(runtimeSource, /'leftController'\s*\n?\s*\? 'left'/);
});

// ── Relay transport: media for viewers peer-to-peer cannot reach ─────────────

test('the relay wire format matches the one the server relays and validates', () => {
    // The server side is the compiled frame module the relay runs, not its
    // source text: its constants are compared with the runtime's own.
    const frameModule = require(path.join(projectRoot, 'out', 'core', 'server', 'broadcast', 'mediaFrame.js'));
    const runtimeConstant = (name) => {
        const match = runtimeSource.match(new RegExp(`const ${name} = (0x[0-9a-f]+|\\d+);`));
        assert.ok(match, `${name} not found in the runtime`);
        return Number(match[1]);
    };

    // Header layout has to agree on both ends or every frame is dropped.
    assert.match(runtimeSource, /const RELAY_HEADER_BYTES = 12;/);
    assert.equal(frameModule.FRAME_HEADER_BYTES, runtimeConstant('RELAY_HEADER_BYTES'));
    assert.match(runtimeSource, /const RELAY_MAGIC_0 = 0x43;/);
    assert.equal(frameModule.FRAME_MAGIC_0, runtimeConstant('RELAY_MAGIC_0'));
    assert.match(runtimeSource, /const RELAY_MAGIC_1 = 0x58;/);
    assert.equal(frameModule.FRAME_MAGIC_1, runtimeConstant('RELAY_MAGIC_1'));
    // The server only ever drops delta video under backpressure, and the
    // runtime must be numbering its kinds the same way for that to be true.
    assert.match(runtimeSource, /videoDelta: 2,/);
    assert.equal(frameModule.FRAME_KIND_VIDEO_DELTA, 2);
    // Both ends pack the temporal layer into the same nibble of the same byte.
    assert.match(runtimeSource, /const RELAY_VERSION = 2;/);
    assert.match(runtimeSource, /const RELAY_LAYER_SHIFT = 4;/);
    assert.equal(frameModule.FRAME_LAYER_SHIFT, runtimeConstant('RELAY_LAYER_SHIFT'));
    assert.equal(frameModule.FRAME_KIND_MASK, runtimeConstant('RELAY_KIND_MASK'));
    assert.match(runtimeSource, /\(layer << RELAY_LAYER_SHIFT\) \| \(kind & RELAY_KIND_MASK\)/);
    assert.match(runtimeSource, /frame\[3\] = \(layer << RELAY_LAYER_SHIFT\)/);
    assert.equal(frameModule.FRAME_KIND_OFFSET, 3);

    // A frame packed the way the runtime packs it reads back the same on the
    // server: every kind and every layer of the nibble.
    for (let kind = 1; kind <= 5; kind += 1) {
        for (let layer = 0; layer <= 15; layer += 1) {
            const frame = Buffer.alloc(runtimeConstant('RELAY_HEADER_BYTES') + 1);
            frame[0] = runtimeConstant('RELAY_MAGIC_0');
            frame[1] = runtimeConstant('RELAY_MAGIC_1');
            frame[2] = runtimeConstant('RELAY_VERSION');
            frame[3] = (layer << runtimeConstant('RELAY_LAYER_SHIFT')) | (kind & runtimeConstant('RELAY_KIND_MASK'));
            assert.equal(frameModule.toFrameBuffer(frame), frame);
            assert.deepEqual(frameModule.readFrameHeader(frame), { droppable: kind === 2, temporalLayer: layer });
        }
    }
});

test('the relay picks WebCodecs when available and whole images when not', () => {
    // Encoded path: VP8 video plus Opus audio, both from track processors.
    assert.match(runtimeSource, /function hasWebCodecs\(\)/);
    assert.match(runtimeSource, /typeof win\.VideoEncoder === 'function'/);
    assert.match(runtimeSource, /typeof win\.MediaStreamTrackProcessor === 'function'/);
    assert.match(runtimeSource, /codec: 'vp8'/);
    assert.match(runtimeSource, /codec: 'opus'/);
    // Fallback path for browsers without WebCodecs.
    assert.match(runtimeSource, /function startImagePump\(/);
    assert.match(runtimeSource, /'image\/jpeg', RELAY_IMAGE_QUALITY/);
    // Latency over fluidity: frames are skipped rather than queued.
    assert.match(runtimeSource, /if \(encoder\.encodeQueueSize > 2 \|\| isRelayBehind\(sender\)\) \{/);
    // The decoded picture reaches the existing texture through a canvas stream,
    // so nothing downstream needs to know the media was relayed.
    assert.match(runtimeSource, /canvas\.captureStream\(30\)/);
    assert.match(runtimeSource, /updateVideoSource\(receiver\.stream\)/);
});

test('a viewer is only live once a real frame arrives, and falls back to the relay if none does', () => {
    // ontrack no longer declares success by itself: that was the black screen.
    const ontrack = runtimeSource.match(/connection\.ontrack = function[\s\S]*?\n        \};/)?.[0] || '';
    assert.ok(ontrack, 'the viewer ontrack handler should still exist');
    assert.match(ontrack, /setBroadcastState\('viewer', 'connecting'\)/);
    assert.doesNotMatch(ontrack, /setBroadcastState\('viewer', 'live'\)/);
    assert.match(ontrack, /watchForFirstRemoteFrame\(\)/);

    // Live is declared by the frame watcher and by the relay painter, nowhere else.
    assert.match(runtimeSource, /function markPeerBroadcastLive\(\)/);
    assert.match(runtimeSource, /function markRelayLive\(receiver\)/);
    assert.match(runtimeSource, /requestVideoFrameCallback/);
    // Without media, the viewer asks the server to relay instead of waiting forever.
    assert.match(runtimeSource, /const PEER_FIRST_FRAME_TIMEOUT_MS = 6000;/);
    assert.match(runtimeSource, /type: 'relay-request'/);
});

test('relayed media is torn down with the broadcast, on both ends', () => {
    // Encoders and decoders outliving their broadcast would keep encoding into
    // the void and hold the capture alive.
    assert.match(runtimeSource, /function stopRelaySender\(\)/);
    assert.match(runtimeSource, /function stopRelayReceiver\(\)/);
    // Viewer leaving a broadcast, and the screen being destroyed.
    const detach = runtimeSource.match(/function detachRemoteBroadcast[\s\S]*?\n    \}/)?.[0] || '';
    assert.match(detach, /stopRelayReceiver\(\);/);
    // The sender stops when capture stops.
    const stopCapture = runtimeSource.match(/function stopCapture[\s\S]*?\n    \}/)?.[0] || '';
    assert.match(stopCapture, /stopRelaySender\(\);/);
    // The socket carrying the frames must be in binary mode or every frame
    // arrives as an unparseable string.
    assert.match(runtimeSource, /socket\.binaryType = 'arraybuffer';/);
    assert.match(runtimeSource, /if \(event\.data instanceof win\.ArrayBuffer\) \{\s*handleRelayFrame\(event\.data\);/);
});

test('one encoder serves the whole audience, reconfigured instead of duplicated', () => {
    // A second viewer must never start a second encoding.
    // A running encoder on the same live track is reused: the newcomer only
    // gets a keyframe (and the audio config, COLLAB-SCREEN-1).
    assert.match(runtimeSource, /running\.videoTrack === videoTrack && videoTrack\.readyState === 'live'\) \{[\s\S]*?requestRelayKeyframe\(\);\s*\n\s*return;/);
    // Audience changes retune that same encoder and resync viewers.
    assert.match(runtimeSource, /function updateRelayAudience\(message\)/);
    // That it is reconfigured, not duplicated: screenRelay.test.cjs.
    assert.match(runtimeSource, /sender\.keyframeRequested = true;/);
    // Exactly one VideoEncoder is ever constructed.
    assert.equal((runtimeSource.match(/new win\.VideoEncoder\(/g) || []).length, 1);
});

test('quality follows the audience down to a floor, because every viewer costs another copy', () => {
    const tiers = runtimeSource.match(/const RELAY_QUALITY_TIERS = \[[\s\S]*?\];/)?.[0] || '';
    assert.ok(tiers, 'the quality tiers should exist');
    // Descending bitrate with a floor, and a widest tier that catches any size.
    assert.match(tiers, /maxViewers: 2, bitrate: 1500000/);
    assert.match(tiers, /maxViewers: Infinity, bitrate: 350000/);
    const bitrates = [...tiers.matchAll(/bitrate: (\d+)/g)].map((match) => Number(match[1]));
    assert.deepEqual(bitrates, [...bitrates].sort((left, right) => right - left), 'tiers must descend');
    // The host is told the audience and what it is costing them upstream.
    assert.match(runtimeSource, /function describeRelayBroadcast\(sender\)/);
    assert.match(runtimeSource, /Mbps up/);
});

test('temporal layers are only requested when the browser confirms support', () => {
    assert.match(runtimeSource, /config\.scalabilityMode = 'L1T3';/);
    assert.match(runtimeSource, /await win\.VideoEncoder\.isConfigSupported\(layered\)/);
    assert.match(runtimeSource, /if \(support\?\.supported\) \{\s*\n\s*sender\.temporalLayers = true;/);
    // Without support the stream is still valid, just single-layer.
    assert.match(runtimeSource, /sender\.temporalLayers = false;\s*\n\s*return buildVideoEncoderConfig\(sender, rawFrame, false\);/);
    // The layer of each chunk comes from the encoder, not guessed.
    assert.match(runtimeSource, /metadata\?\.svc\?\.temporalLayerId \|\| 0/);
});

test('no viewer is ever refused: the capacity rejection is gone from both ends', () => {
    const broadcastSources = readConcatenated(BROADCAST_SERVER_FILES);
    assertAbsent(broadcastSources, /MAX_RELAY_VIEWERS/, { canary: /RELAY_THIN_ALL_DELTAS_BYTES/ });
    assertAbsent(broadcastSources, /relay-capacity/, { canary: /RELAY_THIN_ALL_DELTAS_BYTES/ });
    assert.doesNotMatch(runtimeSource, /relayCapacity/);
    // Congestion is handled by thinning per viewer instead.
    // The compiled relay policy is asked directly: a viewer is thinned by its
    // own backlog, the top layer first, every delta past the second threshold.
    const { shouldThinFrame } = require(path.join(projectRoot, 'out', 'core', 'server', 'broadcast', 'relayPolicy.js'));
    assert.equal(shouldThinFrame(512 * 1024, 1), false);
    assert.equal(shouldThinFrame(512 * 1024 + 1, 1), true);
    assert.equal(shouldThinFrame(512 * 1024 + 1, 0), false);
    assert.equal(shouldThinFrame(2 * 1024 * 1024, 0), false);
    assert.equal(shouldThinFrame(2 * 1024 * 1024 + 1, 0), true);
    assert.match(broadcastSources, /const RELAY_THIN_TOP_LAYER_BYTES/);
    assert.match(broadcastSources, /const RELAY_THIN_ALL_DELTAS_BYTES/);
});

test('viewers never publish broadcast state they do not own', () => {
    // The room's screen entity belongs to the sender. A viewer publishing
    // active:false from a server message once convinced the whole room a live
    // broadcast had stopped ("Live sharing stopped" on every guest).
    const stoppedCase = runtimeSource.match(/case 'broadcast-stopped':[\s\S]*?\n          return;/)?.[0] || '';
    assert.ok(stoppedCase, 'the broadcast-stopped handler should exist');
    const publishes = stoppedCase.match(/publishSharedScreenState\(\)/g) || [];
    assert.equal(publishes.length, 1, 'only one publish, and it belongs to the sender branch');
    assert.match(stoppedCase, /streamSourceType === 'local'[\s\S]*publishSharedScreenState\(\)/);
    assert.match(stoppedCase, /skipSharedPublish: true/);
    // Server-triggered detaches never publish the entity either: both ICE
    // failure handlers use the exact non-publishing call.
    assert.equal(
        (runtimeSource.match(/detachRemoteBroadcast\(message, \{ notifyServer: false, skipSharedPublish: true \}\)/g) || []).length,
        2,
    );
});

test('an early viewer waits instead of giving up, and rejoins are only suppressed per socket', () => {
    // Parked by the server: still connecting, nothing to tear down.
    assert.match(runtimeSource, /case 'viewer-waiting':/);
    // The rejoin guard compares the socket the join went out on, so a
    // reconnected socket can rejoin instead of hanging on "connecting".
    assert.match(runtimeSource, /refs\.joinAttemptSocket === refs\.signalingSocket/);
    assert.match(runtimeSource, /function scheduleViewerJoinWatchdog\(\)/);
    assert.match(runtimeSource, /const VIEWER_JOIN_RETRY_MS = 5000;/);
});

test('the relay takes ownership of the session away from the dying direct attempt', () => {
    // Starting the receiver closes the abandoned peer connections and cancels
    // the first-frame watchdog...
    const receiverStart = runtimeSource.match(/function startRelayReceiver[\s\S]*?const canvas = /)?.[0] || '';
    assert.match(receiverStart, /closeAllPeerConnections\(\);/);
    assert.match(receiverStart, /refs\.remoteFrameWatchTimer = null;/);
    // ...and both connection-state handlers stand down once a relay receiver
    // exists (the guard only appears there, once per handler).
    assert.equal((runtimeSource.match(/if \(refs\.relayReceiver\) \{\s*\n\s*return;\s*\n\s*\}/g) || []).length, 2);
});

test('a viewer only reaches live through its own first frame, never the sender snapshot', () => {
    // The status adoption skips active viewers...
    assert.match(runtimeSource, /state\.broadcastRole !== 'viewer'\s*\n\s*\) \{\s*\n\s*state\.broadcastStatus = snapshot\.broadcastStatus;/);
    // ...and applying an active broadcast preserves live only for a viewer
    // that already earned it.
    assert.match(runtimeSource, /const alreadyLiveViewer = state\.broadcastRole === 'viewer' && state\.broadcastStatus === 'live';/);
    // The server, for its part, parks early viewers instead of refusing them.
    const serverSource = readProjectFile(
        'src', 'core', 'server', 'broadcast', 'screenBroadcastSignalingServer.ts',
    );
    assert.match(serverSource, /private parkViewer\(/);
    assert.match(serverSource, /type: 'viewer-waiting'/);
    assertAbsent(readConcatenated(BROADCAST_SERVER_FILES), /'no-signal'/, { canary: /type: 'viewer-waiting'/ });
});

// ── Role-aware screen controls: join / share / leave, without accidents ──────

test('sharing over someone else\'s live broadcast is refused up front, with no detach', () => {
    const startCaptureBlock = runtimeSource.match(/async function startCapture\(intent\) \{[\s\S]*?\n    \}/)?.[0] || '';
    assert.ok(startCaptureBlock, 'startCapture should exist');
    // The old accident: detaching the viewer from the stream they were
    // watching before even opening the native picker.
    assert.doesNotMatch(startCaptureBlock, /detachRemoteBroadcast/);
    assert.match(startCaptureBlock, /if \(isForeignBroadcastActive\(\)\) \{/);
    assert.match(startCaptureBlock, /labels\.screenBusy/);
    // And the server guarantees it even if two clients race: the denied share
    // rolls back and returns to being a viewer.
    assert.match(runtimeSource, /case 'broadcast-denied':/);
    assert.doesNotMatch(runtimeSource, /broadcast-replaced/);
    const serverSource = readProjectFile(
        'src', 'core', 'server', 'broadcast', 'screenBroadcastSignalingServer.ts',
    );
    assert.match(serverSource, /type: 'broadcast-denied'/);
    assertAbsent(readConcatenated(BROADCAST_SERVER_FILES), /broadcast-replaced/, { canary: /type: 'broadcast-denied'/ });
    assert.match(serverSource, /previousBroadcaster\.socket\.readyState === WebSocket\.OPEN/);
});

test('leaving is explicit, local, and sticks until the viewer presses Join', () => {
    // Any non-sender pressing stop takes the leave path: opt-out plus a
    // detach that never publishes the room entity (it belongs to the sender).
    const stopBlock = runtimeSource.match(/function stopCapture\(message, options\) \{[\s\S]*?function attachTrackEndedListener/)?.[0] || '';
    assert.match(stopBlock, /state\.streamSourceType !== 'local'/);
    assert.match(stopBlock, /state\.viewerOptOut = true;/);
    assert.match(stopBlock, /skipSharedPublish: true/);
    // Every auto-join path respects the opt-out...
    assert.match(runtimeSource, /function ensureRemoteBroadcastSubscription[\s\S]*?if \(state\.viewerOptOut\) \{\s*\n\s*return;/);
    assert.match(runtimeSource, /\|\| state\.viewerOptOut\s*\|\| state\.broadcastRole !== 'viewer'/);
    // ...and only Join clears it (plus the broadcast ending or changing hands).
    assert.match(runtimeSource, /function joinBroadcast\(\) \{\s*\n\s*state\.viewerOptOut = false;/);
    assert.match(runtimeSource, /state\.viewerOptOut = false;\s*\n\s*\}\s*\n\s*if \(state\.streamSourceType !== 'local'\) \{/);
});

test('the center slot alternates Share and Join, and clicking content only shows who is sharing', () => {
    // Mutually exclusive predicates on the same slot: share needs a free
    // screen, join needs a live broadcast you are not watching.
    assert.match(runtimeSource, /const showShareButton = !fixedContent && state\.mode === 'idle' && !foreignBroadcast;/);
    assert.match(runtimeSource, /const showJoinButton = !fixedContent && expanded && foreignBroadcast && !watchingBroadcast;/);
    // The join button names the broadcaster, resolved from the room.
    assert.match(runtimeSource, /getBroadcasterDisplayName\(\)/);
    assert.match(runtimeSource, /getParticipant\?\.\(peerId\)/);
    // Clicking the content surface is wired to the info overlay and nothing else.
    assert.match(runtimeSource, /refs\.interactionPlane\.addEventListener\('click', function \(\) \{\s*\n[\s\S]{0,220}?showSharingInfoOverlay\(\);/);
    // The overlay is display-only: visible, never raycastable.
    assert.match(runtimeSource, /setEntityVisible\(refs\.infoOverlay, showInfoOverlay\);/);
    assert.doesNotMatch(runtimeSource, /setInteractive\(refs\.infoOverlay/);
    // And it fades on its own.
    assert.match(runtimeSource, /refs\.infoOverlayTimer = win\.setTimeout/);
});

test('a viewer auto-joins by default and settles to idle when the broadcast ends', () => {
    const runtime = runtimeModule.createRuntime({
        document: null,
        location: { protocol: 'https:', host: 'localhost:8443', hostname: 'localhost' },
        isSecureContext: true,
        WebSocket: undefined,
        setTimeout: () => 0,
        clearTimeout: () => undefined,
        __CODEXR_VIRTUAL_SCREEN_CONFIG__: { screenId: 'default', broadcastEnabled: true },
    });

    const activeEntity = {
        entityKind: 'screen',
        entityId: 'default',
        screenId: 'default',
        broadcastStatus: 'live',
        hasAudio: false,
        broadcast: { active: true, broadcasterPeerId: 'peer-sender', hasAudio: false, sourceKind: 'screen' },
    };

    // Default: an active broadcast pulls the viewer in (connecting), and
    // 'live' is never adopted from the sender's own status.
    runtime.applySharedScreenState(activeEntity);
    assert.equal(runtime.getState().broadcastRole, 'viewer');
    assert.equal(runtime.getState().broadcastStatus, 'connecting');
    assert.equal(runtime.getState().viewerOptOut, false);

    // The broadcast ends: back to idle, opt-out stays clear.
    runtime.applySharedScreenState({
        ...activeEntity,
        broadcastStatus: 'idle',
        broadcast: { active: false, broadcasterPeerId: '', hasAudio: false, sourceKind: 'screen' },
    });
    assert.equal(runtime.getState().broadcastStatus, 'idle');
    assert.equal(runtime.getState().viewerOptOut, false);

    // A new broadcast pulls them in again.
    runtime.applySharedScreenState(activeEntity);
    assert.equal(runtime.getState().broadcastStatus, 'connecting');
});

// Characterization of the screen chrome (refreshUi, W5-50): a real runtime
// instance on a recording fake A-Frame document. Every attribute write,
// raycaster-class toggle and button glyph is recorded while the public API
// walks the screen through its states (expanded/minimized, look-at, follow,
// size, a foreign broadcast arriving and ending, fixed content). The
// transcript is hashed, so refreshUi can be split into flags / visibility /
// glyphs / styles with proof that every write happens identically and in
// the same order.
function screenChromeTranscript(config, steps, setup) {
    const log = [];
    const elements = [];
    const vector = () => ({ x: 0, y: 0, z: 0, set() {}, copy() {} });
    function fakeEntity(tag) {
        const entity = {
            tagName: tag, style: {}, dataset: {}, attrs: {}, children: [], isConnected: true, hasLoaded: true, components: {},
            object3D: { position: vector(), rotation: vector(), scale: vector(), quaternion: { copy() {} }, getWorldPosition() {}, getWorldQuaternion() {}, updateMatrixWorld() {} },
            classList: {
                set: new Set(),
                add(name) { this.set.add(name); },
                remove(name) { this.set.delete(name); },
                contains(name) { return this.set.has(name); },
                toggle(name, force) {
                    if (force) { this.set.add(name); } else { this.set.delete(name); }
                    log.push(`${entity.attrs.id || tag} class ${name}=${!!force}`);
                    return !!force;
                },
            },
            setAttribute(key, value) {
                this.attrs[key] = value;
                log.push(`${this.attrs.id || tag} ${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`);
            },
            getAttribute(key) { return this.attrs[key]; },
            removeAttribute(key) { delete this.attrs[key]; },
            appendChild(child) { this.children.push(child); return child; },
            removeChild() {}, remove() {}, addEventListener() {}, removeEventListener() {}, emit() {},
            querySelector: () => null, querySelectorAll: () => [],
            play: () => Promise.resolve(), pause() {}, load() {},
        };
        elements.push(entity);
        return entity;
    }
    const scene = fakeEntity('a-scene');
    const win = {
        document: {
            createElement: fakeEntity,
            querySelector: (selector) => (selector === 'a-scene' ? scene : null),
            querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, body: fakeEntity('body'),
        },
        location: { protocol: 'https:', host: 'localhost:8443', hostname: 'localhost' },
        isSecureContext: true,
        setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, addEventListener() {},
        console: { log() {}, warn() {}, error() {} },
    };
    setup?.(win, scene);
    const runtime = runtimeModule.createRuntime(win);
    const transcript = [];
    const record = (label, action) => {
        log.length = 0;
        action(runtime);
        const glyphs = elements
            .filter((entity) => entity.__codexrGlyph !== undefined)
            .map((entity) => `${entity.attrs.id || entity.tagName}:${entity.__codexrGlyph}`);
        transcript.push(`## ${label}`, ...log, `glyphs ${glyphs.join(' | ')}`);
    };
    record('init', (screen) => screen.init(config));
    for (const [label, action] of steps) {
        record(label, action);
    }
    return transcript;
}

const foreignBroadcast = {
    entityKind: 'screen', entityId: 'default', screenId: 'default', broadcastStatus: 'live', hasAudio: false,
    broadcast: { active: true, broadcasterPeerId: 'peer-sender', broadcasterName: 'Ana', hasAudio: false, sourceKind: 'screen' },
};

// [transcript lines, sha256 of the transcript] per screen kind.
// Re-recorded for the XR epic's panel fix: the only differences from the
// previous recording are the opaque frame material and the status line width
// (frame width - 0.3 instead of frame width + 1.4).
// Re-recorded for #828: only button label values and the label
// widths of the look-at, share, join and Enable Audio buttons changed (atlas glyphs, same order
// and number of writes).
// #1191 re-recorded: only the writes of the new sound button were added.
// #1460 re-recorded: only the places of the header buttons changed (same writes, same order).
// The microphone button of a headset re-recorded: only its own writes were added.
const SCREEN_CHROME_CHARACTERIZATION = {
    broadcast: [3450, 'e0d6a409eaf57cbbb29ddef5ac2e68d2b5c0d1f0f52a3eeeab3930e810fc3598'],
    fixed: [972, '97c1cabd5983eb3f5099a88070ee3ef00974781271562a5f6d54f2e6b894cbbc'],
};

test('the screen chrome renders identically through every state (characterization)', () => {
    const broadcastScreen = screenChromeTranscript({ screenId: 'default', broadcastEnabled: true }, [
        ['minimize', (screen) => screen.minimize()],
        ['expand', (screen) => screen.expand()],
        ['look-at off', (screen) => screen.toggleLookAtCamera()],
        ['follow on', (screen) => screen.toggleFollow()],
        ['follow off', (screen) => screen.toggleFollow()],
        ['bigger', (screen) => screen.adjustSize(1)],
        ['renamed', (screen) => screen.setDisplayName('Board')],
        ['foreign broadcast', (screen) => screen.applySharedScreenState(foreignBroadcast)],
        ['minimized during broadcast', (screen) => screen.minimize()],
        ['expanded during broadcast', (screen) => screen.expand()],
        ['broadcast ends', (screen) => screen.applySharedScreenState({
            ...foreignBroadcast, broadcastStatus: 'idle', broadcast: { active: false, broadcasterPeerId: '', hasAudio: false, sourceKind: 'screen' },
        })],
    ]);
    runtimeModule.registerContentProvider('characterization-fixed', () => null);
    const fixedScreen = screenChromeTranscript({
        screenId: 'fixed-characterization', contentKind: 'fixed', contentProviderId: 'characterization-fixed',
    }, [
        ['minimize', (screen) => screen.minimize()],
        ['expand', (screen) => screen.expand()],
    ]);
    const digest = (lines) => require('node:crypto').createHash('sha256').update(lines.join('\n')).digest('hex');
    assert.deepEqual(
        { broadcast: [broadcastScreen.length, digest(broadcastScreen)], fixed: [fixedScreen.length, digest(fixedScreen)] },
        SCREEN_CHROME_CHARACTERIZATION,
    );
});

test('#1460 no button of the header stands in front of a handle, at any size', () => {
    let created = [];
    const elementNamed = (id) => created.filter((entity) => entity.attrs.id === id).at(-1);
    const boxOf = (entity) => { const [x, y] = entity.attrs.position.split(' ').map(Number); return { x, y, w: Number(entity.attrs.width) / 2, h: Number(entity.attrs.height) / 2 }; };
    const overlap = (a, b) => Math.abs(a.x - b.x) < a.w + b.w - 1e-6 && Math.abs(a.y - b.y) < a.h + b.h - 1e-6;
    const checked = [];
    const check = () => {
        const handles = ['codexrResizeTopRight', 'codexrMoveTop'].map((id) => boxOf(elementNamed(id)));
        const buttons = created.filter((entity) => /^codexrHeader/.test(entity.attrs.id || ''));
        buttons.forEach((button) => assert.equal(handles.some((handle) => overlap(handle, boxOf(button))), false, button.attrs.id));
        checked.push(buttons.length);
    };
    const sizes = [-1, -1, -1, -1, -1, -1, 1, 1, 1, 1, 1, 1, 1, 1].map((step) => ['size', (screen) => { screen.adjustSize(step); check(); }]);
    screenChromeTranscript({ screenId: 'corners' }, sizes, (win) => {
        const create = win.document.createElement;
        created = [];
        win.document.createElement = (tag) => { const entity = create(tag); created.push(entity); return entity; };
    });
    assert.deepEqual(checked, sizes.map(() => 4));
});

// #707 (VR review, frameloop): a standalone headset fires no window animation
// frames while an immersive session presents; only the XR session's loop
// runs. The face-camera, follow and drag loops waited on the window's frames,
// so in VR screens stopped turning to the user and drags froze.
test('screen loops run on the XR session frames while a headset presents', () => {
    const sessionFrames = [];
    const windowFrames = [];
    const fallbackTimers = [];
    screenChromeTranscript({ screenId: 'headset-loop' }, [
        ['look-at off', (screen) => screen.toggleLookAtCamera()],
        ['look-at on', (screen) => screen.toggleLookAtCamera()],
    ], (win, scene) => {
        // Window frames are requested and never answered, as on a Quest.
        win.requestAnimationFrame = (callback) => { windowFrames.push(callback); return windowFrames.length; };
        win.setTimeout = (callback, delay) => { fallbackTimers.push(delay); return fallbackTimers.length; };
        scene.xrSession = {
            requestAnimationFrame(callback) { sessionFrames.push(callback); return sessionFrames.length; },
            cancelAnimationFrame() {},
            addEventListener() {}, removeEventListener() {},
        };
    });
    assert.ok(sessionFrames.length >= 1, 'the face-camera loop asks the XR session for its next frame');
    // Driving only the session's frames keeps the loop alive: each frame
    // schedules the next one on the session again.
    for (let frame = 0; frame < 3; frame += 1) {
        const pending = sessionFrames.splice(0);
        assert.ok(pending.length >= 1, `frame ${frame}: the loop is still scheduled on the session`);
        pending.forEach((callback) => callback(frame * 11));
    }
    assert.ok(sessionFrames.length >= 1, 'still running after three session frames');
    // The 50 ms fallback runs on the scene window's clock, never on the host
    // global: a bare setTimeout kept the loop alive after the test ended and
    // later threw inside unrelated tests ("THREE.Matrix4 is not a constructor").
    assert.ok(fallbackTimers.includes(50), 'the fallback timer goes through win.setTimeout');
});

// #828 (VR review N10-3): the header buttons were labelled with geometric shapes
// (U+25C8 U+25CE U+25A3 U+25B6 U+2212...) that the scene's MSDF atlas does
// not hold, so three-bmfont-text drew nothing and look-at, follow, share,
// restore and the legend toggle were blank squares (no hover tooltip in VR).
// Every label the chrome writes, through every state, must be drawable, and
// a button's label must fit inside the button on one line: the join label
// shortens a long sharer name with an ellipsis.
function chromeLabelReport(sharerName) {
    const { font, inkWidth, unsupportedCharacters, wraps } = require(path.join(projectRoot, 'test', 'helpers', 'sceneTextFont.cjs'));
    const created = [];
    const missing = new Map();
    const overflowing = new Map();
    const texts = new Set();
    const inspect = (label) => {
        created.filter((entity) => entity.tagName === 'a-text').forEach((text) => {
            const value = String(text.attrs.value ?? '');
            texts.add(value);
            const bad = unsupportedCharacters(value);
            if (bad.length) { missing.set(`${label}: ${JSON.stringify(value)}`, bad.join(' ')); }
        });
        created.filter((entity) => entity.__codexrTextEntity).forEach((button) => {
            const id = String(button.attrs.id || '');
            const text = button.__codexrTextEntity.attrs;
            const width = inkWidth(text.value, text.width, text['wrap-count']);
            if (width > Number(button.attrs.width)) {
                overflowing.set(`${label}: ${id} ${JSON.stringify(text.value)}`, `${width.toFixed(3)} > ${button.attrs.width}`);
            }
            if (wraps(text.value, text['wrap-count'])) {
                overflowing.set(`${label}: ${id} ${JSON.stringify(text.value)}`, `wraps at wrap-count ${text['wrap-count']}`);
            }
        });
    };
    const steps = [
        ['minimize', (screen) => screen.minimize()],
        ['expand', (screen) => screen.expand()],
        ['look-at off', (screen) => screen.toggleLookAtCamera()],
        ['follow on', (screen) => screen.toggleFollow()],
        ['foreign broadcast', (screen) => screen.applySharedScreenState(foreignBroadcast)],
        ['content clicked', (screen) => screen.applySharedScreenState({ ...foreignBroadcast, broadcastStatus: 'live' })],
        ['minimized during broadcast', (screen) => screen.minimize()],
    ].map(([label, action]) => [label, (screen) => { action(screen); inspect(label); }]);
    // The scene font and, for a named sharer, a collaboration client: both
    // are read from the runtime's global (window in a scene).
    const saved = { font: globalThis.CodeXRTextFont, collaboration: globalThis.CodeXRCollaborationRuntime };
    globalThis.CodeXRTextFont = font;
    if (sharerName) {
        const client = new Proxy({
            connect() {},
            getParticipant: (peerId) => (peerId === 'peer-sender' ? { displayName: sharerName } : null),
        }, { get: (target, key) => (key in target ? target[key] : () => undefined) });
        globalThis.CodeXRCollaborationRuntime = { getClient: () => client };
    }
    try {
        screenChromeTranscript({ screenId: `glyph-coverage-${sharerName ? 'named' : 'anonymous'}`, broadcastEnabled: true }, [['init', () => inspect('init')], ...steps], (win) => {
            const createElement = win.document.createElement;
            win.document.createElement = (tag) => {
                const entity = createElement(tag);
                created.push(entity);
                return entity;
            };
        });
    } finally {
        globalThis.CodeXRTextFont = saved.font;
        globalThis.CodeXRCollaborationRuntime = saved.collaboration;
    }
    assert.ok(created.some((entity) => entity.__codexrTextEntity), 'the chrome built its buttons');
    return { missing: Object.fromEntries(missing), overflowing: Object.fromEntries(overflowing), texts: [...texts] };
}

test('every screen chrome label is drawn by the scene font and fits its button', () => {
    const report = chromeLabelReport(null);
    assert.deepEqual(report.missing, {}, 'characters the scene font cannot draw');
    assert.deepEqual(report.overflowing, {}, 'labels wider than their button (metres)');
    assert.ok(report.texts.includes('→ Join · Another participant'), 'the default sharer name fits whole');
});

test('a long or non-Latin sharer name is shortened and folded, never overflowing or vanishing', () => {
    const long = chromeLabelReport('Maximiliano Fernández-Villaverde de la Peña');
    assert.deepEqual(long.missing, {});
    assert.deepEqual(long.overflowing, {}, 'labels wider than their button (metres)');
    assert.ok(long.texts.some((value) => /^→ Join · Maximiliano .*…$/.test(value)), long.texts.join(' | '));
    const wide = chromeLabelReport('WWWWWWWWWWWWWWWWWWWWWWWW');
    assert.deepEqual(wide.overflowing, {}, 'labels wider than their button (metres)');
    const cjk = chromeLabelReport('李雷');
    assert.deepEqual(cjk.missing, {}, 'a name outside the atlas is folded to "?"');
    assert.ok(cjk.texts.includes('→ Join · ??'), cjk.texts.join(' | '));
});

test('#1191 one button mutes what sounds in the screen, for this person only', () => {
    const state = { voiceMuted: false, voice: false };
    const seen = [];
    screenChromeTranscript({ screenId: 'default' }, [
        ['nothing sounds', (screen) => seen.push(screen.getState())],
        ['the AI may talk', (screen) => {
            screen.setSoundSource({ present: () => state.voice, muted: () => state.voiceMuted, setMuted: (muted) => { state.voiceMuted = muted; } });
            state.voice = true;
            screen.refreshSound();
            seen.push(screen.getState());
        }],
        ['muted', (screen) => { screen.setSoundMuted(true); seen.push(screen.getState()); }],
        ['heard again', (screen) => { screen.setSoundMuted(false); seen.push(screen.getState()); }],
    ]);
    assert.deepEqual(seen.map(({ soundPresent, soundMuted }) => [soundPresent, soundMuted]), [[false, false], [true, false], [true, true], [true, false]]);
    assert.equal(state.voiceMuted, false);
});

test('#1202 the panel beside the screen: shown while it has something, folded away with the screen, bigger with it', () => {
    const told = [];
    const seen = [];
    let given = null;
    const look = (screen) => seen.push([screen.isSidePanelShown('right'), told.at(-1)]);
    const log = screenChromeTranscript({ screenId: 'default' }, [
        ['mounted', (screen) => {
            screen.setSidePanel((container, design) => { given = design; return { setShown: (shown) => told.push(shown) }; }, 'right');
            look(screen);
        }],
        ['something to show', (screen) => { screen.setSidePanelActive(true, 'right'); look(screen); }],
        ['minimized', (screen) => { screen.minimize(); look(screen); }],
        ['expanded', (screen) => { screen.expand(); look(screen); }],
        ['nothing to show', (screen) => { screen.setSidePanelActive(false, 'right'); look(screen); }],
        ['removed', (screen) => { screen.setSidePanelActive(true, 'right').setSidePanel(null, 'right'); seen.push([screen.isSidePanelShown('right')]); }],
    ]);
    assert.deepEqual(seen, [[false, false], [true, true], [false, false], [true, true], [false, false], [false]]);
    assert.ok(given.width > 0 && given.height > 0 && typeof given.setInteractive === 'function');
    assert.match(JSON.stringify(log), /SidePanel/);
});

test('#1228 a panel at each edge: its own state, and only an open one keeps the other screens away', () => {
    const seen = [];
    const look = (screen) => {
        const { left, right } = screen.sidePanelExtents(4.8);
        seen.push([screen.isSidePanelShown('left'), screen.isSidePanelShown('right'), left > 0, right > 0]);
    };
    screenChromeTranscript({ screenId: 'default' }, [
        ['both, the left one folded', (screen) => {
            screen.setSidePanel(() => ({}), 'left').setSidePanel(() => ({}), 'right');
            screen.setSidePanelActive(true, 'left', true).setSidePanelActive(true, 'right');
            look(screen);
        }],
        ['the left one open', (screen) => { screen.setSidePanelActive(true, 'left', false); look(screen); }],
        ['the right one gone', (screen) => { screen.setSidePanelActive(false, 'right'); look(screen); }],
        ['minimized', (screen) => { screen.minimize(); look(screen); }],
    ]);
    assert.deepEqual(seen, [[true, true, false, true], [true, true, true, true], [true, false, true, false], [false, false, false, false]]);
});

test('#1196 the row above the screen: microphone (in a headset), sound, language and chat, each only while it has something to do', () => {
    const voice = { muted: false, missing: false, language: '', chat: '', microphone: '', offered: 0 };
    const rows = [];
    const look = (screen) => rows.push(screen.refreshSound().getState().soundRow);
    screenChromeTranscript({ screenId: 'default' }, [
        ['a guest', (screen) => {
            screen.setSoundSource({ present: () => true, muted: () => voice.muted, setMuted: (muted) => { voice.muted = muted; }, missing: () => voice.missing, language: () => voice.language, chat: () => voice.chat, microphone: () => voice.microphone });
            look(screen);
        }],
        ['whoever talks to the chat', (screen) => { Object.assign(voice, { language: 'ES', chat: 'Claude Code · demo' }); look(screen); }],
        ['muted, folded away', (screen) => { screen.setSoundMuted(true); screen.minimize(); look(screen); }],
        ['without the voice on this computer', (screen) => { Object.assign(voice, { muted: false, missing: true }); look(screen); }],
        ['in a headset, muted', (screen) => { Object.assign(voice, { missing: false, microphone: 'muted' }); look(screen); }],
        ['in a headset, heard', (screen) => { voice.microphone = 'open'; look(screen); }],
    ]);
    assert.deepEqual(rows, [
        ['', 'Mute sound', '', ''],
        ['', 'Mute sound', 'ES', 'Claude Code · demo'],
        ['', 'Unmute sound', 'ES', 'Claude Code · demo'],
        ['', 'Get voice', 'ES', 'Claude Code · demo'],
        ['Unmute mic', 'Mute sound', 'ES', 'Claude Code · demo'],
        ['Mute mic', 'Mute sound', 'ES', 'Claude Code · demo'],
    ]);
});

test('#1300 the sound of a relayed screen wakes every time it was taken away, not only the first', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../../templates/components/codexr/virtual-screen/virtualScreenRuntime/relayTransport.js'), 'utf8');
    const listeners = {};
    const track = { stop() {} };
    const document = {
        createElement: () => ({ getContext: () => ({}), captureStream: () => ({ addTrack() {}, getTracks: () => [track] }) }),
        addEventListener: (type, listener) => { listeners[type] = listener; },
        removeEventListener: (type, listener) => { if (listeners[type] === listener) { delete listeners[type]; } },
    };
    let sound;
    class AudioContext {
        constructor() { this.state = 'running'; sound = this; }
        createMediaStreamDestination() { return { stream: { getAudioTracks: () => [track] } }; }
        async resume() { this.set('running'); }
        async close() { this.set('closed'); }
        set(state) { this.state = state; this.onstatechange?.(); }
    }
    const state = { audioUnlockRequired: false };
    const refs = { config: { labels: {} } };
    const nothing = () => undefined;
    const relay = new Function('win', 'refs', 'state', 'getDocument', 'closeAllPeerConnections', 'setBroadcastState', 'updateStatus', 'refreshUi',
        `${source}\nreturn { startRelayReceiver, stopRelayReceiver, followRemoteSound };`)({ AudioContext, clearTimeout }, refs, state, () => document, nothing, nothing, nothing, nothing);
    assert.equal(typeof relay.followRemoteSound, 'function');
    relay.startRelayReceiver({ hasAudio: true });
    assert.equal(state.audioUnlockRequired, false);
    for (const taken of ['suspended', 'interrupted', 'suspended']) {
        sound.set(taken);
        assert.equal(state.audioUnlockRequired, true, taken);
        listeners.pointerup();
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual([sound.state, state.audioUnlockRequired], ['running', false], taken);
    }
    // A call also pauses the element that plays it, and that is all there is when the picture comes directly.
    const audio = { srcObject: {}, paused: true, play: async () => { audio.paused = false; } };
    Object.assign(refs, { remoteAudioSource: audio });
    Object.assign(state, { streamSourceType: 'remote' });
    relay.followRemoteSound();
    assert.equal(state.audioUnlockRequired, true, 'paused');
    listeners.visibilitychange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([audio.paused, state.audioUnlockRequired], [false, false]);
    relay.stopRelayReceiver();
    assert.deepEqual([listeners, state.audioUnlockRequired], [{}, false], 'nothing is left behind');
});

test('#1385 a shared screen whose connection says nothing for a minute connects again', async () => {
    const sockets = [];
    const waiting = new Map();
    screenChromeTranscript({ screenId: 'default', broadcastEnabled: true }, [], (win) => {
        win.WebSocket = class {
            static OPEN = 1;
            static CONNECTING = 0;
            constructor(url) { this.readyState = 0; if (url.endsWith('/codexr-broadcast')) { sockets.push(this); } }
            send() {}
            close() { this.readyState = 2; }
        };
        win.RTCPeerConnection = class {};
        win.CustomEvent = class {};
        win.document.dispatchEvent = () => true;
        win.ArrayBuffer = ArrayBuffer;
        win.setTimeout = (run, ms) => { const id = Symbol(ms); waiting.set(id, { run, ms }); return id; };
        win.clearTimeout = (id) => { waiting.delete(id); };
    });
    const [socket] = sockets;
    socket.readyState = 1;
    socket.onopen();
    socket.onmessage({ data: '{"type":"heartbeat"}' });
    const minutes = [...waiting.values()].filter(({ ms }) => ms === 60_000);
    assert.equal(minutes.length, 1, 'each message starts the minute again');
    minutes[0].run();
    assert.equal(socket.readyState, 2);
    for (let i = 0; i < 40 && sockets.length < 2; i += 1) { await new Promise((resolve) => { setTimeout(resolve, 100); }); }
    assert.equal(sockets.length, 2);
    minutes[0].run();
    assert.equal(sockets[1].readyState, 0, 'what the old connection left waiting does not touch the new one');
});

test('#1401 the screen that folded because a share stopped opens again when its idle content returns', async () => {
    const pressed = {};
    let screen;
    screenChromeTranscript({ screenId: 'default' }, [['call', (runtime) => { screen = runtime; runtime.setIdleContent(() => null); }]], (win) => {
        const { createElement } = win.document;
        win.document.createElement = (tag) => {
            const element = createElement(tag);
            element.addEventListener = (type, run) => { if (type === 'click') { pressed[element.attrs.id] = run; } };
            return element;
        };
        win.navigator = { mediaDevices: { getDisplayMedia: async () => ({ getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] }) } };
        win.CustomEvent = class {};
        win.document.dispatchEvent = () => true;
    });
    const folded = () => screen.getState().presentationMode === 'minimized';
    const stop = pressed[Object.keys(pressed).find((id) => id?.endsWith('HeaderStop'))];
    const shareAndStop = async () => { await screen.startCapture('screen'); assert.equal(folded(), false); stop(); };

    await shareAndStop();
    assert.equal(folded(), true, 'another analysis: there is no call to show');
    screen.setIdleContentActive(true);
    assert.equal(folded(), false);
    await shareAndStop();
    assert.equal(folded(), false, 'the call was waiting');

    screen.setIdleContentActive(false);
    await shareAndStop();
    screen.expand();
    screen.minimize();
    screen.setIdleContentActive(true);
    assert.equal(folded(), true, 'somebody folded it on purpose');
});

test('#1424 a shared screen that is removed says nothing more to the room, which would bring it back', async (t) => {
    let screen;
    const said = [];
    const client = { connect() {}, sendEntityState: (entity) => said.push(entity.broadcast?.active) };
    t.after(() => { delete globalThis.CodeXRCollaborationRuntime; });
    screenChromeTranscript({ screenId: 'second' }, [['call', (runtime) => { screen = runtime; }]], (win) => {
        win.navigator = { mediaDevices: { getDisplayMedia: async () => ({ getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] }) } };
        win.CustomEvent = class {};
        win.document.dispatchEvent = () => true;
        globalThis.CodeXRCollaborationRuntime = { getClient: () => client };
    });
    await screen.startCapture('screen');
    assert.ok(said.length > 0, 'while it is there, the room follows it');
    said.length = 0;
    screen.destroy();
    assert.deepEqual(said, []);
});

test('#1560 a screen that starts folded stays as somebody of the room left it', () => {
    const modes = [];
    const told = [];
    const look = (screen) => modes.push(screen.getState().presentationMode);
    const room = (presentationMode, presentationChosen) => ({ entityKind: 'screen', entityId: 'guide', presentationMode, presentationChosen });
    const run = (steps) => {
        modes.length = 0;
        screenChromeTranscript({ screenId: 'guide' }, [['steps', (screen) => {
            screen.setManagerCallbacks({ onStateChange: (state) => told.push(state.presentationChosen) });
            steps.forEach((step) => { step(screen); look(screen); });
        }]]);
        return [...modes];
    };
    // Untouched: it follows the analysis, tells nobody, and a guest whose room has it open by default does not open it.
    assert.deepEqual(run([(s) => s.restAs('minimized'), (s) => s.applySharedScreenState(room('expanded', false)), (s) => s.restAs('expanded')]), ['minimized', 'minimized', 'expanded']);
    assert.deepEqual(told, []);
    // Opened by the person: the room is told, and the analysis does not fold it again.
    assert.deepEqual(run([(s) => s.restAs('minimized'), (s) => s.expand(), (s) => s.restAs('minimized')]), ['minimized', 'expanded', 'expanded']);
    assert.deepEqual(told, [true]);
    // Folded by the analysis it leaves no bar behind; folded by a person it does.
    const frames = screenChromeTranscript({ screenId: 'guide' }, [
        ['rest', (screen) => screen.restAs('minimized')], ['open', (screen) => screen.expand()], ['fold', (screen) => screen.minimize()],
    ]).join('\n').split('## ').slice(2).map((part) => part.match(/Frame\S* visible=(\w+)/)?.[1]);
    assert.deepEqual(frames, ['false', 'true', 'true']);
    // Opened by another person, before or after this page starts.
    assert.deepEqual(run([(s) => s.restAs('minimized'), (s) => s.applySharedScreenState(room('expanded', true))]), ['minimized', 'expanded']);
    assert.deepEqual(run([(s) => s.applySharedScreenState(room('expanded', true)), (s) => s.restAs('minimized')]), ['expanded', 'expanded']);
});

test('#1559 the call buttons are above the screen, clear of its header, at any size and folded', () => {
    const transcript = JSON.stringify(screenChromeTranscript({ screenId: 'default' }, [
        ['call', (screen) => { screen.setSoundSource({ present: () => true, muted: () => false, setMuted() {}, missing: () => false, language: () => 'ES', chat: () => 'Claude Code' }); screen.refreshSound(); screen.minimize(); }],
    ]));
    const heights = [...transcript.matchAll(/codexrScreenSound\S* position=\S+ (\S+) /g)].map((match) => Number(match[1]));
    assert.ok(heights.length > 0 && heights.every((y) => y > 0.4), heights.join());
});

test('#1572 a screen tells the room where it is before its entity has loaded, never 0 0 0', (t) => {
    const degrees = 180 / Math.PI;
    const anchored = { x: 0, y: 4.2, z: -22 };
    const start = (screenId, room) => {
        const told = [];
        let created = 0;
        // The snapshot of the room is already here when the scene loads: the screen speaks as soon as it exists.
        const client = {
            connect() {}, sendEntityState: (entity) => told.push(entity),
            registerEntityRuntime(entity) { if (room) { entity.applySharedState(room); } else { entity.publishInitialSharedState(); } },
        };
        globalThis.CodeXRCollaborationRuntime = { getClient: () => client };
        screenChromeTranscript({ screenId, anchoredPosition: anchored, anchoredRotation: { x: 0, y: 30, z: 0 }, lookAtCameraEnabled: false }, [['touched', (screen) => {
            if (room) { screen.minimize(); }
        }]], (win) => {
            const create = win.document.createElement;
            win.document.createElement = (tag) => {
                created += 1;
                const entity = create(tag);
                const place = (order) => ({ x: 0, y: 0, z: 0, order, set(x, y, z, turned) { Object.assign(this, { x, y, z, order: turned }); } });
                entity.hasLoaded = false;
                Object.assign(entity.object3D, { position: place(), rotation: place('XYZ') });
                // As A-Frame does: these two are read from the object, and the attribute reaches it when the entity loads.
                entity.getAttribute = (key) => {
                    const { position, rotation } = entity.object3D;
                    if (key === 'position') { return position; }
                    if (key === 'rotation') { return { x: rotation.x * degrees, y: rotation.y * degrees, z: rotation.z * degrees }; }
                    return entity.attrs[key];
                };
                return entity;
            };
        });
        assert.ok(created > 0 && told.length > 0, 'the screen is there and has spoken');
        const { position, rotation } = told.at(-1).transform;
        return { position, turned: Math.round(rotation.y) };
    };
    t.after(() => { delete globalThis.CodeXRCollaborationRuntime; });

    assert.deepEqual(start('default'), { position: anchored, turned: 30 });
    assert.deepEqual(start('codexr-guide'), { position: anchored, turned: 30 });
    // Moved by somebody of the room: who arrives and touches it leaves it there.
    const moved = { position: { x: 3, y: 5, z: -8 }, rotation: { x: 0, y: 90, z: 0 } };
    assert.deepEqual(start('default', { entityKind: 'screen', entityId: 'default', transform: moved }), { position: moved.position, turned: 90 });
});
