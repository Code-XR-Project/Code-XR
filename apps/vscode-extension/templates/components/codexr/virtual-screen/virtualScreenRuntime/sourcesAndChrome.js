// == virtualScreenRuntime.js | sourcesAndChrome (assembled per manifest.json; see COMPONENTS.md) ==
    function getDocument() {
      return win.document;
    }

    function getScopedId(baseId) {
      const instanceId = String(refs.config.instanceId || '').trim();
      return instanceId ? `${baseId}-${instanceId}` : baseId;
    }

    function getVideoElementId() {
      const configured = String(refs.config.videoElementId || '').trim();
      return configured || getScopedId('codexrVirtualScreenVideo');
    }

    function getScreenId() {
      const configured = String(refs.config.screenId || refs.config.instanceId || '').trim();
      return configured || 'default';
    }

    function getDisplayName() {
      return String(state.displayName || refs.config.displayName || getScreenId()).trim();
    }

    function getOwnerPeerId() {
      const configured = String(refs.config.ownerPeerId || '').trim();
      if (configured) {
        return configured;
      }
      return getOwnPeerId();
    }

    function getResolvedRoomId() {
      const configured = String(refs.config.roomId || '').trim();
      if (configured) {
        return configured;
      }
      return getCollaborationClient()?.getRoomId?.() || '';
    }

    function isRemoteScreen() {
      return refs.config.collaborationSource === 'remote';
    }

    function getOwnPeerId() {
      return getCollaborationClient()?.getPeerId?.() || '';
    }

    function getCollaborationClient() {
      const collaborationRuntime = global.CodeXRCollaborationRuntime;
      if (!collaborationRuntime || typeof collaborationRuntime.getClient !== 'function') {
        return null;
      }
      const client = collaborationRuntime.getClient(win);
      if (!client || typeof client.connect !== 'function') {
        return null;
      }
      client.connect({
        collaborationEnabled: refs.config.collaborationEnabled !== false,
        presenceEnabled: refs.config.presenceEnabled !== false,
        cursorPresenceEnabled: refs.config.cursorPresenceEnabled === true,
        roomId: refs.config.roomId || '',
        roomSignalingPath: refs.config.roomSignalingPath || '/codexr-room',
        sessionEndpoint: refs.config.sessionEndpoint || '/api/collaboration/session',
        virtualScreenConfig: refs.config,
        sceneSelector: refs.config.sceneSelector || 'a-scene',
      });
      return client;
    }

    function getOrCreateClientId() {
      if (state.clientId) {
        return state.clientId;
      }
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        state.clientId = global.crypto.randomUUID();
      } else {
        state.clientId = `client-${Math.random().toString(36).slice(2, 10)}`;
      }
      return state.clientId;
    }

    function isMinimized() {
      return state.presentationMode === 'minimized';
    }

    function hasDisplayedStream() {
      return state.mode === 'broadcasting' || state.mode === 'viewing';
    }

    function isSecureBroadcastContext() {
      if (win.isSecureContext) {
        return true;
      }
      const hostname = String(win.location?.hostname || '').toLowerCase();
      return hostname === 'localhost'
        || hostname === '127.0.0.1'
        || hostname === '[::1]';
    }

    function canUseBroadcastTransport() {
      return !!(
        refs.config.broadcastEnabled
        && typeof win.WebSocket === 'function'
        && typeof win.RTCPeerConnection === 'function'
        && isSecureBroadcastContext()
      );
    }

    function buildSignalingUrl() {
      const location = win.location;
      if (!location?.host) {
        return null;
      }
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const path = refs.config.signalingPath || DEFAULT_CONFIG.signalingPath;
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      return `${protocol}//${location.host}${normalizedPath}`;
    }

    function getScene() {
      if (refs.scene && refs.scene.isConnected) {
        return refs.scene;
      }
      refs.scene = getDocument()?.querySelector(refs.config.sceneSelector) || null;
      return refs.scene;
    }

    function getFollowAnchor() {
      if (refs.followAnchor && refs.followAnchor.isConnected) {
        return refs.followAnchor;
      }
      refs.followAnchor = getDocument()?.querySelector(refs.config.followAnchorSelector) || getScene();
      return refs.followAnchor;
    }

    function getCameraWorldQuaternion(target) {
      if (!global.THREE) {
        return null;
      }
      const scene = getScene();
      if (scene?.camera?.getWorldQuaternion) {
        const quaternion = target || new global.THREE.Quaternion();
        scene.camera.getWorldQuaternion(quaternion);
        return quaternion;
      }
      const cameraEntity = getDocument()?.querySelector('a-camera, [camera]');
      return getWorldQuaternion(cameraEntity, target) || getWorldQuaternion(getFollowAnchor(), target);
    }

    function ensureVideoSource() {
      if (refs.videoSource && refs.videoSource.isConnected) {
        return refs.videoSource;
      }
      const document = getDocument();
      if (!document) {
        return null;
      }
      const videoElementId = getVideoElementId();
      let video = document.getElementById(videoElementId);
      if (!video) {
        video = document.createElement('video');
        video.id = videoElementId;
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('playsinline', 'true');
        video.style.display = 'none';
        document.body.appendChild(video);
        // The picture has another size: it keeps its proportions (#1315).
        video.addEventListener?.('resize', layout);
      }
      refs.videoSource = video;
      return video;
    }

    function ensureRemoteAudioSource() {
      if (refs.remoteAudioSource && refs.remoteAudioSource.isConnected) {
        return refs.remoteAudioSource;
      }
      const document = getDocument();
      if (!document) {
        return null;
      }
      const audioElementId = getScopedId('codexrVirtualScreenRemoteAudio');
      let audio = document.getElementById(audioElementId);
      if (!audio) {
        audio = document.createElement('audio');
        audio.id = audioElementId;
        audio.autoplay = true;
        audio.muted = false;
        audio.playsInline = true;
        audio.setAttribute('playsinline', 'true');
        audio.style.display = 'none';
        document.body.appendChild(audio);
        // A phone call may pause it, also when the picture comes directly (#1300).
        ['pause', 'play'].forEach((type) => audio.addEventListener?.(type, followRemoteSound));
      }
      refs.remoteAudioSource = audio;
      return audio;
    }

    function clearRemoteAudioPlayback() {
      state.audioUnlockRequired = false;
      const audio = refs.remoteAudioSource || getDocument()?.getElementById(getScopedId('codexrVirtualScreenRemoteAudio')) || null;
      if (!audio) {
        refreshUi();
        return;
      }
      try {
        audio.pause();
      } catch (_error) {
        // Ignore audio pause issues during cleanup.
      }
      audio.srcObject = null;
      followRemoteSound();
      refreshUi();
    }

    function syncRemoteAudioPlayback(stream) {
      const hasRemoteAudio = state.streamSourceType === 'remote'
        && state.hasAudio
        && typeof stream?.getAudioTracks === 'function'
        && stream.getAudioTracks().length > 0;

      if (!hasRemoteAudio) {
        clearRemoteAudioPlayback();
        return;
      }

      const audio = ensureRemoteAudioSource();
      if (!audio) {
        return;
      }

      audio.muted = state.soundMuted;
      audio.srcObject = stream;
      wakeRemoteSound();
      const playResult = audio.play();
      if (playResult && typeof playResult.then === 'function') {
        playResult.then(followRemoteSound, followRemoteSound);
      } else {
        followRemoteSound();
      }
    }

    // ---- Above the screen: its sound (#1191), and the voice's language and chat (#1196) ----
    // One button mutes what sounds in this screen: what somebody else shares,
    // and on the main one the voice of the AI (codexrVoiceRuntime registers it
    // with setSoundSource). It sends nothing to the room. In a headset the
    // microphone is beside it, for whoever has no button for it in their hand.

    /** What can sound here now, each as whether it is muted. */
    function getSounds() {
      const sounds = [];
      if (state.streamSourceType === 'remote' && state.hasAudio) {
        sounds.push(state.soundMuted);
      }
      if (refs.soundSource?.present()) {
        sounds.push(refs.soundSource.muted());
      }
      return sounds;
    }

    function isSoundMuted() {
      const sounds = getSounds();
      return sounds.length > 0 && sounds.every(Boolean);
    }

    function setSoundMuted(muted) {
      state.soundMuted = !!muted;
      if (refs.remoteAudioSource) {
        refs.remoteAudioSource.muted = state.soundMuted;
      }
      refs.soundSource?.setMuted(state.soundMuted);
      refreshUi();
      return api;
    }

    /** The row above the screen: each button with its text, or '' while it has nothing to do here. */
    function getSoundRow() {
      const source = refs.soundSource;
      const labels = refs.config.labels;
      const sound = source?.missing?.() ? labels.soundMissing : isSoundMuted() ? labels.soundUnmute : labels.soundMute;
      const chat = source?.chat?.() || '';
      const mic = source?.microphone?.() || '';
      return [
        [refs.micButton, mic && (mic === 'open' ? labels.micMute : labels.micUnmute)],
        [refs.soundButton, getSounds().length ? sound : ''],
        [refs.languageButton, source?.language?.() || ''],
        [refs.chatButton, chat && fitNamedLabel('', chat, SOUND_ROW.chat.text, SOUND_ROW.chat.wrap, SOUND_ROW.chat.width - 0.16)],
      ];
    }

    function refreshSoundRow() {
      if (!refs.soundButton) {
        return;
      }
      // From the left edge, over the header: it covers nothing in any state of the screen, folded away too.
      const minimized = isMinimized();
      const height = minimized ? refs.config.minimizedHeight : state.screenWidth / refs.config.aspectRatio;
      let left = -(minimized ? refs.config.minimizedWidth : state.screenWidth) / 2;
      const row = getSoundRow();
      // The other three fill the width of the screen: the microphone, which only a headset shows, goes before them.
      if (row[0][1]) { left -= SOUND_ROW.mic.width + SOUND_ROW.gap; }
      row.forEach(([button, label]) => {
        setInteractive(button, !!label);
        button.__codexrGlyph = label;
        const muted = (button === refs.soundButton && isSoundMuted()) || (button === refs.micButton && label === refs.config.labels.micUnmute);
        setButtonStyle(button, label ? 0.9 : 0.0, muted ? '#DC2626' : '#0F172A', '#F8FAFC');
        if (label) {
          const width = Number(button.getAttribute('width'));
          button.setAttribute('position', `${left + width / 2} ${height / 2 + SOUND_ROW.lift} 0.05`);
          left += width + SOUND_ROW.gap;
        }
      });
    }

    function pressSoundButton() {
      if (refs.soundSource?.missing?.()) {
        refs.soundSource.offer();
        return;
      }
      setSoundMuted(!isSoundMuted());
    }

    function setSoundSource(source) {
      refs.soundSource = source || null;
      refreshUi();
      return api;
    }

    function createEntity(tagName, attributes) {
      const entity = getDocument().createElement(tagName);
      Object.entries(attributes || {}).forEach(([key, value]) => entity.setAttribute(key, value));
      return entity;
    }

    function setEntityVisible(entity, visible) {
      entity?.setAttribute('visible', visible ? 'true' : 'false');
    }

    // A-Frame's raycaster intersects entities regardless of `visible`, so a
    // hidden-but-classed element still steals clicks from the scene behind it.
    // Interactive chrome must therefore keep the invariant
    // raycastable ⇔ visible: hide = also drop the raycast class.
    function setInteractive(entity, on) {
      if (!entity) {
        return;
      }
      setEntityVisible(entity, on);
      if (entity.classList?.contains(RAYCAST_CLASS) === !!on) {
        return;
      }
      entity.classList?.toggle(RAYCAST_CLASS, !!on);
      scheduleRaycasterRefresh();
    }

    // A-Frame does not watch class mutations: every raycaster in the scene must
    // be told to rebuild its objects whitelist. Coalesced to one refresh/frame.
    function scheduleRaycasterRefresh() {
      if (refs.raycasterRefreshScheduled) {
        return;
      }
      refs.raycasterRefreshScheduled = true;
      const flush = function () {
        refs.raycasterRefreshScheduled = false;
        getDocument()?.querySelectorAll('[raycaster]').forEach((el) => {
          el.components?.raycaster?.refreshObjects?.();
        });
      };
      // A scene frame, which also comes inside a headset (window frames stop
      // during an immersive session). Defined in followAndTransform.js.
      scheduleAnimationFrame(flush);
    }

    function setMaterial(entity, material) {
      if (entity) {
        entity.setAttribute('material', material);
      }
    }

    /**
     * Text that can carry a participant's name (the join label, the
     * "is sharing" overlay): characters the scene font lacks are folded or
     * shown as "?" instead of vanishing (#828).
     */
    function toSceneText(value) {
      const textFont = global.CodeXRTextFont;
      return typeof textFont?.displayText === 'function' ? textFont.displayText(value) : value;
    }

    function setText(entity, label, color, width, wrapCount) {
      if (!entity) {
        return;
      }
      const target = entity.__codexrTextEntity || entity;
      const value = toSceneText(label);
      if (target.tagName?.toLowerCase?.() === 'a-text') {
        target.setAttribute('value', value);
        target.setAttribute('color', color);
        target.setAttribute('align', 'center');
        target.setAttribute('width', String(width));
        target.setAttribute('wrap-count', String(wrapCount));
        return;
      }
      target.setAttribute('text', `value: ${value}; color: ${color}; align: center; width: ${width}; wrapCount: ${wrapCount};`);
    }

    /**
     * `prefix` + `name`, the name cut with an ellipsis until the label fits
     * `maxWidth` metres on one line in the scene font (#828). Without the
     * font's metrics the name is capped at a length that fits typical text.
     */
    function fitNamedLabel(prefix, name, textWidth, wrapCount, maxWidth) {
      const textFont = global.CodeXRTextFont;
      const characters = Array.from(String(name));
      if (typeof textFont?.layoutWidth !== 'function') {
        return characters.length > 24 ? `${prefix}${characters.slice(0, 23).join('').trimEnd()}…` : `${prefix}${name}`;
      }
      const measure = (value) => textFont.layoutWidth(textFont.displayText(value), textWidth, wrapCount);
      let label = `${prefix}${name}`;
      for (let keep = characters.length - 1; keep >= 0 && measure(label) > maxWidth; keep -= 1) {
        label = `${prefix}${characters.slice(0, keep).join('').trimEnd()}…`;
      }
      return label;
    }

    /** Someone else's broadcast is live on this screen (never my own). */
    function isForeignBroadcastActive() {
      return refs.broadcastState?.active === true && state.streamSourceType !== 'local';
    }

    function getBroadcasterDisplayName() {
      const peerId = refs.broadcastState?.broadcasterPeerId || '';
      const participant = peerId ? getCollaborationClient()?.getParticipant?.(peerId) : null;
      const name = String(participant?.displayName || '').trim();
      return name || refs.config.labels.someone;
    }

    /**
     * Transient "who is sharing here" box: clicking shared content shows this
     * and nothing else — leaving, stopping or sharing all have their own
     * explicit buttons, so a stray click can never cost anyone their stream.
     */
    function showSharingInfoOverlay() {
      if (!isForeignBroadcastActive() && state.streamSourceType !== 'remote') {
        return;
      }
      state.infoOverlayVisible = true;
      refreshUi();
      if (refs.infoOverlayTimer) {
        win.clearTimeout(refs.infoOverlayTimer);
      }
      refs.infoOverlayTimer = win.setTimeout(function () {
        refs.infoOverlayTimer = null;
        state.infoOverlayVisible = false;
        refreshUi();
      }, 2500);
    }

    function createButton(id, glyph, width, height, textWidth, wrapCount) {
      const button = createEntity('a-plane', {
        id: getScopedId(id),
        class: `${RAYCAST_CLASS} codexr-screen-button`,
        width: String(width),
        height: String(height),
        color: '#0F172A',
        material: 'color: #0F172A; opacity: 0.18; transparent: true; shader: flat;',
      });
      const label = createEntity('a-text', {
        value: glyph,
        color: '#F8FAFC',
        align: 'center',
        width: String(textWidth),
        'wrap-count': String(wrapCount),
        position: '0 0 0.02',
      });
      button.appendChild(label);
      button.__codexrGlyph = glyph;
      button.__codexrTextWidth = textWidth;
      button.__codexrWrapCount = wrapCount;
      button.__codexrTextEntity = label;
      setText(button, glyph, '#F8FAFC', textWidth, wrapCount);
      return button;
    }

    function createHandle(id, width, height) {
      return createEntity('a-plane', {
        id: getScopedId(id),
        class: `${RAYCAST_CLASS} codexr-screen-handle`,
        width: String(width),
        height: String(height),
        color: '#FFFFFF',
        material: 'color: #FFFFFF; opacity: 0.0; transparent: true; shader: flat;',
      });
    }

    function setButtonStyle(entity, opacity, fillColor, textColor) {
      if (!entity) {
        return;
      }
      entity.setAttribute('color', fillColor);
      setMaterial(entity, `color: ${fillColor}; opacity: ${opacity}; transparent: true; shader: flat;`);
      setText(entity, entity.__codexrGlyph || '', textColor, entity.__codexrTextWidth || 1, entity.__codexrWrapCount || 4);
    }

    function getControlLegend() {
      const lookAtLabel = `${CHROME_GLYPHS.lookAt} ${state.lookAtCameraEnabled ? 'Purple look-at' : 'Pink look-at off'}`;
      const followLabel = `${CHROME_GLYPHS.follow} ${state.follow ? 'Orange follow active' : 'Blue follow'}`;
      const stopLabel = `${CHROME_GLYPHS.stop} Red stop`;
      if (isMinimized()) {
        return `${lookAtLabel}\n${followLabel}\n${CHROME_GLYPHS.restore} Green expand\n${stopLabel}\nMove: sides drag\nDepth: wheel/thumbstick while dragging`;
      }
      return `${lookAtLabel}\n${followLabel}\n${CHROME_GLYPHS.minimize} Yellow minimize\n${stopLabel}\nMove: sides drag\nResize: corners\nDepth: wheel/thumbstick while dragging`;
    }

    function getLegendLayoutMetrics(width, minimized) {
      const legendTextValue = getControlLegend();
      const legendLines = legendTextValue.split('\n');
      const maxLegendLineLength = legendLines.reduce((maxLength, line) => Math.max(maxLength, line.length), 0);
      const horizontalPadding = minimized ? 0.34 : 0.40;
      const verticalPadding = minimized ? 0.24 : 0.30;
      const lineHeight = minimized ? 0.22 : 0.25;
      const estimatedTextWidth = maxLegendLineLength * (minimized ? 0.075 : 0.080);
      const legendWidth = clamp(
        Math.max(width * 0.72, estimatedTextWidth + (horizontalPadding * 2)),
        minimized ? 3.0 : 3.4,
        minimized ? 5.8 : 7.2,
      );
      const legendHeight = clamp(
        (legendLines.length * lineHeight) + (verticalPadding * 2),
        minimized ? 1.55 : 2.10,
        minimized ? 2.65 : 3.35,
      );
      const textWidth = Math.max(2.4, legendWidth - (horizontalPadding * 2));
      const wrapCount = Math.max(maxLegendLineLength + 4, minimized ? 26 : 30);
      return {
        legendWidth,
        legendHeight,
        textWidth,
        wrapCount,
        horizontalPadding,
        verticalPadding,
      };
    }

    function setHandleStyle(entity, visible) {
      if (!entity) {
        return;
      }
      setMaterial(entity, `color: #FFFFFF; opacity: ${visible ? 0.34 : 0.0}; transparent: true; shader: flat;`);
    }
