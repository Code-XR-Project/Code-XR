// == virtualScreenRuntime.js | sharedState (assembled per manifest.json; see COMPONENTS.md) ==
    function setSharedBroadcastState(snapshot) {
      refs.broadcastState = normalizeBroadcastState(snapshot);
      return refs.broadcastState;
    }

    function syncLocalBroadcastState() {
      if (state.streamSourceType === 'local') {
        setSharedBroadcastState({
          active: state.broadcastStatus === 'connecting' || state.broadcastStatus === 'live',
          broadcasterPeerId: getOwnPeerId() || getOwnerPeerId(),
          hasAudio: state.hasAudio,
          sourceKind: state.lastIntent || 'screen',
        });
        return refs.broadcastState;
      }
      if (state.streamSourceType !== 'remote' && state.broadcastRole !== 'viewer') {
        setSharedBroadcastState({
          active: false,
          broadcasterPeerId: '',
          hasAudio: false,
          sourceKind: refs.broadcastState?.sourceKind || '',
        });
      }
      return refs.broadcastState;
    }

    function getManagerCallbacks() {
      return refs.managerCallbacks || null;
    }

    function setMode(mode, message) {
      state.mode = mode;
      if (typeof message === 'string' && message.length > 0) {
        state.statusMessage = message;
      }
      if (mode === 'idle') {
        state.chromeVisible = false;
      }
      layout();
      refreshUi();
    }

    function getTransformSnapshot() {
      if (!refs.root) {
        return null;
      }
      return {
        position: cloneVector(refs.root.getAttribute('position')),
        rotation: cloneVector(refs.root.getAttribute('rotation')),
      };
    }

    function buildSharedScreenState() {
      const broadcast = syncLocalBroadcastState();
      return {
        entityKind: 'screen',
        entityId: getScreenId(),
        screenId: getScreenId(),
        ownerPeerId: getOwnerPeerId() || null,
        managed: !!refs.config.managedScreen,
        // Subtype markers: remote peers use these to materialize fixed-content
        // screens through the provider registry instead of a video screen.
        contentKind: refs.config.contentKind || 'broadcast',
        contentProviderId: refs.config.contentProviderId || '',
        contentDesignWidth: refs.config.contentDesignWidth || 0,
        aspectRatio: refs.config.aspectRatio || 0,
        displayName: getDisplayName(),
        presentationMode: state.presentationMode,
        presentationChosen: state.presentationChosen,
        lookAtCameraEnabled: state.lookAtCameraEnabled,
        follow: state.follow,
        followPeerId: state.followPeerId,
        screenWidth: state.screenWidth,
        broadcastStatus: state.broadcastStatus,
        hasAudio: state.hasAudio,
        collaborationSource: refs.config.collaborationSource || 'local',
        broadcast,
        transform: getTransformSnapshot(),
      };
    }

    /**
     * The broadcast fields of a screen belong to its broadcaster. Anyone else
     * leaves them out, so a resize or a minimize by a viewer cannot announce
     * "not live" for the whole room (COLLAB-SCREEN-5). The broadcaster keeps
     * them for one more publish after it stops, which is how the room learns
     * the share ended.
     */
    function stripForeignBroadcastFields(sharedState) {
      if (state.streamSourceType === 'local') {
        refs.publishedAsBroadcaster = true;
        return sharedState;
      }
      if (refs.publishedAsBroadcaster) {
        refs.publishedAsBroadcaster = false;
        return sharedState;
      }
      const stripped = { ...sharedState };
      delete stripped.broadcast;
      delete stripped.broadcastStatus;
      delete stripped.hasAudio;
      return stripped;
    }

    function publishSharedScreenState(eventType) {
      // A removed screen that still told its last state would be a new one for the room (#1424).
      if (refs.destroyed || state.suppressSharedPublish || refs.config.collaborationEnabled === false) {
        return false;
      }
      const sharedState = stripForeignBroadcastFields(buildSharedScreenState());
      const managerCallbacks = getManagerCallbacks();
      if (managerCallbacks?.onStateChange) {
        return managerCallbacks.onStateChange(sharedState, {
          eventType: eventType || 'entity-updated',
        }) !== false;
      }
      const client = getCollaborationClient();
      if (!client || typeof client.sendEntityState !== 'function') {
        return false;
      }
      return client.sendEntityState(sharedState, eventType || 'entity-updated');
    }

    function publishSharedTransform(forceImmediate) {
      if (state.suppressSharedPublish || refs.config.collaborationEnabled === false) {
        return false;
      }
      const send = function () {
        refs.sharedTransformTimer = null;
        const transform = getTransformSnapshot();
        const managerCallbacks = getManagerCallbacks();
        if (transform && managerCallbacks?.onTransformChange) {
          managerCallbacks.onTransformChange(transform);
        } else if (transform) {
          getCollaborationClient()?.sendEntityTransform?.({ entityKind: 'screen', entityId: getScreenId(), transform });
        }
      };
      if (forceImmediate === true) {
        clearTimeout(refs.sharedTransformTimer);
        send();
      } else if (!refs.sharedTransformTimer) {
        refs.sharedTransformTimer = setTimeout(send, 60);
      }
      return true;
    }

    function applySharedScreenState(snapshot, meta) {
      if (!snapshot || typeof snapshot !== 'object') {
        return false;
      }

      state.suppressSharedPublish = true;
      // This page moved the screen, and its connection fell: the room let the screen go, and this is another id (#1378).
      const followsAgain = snapshot.follow === false && state.follow && !!state.followTransform
        && !!getOwnPeerId() && state.followPeerId !== getOwnPeerId();
      try {
        if (typeof snapshot.displayName === 'string' && snapshot.displayName.trim().length > 0) {
          state.displayName = snapshot.displayName.trim();
        }
        if (typeof snapshot.lookAtCameraEnabled === 'boolean') {
          state.lookAtCameraEnabled = snapshot.lookAtCameraEnabled;
        }
        const presented = snapshot.presentationMode === 'minimized' || snapshot.presentationMode === 'expanded';
        if (presented && (snapshot.presentationChosen || !refs.restingPresentation)) {
          state.presentationChosen = snapshot.presentationChosen === true;
          state.presentationMode = snapshot.presentationMode;
          refs.foldedByStop = refs.foldedByStop && isMinimized();
        }
        if (typeof snapshot.screenWidth === 'number') {
          setScreenWidth(snapshot.screenWidth, { silent: true });
        }
        if (followsAgain) {
          state.followPeerId = getOwnPeerId();
        } else if (typeof snapshot.follow === 'boolean') {
          state.follow = snapshot.follow;
          state.followPeerId = snapshot.follow ? String(snapshot.followPeerId || '') : '';
          // Only the page of the person it follows moves it (#1177).
          if (!state.follow || state.followPeerId !== getOwnPeerId()) {
            state.followTransform = null;
          }
        }
        ensureFaceCameraLoop();
        if (snapshot.transform?.position) {
          refs.root?.setAttribute('position', formatVector(snapshot.transform.position));
        }
        if (snapshot.transform?.rotation) {
          refs.root?.setAttribute('rotation', formatVector(snapshot.transform.rotation));
        }
        if (typeof snapshot.ownerPeerId === 'string' && snapshot.ownerPeerId.trim().length > 0) {
          refs.config.ownerPeerId = snapshot.ownerPeerId.trim();
        }
        state.gestureOwnerPeerId = snapshot.gestureOwnerPeerId || null;
        if (isFixedContent(refs.config)) {
          // Fixed-content screens have no stream: broadcast fields are inert.
          layout();
          refreshUi();
          if (meta?.type === 'entity-lock-denied') {
            updateStatus(refs.config.labels.collaborationLocked);
          }
          return true;
        }
        // The snapshot carries the SENDER's status. Mirror screens adopt it
        // for display, but an active viewer's status describes its own
        // connection — overwriting it faked "live" before any frame arrived.
        if (
          typeof snapshot.broadcastStatus === 'string'
          && state.streamSourceType !== 'local'
          && state.broadcastRole !== 'viewer'
        ) {
          state.broadcastStatus = snapshot.broadcastStatus;
        }
        if (state.streamSourceType !== 'local') {
          state.hasAudio = snapshot.hasAudio === true;
        }
        const sharedBroadcast = normalizeBroadcastState(snapshot.broadcast);
        const previousBroadcasterPeerId = refs.broadcastState?.broadcasterPeerId || '';
        setSharedBroadcastState(sharedBroadcast);
        // A leave is scoped to one broadcast: the opt-out clears when the
        // broadcast ends or the screen changes hands.
        if (
          !sharedBroadcast.active
          || (
            previousBroadcasterPeerId
            && sharedBroadcast.broadcasterPeerId
            && sharedBroadcast.broadcasterPeerId !== previousBroadcasterPeerId
          )
        ) {
          state.viewerOptOut = false;
        }
        if (state.streamSourceType !== 'local') {
          if (sharedBroadcast.active) {
            if (state.viewerOptOut) {
              // The viewer left on purpose: the screen offers Join instead of
              // dragging them back in on every entity refresh.
              setBroadcastState('none', 'idle');
            } else {
              // 'live' is earned by this viewer's first painted frame, never
              // adopted from the sender's snapshot.
              const alreadyLiveViewer = state.broadcastRole === 'viewer' && state.broadcastStatus === 'live';
              setBroadcastState('viewer', alreadyLiveViewer ? 'live' : 'connecting');
            }
          } else if (state.streamSourceType !== 'remote') {
            setBroadcastState('none', 'idle');
          }
        }
        layout();
        refreshUi();
        if (meta?.type === 'entity-lock-denied') {
          updateStatus(refs.config.labels.collaborationLocked);
        }
        if (state.streamSourceType !== 'local') {
          if (sharedBroadcast.active) {
            ensureRemoteBroadcastSubscription(sharedBroadcast);
          } else if (state.streamSourceType === 'remote') {
            detachRemoteBroadcast(refs.config.labels.broadcastStopped, {
              notifyServer: false,
              preserveStatus: false,
            });
          }
        }
        return true;
      } finally {
        state.suppressSharedPublish = false;
        const sharesAgain = state.streamSourceType === 'local' && state.broadcastStatus === 'live' && snapshot.broadcast && !snapshot.broadcast.active;
        if (sharesAgain || followsAgain) {
          // The room counted this page as gone when its connection fell, and it goes on sharing (#1340) or moving the screen.
          publishSharedScreenState();
        }
      }
    }

    function publishInitialSharedState() {
      if (isRemoteScreen()) {
        return false;
      }
      if (refs.initialSharedStatePublished) {
        return true;
      }
      if (refs.initialSharedStateDeferred) {
        return false;
      }
      const published = publishSharedScreenState('entity-added');
      if (published) {
        refs.initialSharedStatePublished = true;
      }
      return published;
    }

    function flushInitialSharedState() {
      refs.initialSharedStateDeferred = false;
      return publishInitialSharedState();
    }

    function handleCollaborationMessage(message) {
      if (!message?.type) {
        return;
      }
      if (message.type === 'entity-lock-denied') {
        state.gestureOwnerPeerId = message.payload?.gestureOwnerPeerId || null;
        if (state.drag) {
          endDrag();
        }
        updateStatus(refs.config.labels.collaborationLocked);
        refreshUi();
        return;
      }
      if (message.payload?.entityKind === 'screen' && message.payload?.entityId === getScreenId()) {
        state.gestureOwnerPeerId = message.payload?.gestureOwnerPeerId || null;
        refreshUi();
      }
    }

    function buildCaptureOptions(intent) {
      const options = {
        video: {
          cursor: 'always',
          frameRate: { ideal: 30, max: 30 },
        },
        audio: true,
        systemAudio: 'include',
        windowAudio: 'system',
        surfaceSwitching: 'include',
        selfBrowserSurface: 'exclude',
      };
      options.monitorTypeSurfaces = intent === 'screen' ? 'include' : 'exclude';
      return options;
    }

    async function requestCapture(intent) {
      if (!win.navigator?.mediaDevices?.getDisplayMedia) {
        throw new Error(refs.config.labels.unavailable);
      }
      return win.navigator.mediaDevices.getDisplayMedia(buildCaptureOptions(intent));
    }
