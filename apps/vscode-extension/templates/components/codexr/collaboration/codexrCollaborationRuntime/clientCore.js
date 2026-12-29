// == codexrCollaborationRuntime.js | clientCore (assembled per manifest.json; see COMPONENTS.md) ==
  function createClient(win) {
    const shared = {
      config: mergeConfig(readConfigFromJsonScript(win) || win.__CODEXR_COLLABORATION_CONFIG__, {
        virtualScreenConfig: win.__CODEXR_VIRTUAL_SCREEN_CONFIG__ || null,
      }),
      socket: null,
      reconnectTimer: null,
      sessionInfo: null,
      sessionInfoPromise: null,
      peerId: '',
      roomId: '',
      joinedRoom: false,
      snapshotReady: false,
      revision: 0,
      connectionStatus: 'disconnected',
      error: null,
      kicked: false,
      sessionEnded: false,
      profile: { ...DEFAULT_PROFILE },
      participants: new Map(),
      remotePresence: new Map(),
      presenterPeerId: null,
      roomEntities: new Map(),
      // The room revision each entity was last heard at.
      entityRevisions: new Map(),
      pendingEntities: new Map(),
      entityRuntimes: new Map(),
      messageListeners: new Map(),
      binaryListener: null,
      manager: null,
      destroyed: false,
      presenceLoopActive: false,
      lastPresenceSentAt: 0,
      lastPresenceSignature: '',
      cursorTrackingAttached: false,
      localCursorState: null,
      remoteAvatars: new Map(),
      remoteCursors: new Map(),
      remoteRays: new Map(),
      presenceRoot: null,
      cursorOverlayRoot: null,
      localView: false,
      stoodAside: false,
      // #1557: where the scene opens, the place beside it this page took, and until when it still gives way.
      arrivalX: 0,
      placedX: 0,
      placeUntil: 0,
      selfViewBaselinePending: true,
      selfViewSignature: '',
      pendingSelfView: null,
      lastSelfViewSentAt: 0,
    };

    function getDocument() {
      return win.document;
    }

    function getScene() {
      return getDocument()?.querySelector(shared.config.sceneSelector || 'a-scene') || null;
    }

    function getEntityKey(entityKind, entityId) {
      return `${String(entityKind || '').trim()}:${String(entityId || '').trim()}`;
    }

    function getPublicState() {
      const localParticipant = shared.participants.get(shared.peerId) || null;
      return {
        connectionStatus: shared.connectionStatus,
        error: shared.error,
        peerId: shared.peerId,
        roomId: shared.roomId,
        localParticipant: localParticipant ? { ...localParticipant } : null,
        participants: Array.from(shared.participants.values()).map(function (participant) {
          return { ...participant };
        }),
        presenterPeerId: shared.presenterPeerId,
        profile: { ...shared.profile },
        kicked: shared.kicked,
        sessionEnded: shared.sessionEnded,
      };
    }

    function emitStateChanged() {
      getDocument()?.dispatchEvent(new win.CustomEvent(STATE_CHANGED_EVENT, {
        detail: getPublicState(),
      }));
    }

    function setConnectionStatus(status) {
      shared.connectionStatus = status;
      emitStateChanged();
    }

    function setError(error) {
      shared.error = error || null;
      if (error) {
        // Server-reported failures must be visible: silently stored errors
        // made broken feature requests look like the server never answered.
        win.console?.warn?.('[CodeXR][Collaboration] Server error:', error.code || '', error.message || error);
        if (isNoticeError(error.code)) {
          showNotice(error.message);
        }
      }
      emitStateChanged();
    }

    function getSocketUrl(pathname) {
      const location = win.location;
      if (!location?.host) {
        return null;
      }
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const normalizedPath = pathname?.startsWith('/') ? pathname : `/${pathname || 'codexr-room'}`;
      return `${protocol}//${location.host}${normalizedPath}`;
    }

    // A self-contained export (README-EXPORT.md next to the scene) has no
    // CodeXR server: the manifest written at export time stands in for the
    // collaboration session, delivering the capabilities and the same entity
    // snapshots the room would have sent. Only probed after the session
    // endpoint fails, so a live session never pays for it.
    async function resolveOfflineExportInfo(fallback) {
      try {
        const response = await win.fetch('./codexr-export-manifest.json', { cache: 'no-store' });
        if (!response.ok) {
          return null;
        }
        const manifest = await response.json();
        if (!manifest || manifest.kind !== 'codexr-export') {
          return null;
        }
        shared.offlineExport = manifest;
        win.console?.info?.('[CodeXR][Collaboration] Offline export detected: replaying the exported analysis data.');
        applyOfflineExportEntities(manifest);
        return {
          ...fallback,
          offlineExport: true,
          capabilities: manifest.capabilities || {},
        };
      } catch (_error) {
        return null;
      }
    }

    function applyOfflineExportEntities(manifest) {
      const entities = Array.isArray(manifest.entities) ? manifest.entities : [];
      shared.snapshotReady = true;
      entities.forEach(function (entity) {
        if (!entity?.entityKind || !entity?.entityId) {
          return;
        }
        // Git-mode snapshots ship as a resultUrl so the manifest stays small:
        // fetch the exported result, then inject through the same path a live
        // room snapshot uses (pendingEntities covers late registrants).
        if (entity.resultUrl && !entity.result) {
          void win.fetch(String(entity.resultUrl), { cache: 'no-store' })
            .then(function (response) { return response.ok ? response.json() : null; })
            .then(function (result) {
              if (result) {
                applyEntityStateToRuntime({ ...entity, result }, { source: 'offline-export' });
              }
            })
            .catch(function () {});
          return;
        }
        applyEntityStateToRuntime(entity, { source: 'offline-export' });
      });
    }

    async function resolveSessionInfo() {
      if (shared.sessionInfo) {
        return shared.sessionInfo;
      }
      if (shared.sessionInfoPromise) {
        return shared.sessionInfoPromise;
      }

      const fallback = {
        roomId: String(shared.config.roomId || '').trim() || 'codexr-session:local',
        roomSocketPath: shared.config.roomSignalingPath || '/codexr-room',
        broadcastSocketPath: shared.config.broadcastSocketPath || '/codexr-broadcast',
      };
      if (!shared.config.collaborationEnabled || typeof win.fetch !== 'function') {
        shared.sessionInfo = fallback;
        return fallback;
      }

      if (shared.config.offlineExport === true) {
        shared.sessionInfoPromise = resolveOfflineExportInfo(fallback)
          .then(function (offlineInfo) {
            shared.sessionInfo = offlineInfo || fallback;
            return shared.sessionInfo;
          })
          .finally(function () {
            shared.sessionInfoPromise = null;
          });
        return shared.sessionInfoPromise;
      }

      shared.sessionInfoPromise = win.fetch(shared.config.sessionEndpoint || '/api/collaboration/session', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      }).then(async function (response) {
        if (!response.ok) {
          throw new Error(`Collaboration session request failed with ${response.status}`);
        }
        shared.sessionInfo = { ...fallback, ...(await response.json()) };
        applyExtensionConfiguration(shared.sessionInfo);
        return shared.sessionInfo;
      }).catch(async function () {
        shared.sessionInfo = (await resolveOfflineExportInfo(fallback)) || fallback;
        return shared.sessionInfo;
      }).finally(function () {
        shared.sessionInfoPromise = null;
      });
      return shared.sessionInfoPromise;
    }

    function send(message) {
      if (!shared.socket || shared.socket.readyState !== win.WebSocket.OPEN) {
        return false;
      }
      shared.socket.send(JSON.stringify(message));
      return true;
    }

    function applyExtensionConfiguration(configuration) {
      const profile = configuration?.profile || configuration?.collaborationProfile;
      if (profile && typeof profile === 'object') {
        const customName = sanitizeDisplayName(profile.customName);
        shared.profile = {
          identityMode: profile.identityMode === 'custom' && customName ? 'custom' : 'anonymous',
          customName,
          avatarId: /^(avatar-[1-6]|auto)$/.test(profile.avatarId) ? profile.avatarId : DEFAULT_PROFILE.avatarId,
        };
      }
      global.CodeXRAvatarRuntime?.configureAsset?.({
        available: configuration?.avatarModelAvailable === true,
        modelUrl: '/api/collaboration/avatar-model',
      });
    }

    /**
     * A random token this tab keeps for its whole life (sessionStorage
     * survives reloads of the same tab, not other tabs). Sent with every
     * room-join so that coming back after a dropped connection restores the
     * same name, colour and host role instead of a new person (COLLAB-ROOM-2).
     *
     * "Duplicate tab" copies sessionStorage, and two live tabs sharing a token
     * would push each other out of the room. The claim flag tells them apart:
     * a page sets it while open and clears it on pagehide, so a reload finds
     * it cleared and keeps the token, and a duplicate finds it set and draws
     * a new one.
     */
    const RESUME_TOKEN_KEY = 'codexr:collab-resume-token';
    const RESUME_CLAIM_KEY = 'codexr:collab-resume-claimed';

    function readSessionItem(key) {
      try {
        return String(win.sessionStorage?.getItem(key) || '');
      } catch (_error) {
        return '';
      }
    }

    function writeSessionItem(key, value) {
      try {
        if (value === null) {
          win.sessionStorage?.removeItem(key);
        } else {
          win.sessionStorage?.setItem(key, value);
        }
      } catch (_error) {
        // Private mode or storage blocked: the token lives as long as this page.
      }
    }

    function createResumeToken() {
      const bytes = new Uint8Array(18);
      if (win.crypto?.getRandomValues) {
        win.crypto.getRandomValues(bytes);
      } else {
        for (let index = 0; index < bytes.length; index += 1) {
          bytes[index] = Math.floor(Math.random() * 256);
        }
      }
      return Array.from(bytes, function (value) {
        return value.toString(16).padStart(2, '0');
      }).join('');
    }

    function getResumeToken() {
      if (shared.resumeToken) {
        return shared.resumeToken;
      }
      let token = readSessionItem(RESUME_TOKEN_KEY);
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(token) || readSessionItem(RESUME_CLAIM_KEY) === '1') {
        token = createResumeToken();
        writeSessionItem(RESUME_TOKEN_KEY, token);
      }
      writeSessionItem(RESUME_CLAIM_KEY, '1');
      win.addEventListener?.('pagehide', function () {
        writeSessionItem(RESUME_CLAIM_KEY, null);
      });
      win.addEventListener?.('pageshow', function () {
        writeSessionItem(RESUME_CLAIM_KEY, '1');
      });
      shared.resumeToken = token;
      return token;
    }

    // After this many failed reconnects in a row the room is probably gone
    // for good (the tunnel restarted under a new address, the host stopped
    // the server): say so instead of retrying in silence (COLLAB-ROOM-10).
    const RECONNECT_GIVE_UP_HINT_AFTER = 6;

    function scheduleReconnect() {
      if (
        shared.destroyed
        || shared.kicked
        || shared.sessionEnded
        || shared.reconnectTimer
        || !shared.config.collaborationEnabled
        || shared.offlineExport
      ) {
        return;
      }
      // Exponential back-off with jitter (0.9 s doubling up to 15 s): a server
      // that is down is no longer hammered every 900 ms, with a console
      // warning each time, for the rest of the session (LIFECYCLE-11).
      const baseDelay = shared.config.reconnectDelayMs || DEFAULT_CONFIG.reconnectDelayMs;
      const attempt = shared.reconnectAttempts || 0;
      shared.reconnectAttempts = attempt + 1;
      if (shared.reconnectAttempts === RECONNECT_GIVE_UP_HINT_AFTER) {
        setError({
          code: 'session-unreachable',
          message: 'Still trying to reach the session. If the host restarted sharing, ask them for the new link.',
        });
      }
      const delay = Math.min(RECONNECT_MAX_DELAY_MS, baseDelay * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * Math.min(500, delay / 4));
      shared.reconnectTimer = win.setTimeout(function () {
        shared.reconnectTimer = null;
        void ensureSocket();
      }, delay + jitter);
    }

    /**
     * Opening the room socket awaits the session info first. Every runtime
     * calls this during start-up, and each one used to pass the "no socket
     * yet" check before any socket existed: a page opened ~15 room sockets,
     * kept them all and joined the room 15 times over the last one
     * (COLLAB-ROOM-12). Concurrent callers now share one attempt.
     */
    function ensureSocket() {
      if (!shared.socketAttempt) {
        shared.socketAttempt = openSocket().finally(function () {
          shared.socketAttempt = null;
        });
      }
      return shared.socketAttempt;
    }

    // Two heartbeats of the server and a margin (webSocketEndpoint.ts).
    const ROOM_SILENCE_MS = 60_000;

    /**
     * What to do with one connection. Without the watchdog a page went on
     * "connected" to a computer that slept or a Wi-Fi out of reach (#1375); a
     * dead connection may take minutes to say that it closed, so it is not waited for.
     */
    function followSocket(socket) {
      let over = false;
      let watchdog = null;
      function closed(code) {
        win.clearTimeout(watchdog);
        if (over) {
          return;
        }
        over = true;
        win.console?.warn?.('[Code-XR Fix][Collab] socket closed (code', code, ')');
        // #1164: counted for the voice, which says when its answer was lost to a dropped connection.
        shared.closes = (shared.closes || 0) + 1;
        shared.lastCloseCode = typeof code === 'number' ? code : null;
        shared.joinedRoom = false;
        if (shared.socket === socket) {
          shared.socket = null;
        }
        setConnectionStatus(shared.kicked ? 'removed' : shared.sessionEnded ? 'ended' : 'disconnected');
        scheduleReconnect();
      }
      return {
        closed: closed,
        isOver: function () { return over; },
        heard: function () {
          win.clearTimeout(watchdog);
          watchdog = win.setTimeout(function () {
            socket.close();
            closed();
          }, ROOM_SILENCE_MS);
        },
      };
    }

    async function openSocket() {
      if (
        shared.destroyed
        || shared.kicked
        || shared.sessionEnded
        || !shared.config.collaborationEnabled
        || shared.config.offlineExport === true
        || typeof win.WebSocket !== 'function'
      ) {
        return;
      }
      if (shared.socket && [win.WebSocket.OPEN, win.WebSocket.CONNECTING].includes(shared.socket.readyState)) {
        return;
      }

      const sessionInfo = await resolveSessionInfo();
      // Resolving may have discovered an offline export: there is no room to
      // join, and retrying would only churn the console.
      if (shared.offlineExport) {
        return;
      }
      shared.roomId = String(sessionInfo.roomId || '').trim() || shared.roomId || 'codexr-session:local';
      const url = getSocketUrl(sessionInfo.roomSocketPath || shared.config.roomSignalingPath);
      if (!url) {
        return;
      }

      setConnectionStatus('connecting');
      win.console?.log?.('[Code-XR Fix][Collab] connecting to', url);
      const socket = new win.WebSocket(url);
      shared.socket = socket;
      socket.binaryType = 'arraybuffer';
      const connection = followSocket(socket);
      socket.onopen = function () {
        connection.heard();
        shared.reconnectAttempts = 0;
        shared.joinedRoom = false;
        shared.snapshotReady = false;
        setError(null);
        send({
          type: 'room-join',
          roomId: shared.roomId,
          payload: { resumeToken: getResumeToken() },
        });
      };
      socket.onmessage = function (event) {
        if (connection.isOver()) {
          return;
        }
        connection.heard();
        // #367: the only binary messages are somebody's voice.
        if (typeof event.data !== 'string') {
          shared.binaryListener?.(event.data);
          return;
        }
        let message;
        try {
          message = JSON.parse(event.data);
        } catch (_error) {
          // Ignore malformed collaboration payloads.
          return;
        }
        // Parsing and dispatch are separate: an exception thrown by a runtime
        // while it applies a message used to be swallowed here as if the
        // payload were malformed, with nothing in the console (LIFECYCLE-9).
        try {
          handleServerMessage(message);
        } catch (error) {
          win.console?.error?.('[CodeXR][Collab] Handling a "' + (message?.type || 'unknown') + '" message failed:', error);
        }
      };
      socket.onclose = function (event) {
        connection.closed(event?.code);
      };
      socket.onerror = function () {
        if (connection.isOver()) {
          return;
        }
        if (shared.socket === socket) {
          shared.socket = null;
        }
        setError({ code: 'connection-error', message: 'Could not connect to the collaboration room.' });
      };
    }
