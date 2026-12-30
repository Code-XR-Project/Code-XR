// == codexrCollaborationRuntime.js | publicApi (assembled per manifest.json; see COMPONENTS.md) ==
    function connect(userConfig) {
      shared.config = mergeConfig(shared.config, userConfig || {});
      if (!shared.config.enabled || !shared.config.collaborationEnabled) {
        return client;
      }
      if (getDocument()) {
        ensureCursorTracking();
        ensurePresenceLoop();
        shareChartPins();
      }
      void ensureSocket();
      return client;
    }

    function registerEntityRuntime(runtime) {
      if (!runtime?.entityKind || !runtime?.entityId) {
        return null;
      }
      const key = getEntityKey(runtime.entityKind, runtime.entityId);
      shared.entityRuntimes.set(key, runtime);
      if (shared.pendingEntities.has(key)) {
        const state = shared.pendingEntities.get(key);
        shared.pendingEntities.delete(key);
        runtime.applySharedState?.(state, { source: 'pending-snapshot' });
      } else if (shared.snapshotReady && shared.roomEntities.has(key)) {
        runtime.applySharedState?.(shared.roomEntities.get(key), { source: 'room-entity' });
      } else if (shared.snapshotReady) {
        runtime.publishInitialSharedState?.();
      }
      return runtime;
    }

    /** `seenRevision` tells the server what this page knew: it answers when somebody changed it meanwhile. */
    function sendAboutEntity(type, entityKind, entityId, change) {
      return send({
        type,
        roomId: shared.roomId,
        entityKind,
        entityId,
        seenRevision: shared.entityRevisions.get(getEntityKey(entityKind, entityId)),
        payload: { ...change, entityKind, entityId },
      });
    }

    function sendEntityState(entityState, eventType) {
      if (!entityState?.entityKind || !entityState?.entityId) {
        return false;
      }
      const key = getEntityKey(entityState.entityKind, entityState.entityId);
      const known = shared.roomEntities.get(key);
      // Only what changed: two people who change two things of one object at
      // the same moment keep both. Where it stands has its own message.
      const change = {};
      Object.keys(entityState).forEach(function (field) {
        if (field === 'transform' && known?.transform) {
          return;
        }
        if (!known || JSON.stringify(known[field]) !== JSON.stringify(entityState[field])) {
          change[field] = entityState[field];
        }
      });
      if (!Object.keys(change).length) {
        return true;
      }
      const sent = sendAboutEntity(eventType || 'entity-updated', entityState.entityKind, entityState.entityId, change);
      if (sent) {
        shared.roomEntities.set(key, { ...known, ...entityState });
      }
      return sent;
    }

    // Over a second of voice waiting to leave.
    const MAX_VOICE_WAITING_BYTES = 16 * 1024;

    const client = {
      connect,
      getState: getPublicState,
      getParticipants() {
        return getPublicState().participants;
      },
      getParticipant(peerId) {
        const participant = shared.participants.get(peerId);
        return participant ? { ...participant } : null;
      },
      transferHost(peerId) {
        return send({ type: 'host-transfer', roomId: shared.roomId, payload: { peerId } });
      },
      kickParticipant(peerId) {
        return send({ type: 'participant-kick', roomId: shared.roomId, payload: { peerId } });
      },
      /** #1563: the avatar of this person waves, for everybody else, and the AI on the screen waves back. */
      wave() {
        return send({ type: 'avatar-wave', roomId: shared.roomId });
      },
      startPresentation() {
        return send({ type: 'presenter-started', roomId: shared.roomId });
      },
      stopPresentation(peerId) {
        return send({
          type: 'presenter-stopped',
          roomId: shared.roomId,
          payload: peerId ? { peerId } : {},
        });
      },
      registerEntityRuntime,
      unregisterEntityRuntime(entityKind, entityId) {
        shared.entityRuntimes.delete(getEntityKey(entityKind, entityId));
      },
      registerManager(manager) {
        shared.manager = manager || null;
        if (shared.snapshotReady) {
          manager?.applyCollaborationSnapshot?.(Array.from(shared.roomEntities.values()));
        }
      },
      unregisterManager(manager) {
        if (shared.manager === manager) {
          shared.manager = null;
        }
      },
      sendEntityState,
      // #1177: what one person does on the table, seen by everyone (sharedInteractions.js).
      createSharedInteraction,
      createSharedPlayback,
      tableEpoch,
      /** #1164: { open, closes, lastCloseCode }: whether the room socket is up and how often it dropped. */
      connection() {
        return {
          open: !!shared.socket && shared.socket.readyState === 1,
          closes: shared.closes || 0,
          lastCloseCode: shared.lastCloseCode ?? null,
        };
      },
      sendMessage(type, payload) {
        if (!type) {
          return false;
        }
        return send({
          type: String(type),
          roomId: shared.roomId,
          payload: payload || {},
        });
      },
      /** #367: a frame of this person's voice; false when it is not sent (no room, or a connection so slow that it would arrive late). */
      sendBinary(bytes) {
        const socket = shared.socket;
        if (!shared.joinedRoom || socket?.readyState !== win.WebSocket.OPEN || socket.bufferedAmount > MAX_VOICE_WAITING_BYTES) {
          return false;
        }
        socket.send(bytes);
        return true;
      },
      /** The voices of the others, as they arrive (voice/roomVoice.js, the only listener). */
      onBinary(listener) {
        shared.binaryListener = listener;
      },
      onMessage(type, listener) {
        const messageType = String(type || '');
        if (!messageType || typeof listener !== 'function') {
          return function () {};
        }
        if (!shared.messageListeners.has(messageType)) {
          shared.messageListeners.set(messageType, new Set());
        }
        shared.messageListeners.get(messageType).add(listener);
        return function () {
          const listeners = shared.messageListeners.get(messageType);
          listeners?.delete(listener);
          if (listeners && listeners.size === 0) {
            shared.messageListeners.delete(messageType);
          }
        };
      },
      /** The server said no to one of these messages: the panel must not go on waiting for it. */
      onRefused(types, listener) {
        return client.onMessage('error', function (message) {
          if (types.includes(message?.payload?.messageType)) {
            listener(message.payload.message);
          }
        });
      },
      sendEntityTransform(payload) {
        return !!payload?.entityKind && !!payload?.entityId
          && sendAboutEntity('entity-transform', payload.entityKind, payload.entityId, { transform: cloneTransform(payload.transform) });
      },
      lockEntity(entityKind, entityId) {
        return sendAboutEntity('entity-lock', entityKind, entityId);
      },
      unlockEntity(entityKind, entityId) {
        return sendAboutEntity('entity-unlock', entityKind, entityId);
      },
      removeEntity(entityKind, entityId) {
        return sendAboutEntity('entity-removed', entityKind, entityId);
      },
      getPeerId() {
        return shared.peerId || '';
      },
      getRoomId() {
        return shared.roomId || '';
      },
      getSessionInfo() {
        return shared.sessionInfo;
      },
      getSessionInfoAsync() {
        return resolveSessionInfo();
      },
      isOfflineExport() {
        return Boolean(shared.offlineExport);
      },
      getOfflineExportManifest() {
        return shared.offlineExport || null;
      },
      getConfig() {
        return shared.config;
      },
      sendPresenceUpdate(force) {
        sendPresenceUpdate(force === true);
      },
      destroy() {
        shared.destroyed = true;
        shared.socket?.close();
        clearRemotePresence();
        shared.messageListeners.clear();
      },
    };

    return client;
  }

  function getClient(win) {
    if (!win.__CODEXR_COLLABORATION_CLIENT__) {
      win.__CODEXR_COLLABORATION_CLIENT__ = createClient(win);
    }
    return win.__CODEXR_COLLABORATION_CLIENT__;
  }

  return {
    DEFAULT_CONFIG,
    DEFAULT_PROFILE,
    STATE_CHANGED_EVENT,
    mergeConfig,
    sanitizeDisplayName,
    createClient,
    getClient: function (win) {
      return getClient(win || global);
    },
    autoInit: function () {
      const client = getClient(global);
      client.connect(readConfigFromJsonScript(global) || global.__CODEXR_COLLABORATION_CONFIG__ || {});
      return client;
    },
  };
});
