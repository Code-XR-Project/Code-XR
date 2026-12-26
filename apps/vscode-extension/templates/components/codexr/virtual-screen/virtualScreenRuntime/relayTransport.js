// == virtualScreenRuntime.js | relayTransport (assembled per manifest.json; see COMPONENTS.md) ==
    // Media path for viewers that peer-to-peer cannot reach. Across networks
    // the two browsers sit behind different NATs and, with no TURN server,
    // ICE never connects — so the encoded frames travel over the broadcast
    // WebSocket, which every guest can already reach through the tunnel.
    //
    // Wire format (mirrored by screenBroadcastSignalingServer.ts):
    //   byte 0-1  magic 'CX'   byte 2  version
    //   byte 3    (temporalLayer << 4) | kind
    //   byte 4-11 timestamp (microseconds, big-endian)  then payload
    // The layer rides in the spare nibble so the server can thin the stream
    // per viewer without the frame growing or being decoded.
    const RELAY_HEADER_BYTES = 12;
    const RELAY_MAGIC_0 = 0x43;
    const RELAY_MAGIC_1 = 0x58;
    const RELAY_VERSION = 2;
    const RELAY_KIND_MASK = 0x0f;
    const RELAY_LAYER_SHIFT = 4;
    const RELAY_KIND = {
      videoKey: 1,
      videoDelta: 2,
      audio: 3,
      videoImage: 4,
      audioConfig: 5,
    };
    const RELAY_AUDIO_BITRATE = 64000;
    /** How far ahead of real time relayed audio may be scheduled (seconds). */
    const RELAY_AUDIO_MAX_AHEAD_S = 0.3;
    const RELAY_KEYFRAME_INTERVAL_MS = 2000;
    // Without a new picture for this long, what is shared is not moving.
    const RELAY_STILL_MS = 1000;
    const RELAY_LAST_PICTURE_MS = 200;
    /** One whole picture on its way is not a slow connection; pictures sent one by one weigh more. */
    const RELAY_MIN_BACKLOG_BYTES = 64 * 1024;
    const RELAY_MIN_IMAGE_BACKLOG_BYTES = 256 * 1024;
    const RELAY_IMAGE_FPS = 8;
    const RELAY_IMAGE_QUALITY = 0.6;
    /**
     * One encoding serves every viewer, so its quality has to fit what the
     * host's uplink can carry for the whole audience: each remote viewer costs
     * another copy of this bitrate. Descending tiers, with a floor — below it
     * the picture stops being useful, so the status warns instead.
     */
    const RELAY_QUALITY_TIERS = [
      { maxViewers: 2, bitrate: 1500000, width: 1280, framerate: 24 },
      { maxViewers: 6, bitrate: 800000, width: 960, framerate: 24 },
      { maxViewers: 14, bitrate: 500000, width: 768, framerate: 18 },
      { maxViewers: Infinity, bitrate: 350000, width: 640, framerate: 12 },
    ];

    function relayQualityForAudience(viewerCount) {
      const audience = Math.max(1, viewerCount || 1);
      return RELAY_QUALITY_TIERS.find(function (tier) {
        return audience <= tier.maxViewers;
      }) || RELAY_QUALITY_TIERS[RELAY_QUALITY_TIERS.length - 1];
    }

    function hasWebCodecs() {
      return typeof win.VideoEncoder === 'function'
        && typeof win.VideoDecoder === 'function'
        && typeof win.MediaStreamTrackProcessor === 'function';
    }

    function hasAudioCodecs() {
      return typeof win.AudioEncoder === 'function' && typeof win.AudioDecoder === 'function';
    }

    function buildRelayFrame(kind, timestamp, payload, temporalLayer) {
      const body = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
      const frame = new Uint8Array(RELAY_HEADER_BYTES + body.byteLength);
      const view = new DataView(frame.buffer);
      const layer = Math.min(15, Math.max(0, temporalLayer || 0));
      frame[0] = RELAY_MAGIC_0;
      frame[1] = RELAY_MAGIC_1;
      frame[2] = RELAY_VERSION;
      frame[3] = (layer << RELAY_LAYER_SHIFT) | (kind & RELAY_KIND_MASK);
      view.setBigUint64(4, BigInt(Math.max(0, Math.round(timestamp || 0))));
      frame.set(body, RELAY_HEADER_BYTES);
      return frame;
    }

    function readRelayFrame(buffer) {
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength < RELAY_HEADER_BYTES) {
        return null;
      }
      if (bytes[0] !== RELAY_MAGIC_0 || bytes[1] !== RELAY_MAGIC_1 || bytes[2] !== RELAY_VERSION) {
        return null;
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return {
        kind: bytes[3] & RELAY_KIND_MASK,
        temporalLayer: bytes[3] >> RELAY_LAYER_SHIFT,
        timestamp: Number(view.getBigUint64(4)),
        payload: bytes.subarray(RELAY_HEADER_BYTES),
      };
    }

    function sendRelayFrame(kind, timestamp, payload, temporalLayer) {
      const socket = refs.signalingSocket;
      if (!socket || socket.readyState !== win.WebSocket.OPEN) {
        return false;
      }
      socket.send(buildRelayFrame(kind, timestamp, payload, temporalLayer));
      return true;
    }

    /**
     * More than about a second of video still waits to leave this computer: the
     * connection cannot carry it, and one more frame only makes it later (#1306).
     */
    function isRelayBehind(sender, minimum) {
      return (refs.signalingSocket?.bufferedAmount || 0) > Math.max(minimum || RELAY_MIN_BACKLOG_BYTES, sender.quality.bitrate / 8);
    }

    // ── Sender ───────────────────────────────────────────────────────────────

    function startRelaySender(message) {
      // One encoder serves the whole audience: a second viewer never starts a
      // second encoding, it only asks for a keyframe.
      if (state.streamSourceType !== 'local' || !state.stream) {
        return;
      }
      const videoTrack = state.stream.getVideoTracks?.()[0] || null;
      if (!videoTrack) {
        return;
      }
      if (refs.relaySender) {
        const running = refs.relaySender;
        if (!running.stopped && running.videoTrack === videoTrack && videoTrack.readyState === 'live') {
          // Already encoding this source: the newcomer only needs a keyframe
          // and the audio decoder config.
          running.audience = Math.max(running.audience, message?.relayViewerCount || 1);
          requestRelayKeyframe();
          return;
        }
        // An encoder left over from a previous source or a dead track.
        stopRelaySender();
      }

      const sender = {
        stopped: false,
        videoEncoder: null,
        audioEncoder: null,
        readers: [],
        imageTimer: null,
        scaleCanvas: null,
        lastKeyframeAt: 0,
        keyframeRequested: true,
        lastFrame: null,
        lastFrameAt: 0,
        stillTimer: null,
        sendAgainSoon: null,
        audience: Math.max(1, message?.relayViewerCount || 1),
        quality: null,
        temporalLayers: false,
        videoTrack,
        audioConfigPayload: null,
      };
      refs.relaySender = sender;
      sender.quality = relayQualityForAudience(sender.audience);

      if (hasWebCodecs()) {
        startEncodedVideoPump(sender, videoTrack);
        const audioTrack = state.stream.getAudioTracks?.()[0] || null;
        if (audioTrack && hasAudioCodecs()) {
          startEncodedAudioPump(sender, audioTrack);
        }
      } else {
        // No WebCodecs (Firefox, Safari): send whole images instead. Audio
        // cannot ride this path, and the status says so rather than pretending.
        startImagePump(sender);
      }

      updateStatus(describeRelayBroadcast(sender));
    }

    function stopRelaySender() {
      const sender = refs.relaySender;
      if (!sender) {
        return;
      }
      refs.relaySender = null;
      sender.stopped = true;
      win.clearTimeout(sender.stillTimer);
      sender.lastFrame?.close();
      sender.lastFrame = null;
      if (sender.imageTimer) {
        win.clearInterval(sender.imageTimer);
      }
      sender.readers.forEach(function (reader) {
        try {
          reader.cancel();
        } catch (_error) {
          // The track already ended.
        }
      });
      [sender.videoEncoder, sender.audioEncoder].forEach(function (encoder) {
        try {
          if (encoder && encoder.state !== 'closed') {
            encoder.close();
          }
        } catch (_error) {
          // Encoder already torn down.
        }
      });
    }

    function requestRelayKeyframe() {
      if (refs.relaySender) {
        refs.relaySender.keyframeRequested = true;
        refs.relaySender.sendAgainSoon?.();
        resendRelayAudioConfig(refs.relaySender);
      }
    }

    /**
     * A relay viewer can only decode audio once it has the decoder config.
     * It used to be sent once, when the encoder started, so every viewer who
     * joined later (or whose socket reconnected) watched a silent picture
     * (COLLAB-SCREEN-1). It goes out again with every keyframe request, which
     * the server sends for each new relay viewer.
     */
    function resendRelayAudioConfig(sender) {
      if (sender?.audioEncoder && sender.audioConfigPayload) {
        sendRelayFrame(RELAY_KIND.audioConfig, 0, sender.audioConfigPayload);
      }
    }

    /**
     * The audience changed. One encoding still serves everybody; what changes
     * is the quality it is worth encoding at, because every remote viewer costs
     * the host another copy of this bitrate.
     */
    function updateRelayAudience(message) {
      const sender = refs.relaySender;
      if (!sender) {
        return;
      }
      sender.audience = Math.max(1, message?.relayViewerCount || 1);
      sender.quality = relayQualityForAudience(sender.audience);
      updateStatus(describeRelayBroadcast(sender));
    }

    function describeRelayBroadcast(sender) {
      const viewers = sender.audience;
      const audio = sender.audioEncoder ? sender.quality.bitrate + RELAY_AUDIO_BITRATE : sender.quality.bitrate;
      const upstreamMbps = (audio * viewers) / 1000000;
      const people = viewers === 1 ? '1 remote viewer' : `${viewers} remote viewers`;
      const cost = `~${upstreamMbps.toFixed(1)} Mbps up`;
      const quality = sender.temporalLayers ? '' : ' · single layer';
      return `${refs.config.labels.broadcasting} · ${people} · ${cost}${quality}`;
    }

    function scaleFrameIfNeeded(sender, frame) {
      const maxWidth = sender.quality.width;
      const width = frame.displayWidth || frame.codedWidth || 0;
      if (!width || width <= maxWidth || typeof win.OffscreenCanvas !== 'function') {
        return { frame, scaled: false };
      }
      const height = frame.displayHeight || frame.codedHeight || 0;
      const targetWidth = maxWidth - (maxWidth % 2);
      const targetHeight = Math.max(2, Math.round((height * targetWidth) / width) & ~1);
      if (!sender.scaleCanvas
        || sender.scaleCanvas.width !== targetWidth
        || sender.scaleCanvas.height !== targetHeight) {
        sender.scaleCanvas = new win.OffscreenCanvas(targetWidth, targetHeight);
      }
      const context = sender.scaleCanvas.getContext('2d');
      context.drawImage(frame, 0, 0, targetWidth, targetHeight);
      const scaledFrame = new win.VideoFrame(sender.scaleCanvas, { timestamp: frame.timestamp });
      return { frame: scaledFrame, scaled: true };
    }

    function buildVideoEncoderConfig(sender, rawFrame, withTemporalLayers) {
      const maxWidth = sender.quality.width;
      const sourceWidth = rawFrame.displayWidth || maxWidth;
      const width = Math.min(sourceWidth, maxWidth) & ~1;
      const height = Math.max(2, Math.round(
        ((rawFrame.displayHeight || 720) * width) / sourceWidth,
      ) & ~1);
      const config = {
        codec: 'vp8',
        width,
        height,
        bitrate: sender.quality.bitrate,
        framerate: sender.quality.framerate,
        latencyMode: 'realtime',
      };
      if (withTemporalLayers) {
        // Three temporal layers from a single encoding: the server can drop
        // the top ones for a viewer that falls behind, and only that viewer
        // loses frame rate.
        config.scalabilityMode = 'L1T3';
      }
      return config;
    }

    async function resolveVideoEncoderConfig(sender, rawFrame) {
      const layered = buildVideoEncoderConfig(sender, rawFrame, true);
      try {
        const support = await win.VideoEncoder.isConfigSupported(layered);
        if (support?.supported) {
          sender.temporalLayers = true;
          return layered;
        }
      } catch (_error) {
        // Older implementations reject unknown scalability modes outright.
      }
      sender.temporalLayers = false;
      return buildVideoEncoderConfig(sender, rawFrame, false);
    }

    function startEncodedVideoPump(sender, videoTrack) {
      const encoder = new win.VideoEncoder({
        output: function (chunk, metadata) {
          const payload = new Uint8Array(chunk.byteLength);
          chunk.copyTo(payload);
          sendRelayFrame(
            chunk.type === 'key' ? RELAY_KIND.videoKey : RELAY_KIND.videoDelta,
            chunk.timestamp,
            payload,
            metadata?.svc?.temporalLayerId || 0,
          );
        },
        error: function () {
          stopRelaySender();
        },
      });
      sender.videoEncoder = encoder;

      const processor = new win.MediaStreamTrackProcessor({ track: videoTrack });
      const reader = processor.readable.getReader();
      sender.readers.push(reader);

      /** Whether it went: a busy machine or connection skips frames instead of queueing them, to fall behind in fluidity, never in latency. */
      async function encode(frame) {
        if (encoder.state !== 'configured') {
          const config = await resolveVideoEncoderConfig(sender, frame);
          encoder.configure(config);
          sender.applied = config;
        } else {
          // The audience changed, or the shared window its size (an encoder
          // stretches what does not fit, #1305): reconfigure this same
          // encoder instead of starting another one, and resync viewers
          // with a keyframe.
          const config = buildVideoEncoderConfig(sender, frame, sender.temporalLayers);
          if (['width', 'height', 'bitrate'].some(function (field) { return config[field] !== sender.applied[field]; })) {
            encoder.configure(config);
            sender.applied = config;
            sender.keyframeRequested = true;
          }
        }
        if (encoder.encodeQueueSize > 2 || isRelayBehind(sender)) {
          return false;
        }
        const now = win.Date.now();
        const keyFrame = sender.keyframeRequested
          || (now - sender.lastKeyframeAt) >= RELAY_KEYFRAME_INTERVAL_MS;
        if (keyFrame) {
          sender.keyframeRequested = false;
          sender.lastKeyframeAt = now;
        }
        const scaled = scaleFrameIfNeeded(sender, frame);
        encoder.encode(scaled.frame, { keyFrame });
        if (scaled.scaled) {
          scaled.frame.close();
        }
        return true;
      }

      // A tab where nothing moves gives one frame and no more: that one is sent
      // again to who comes later, or when it could not go (#1399).
      sender.sendAgainSoon = function () {
        win.clearTimeout(sender.stillTimer);
        sender.stillTimer = win.setTimeout(async function () {
          if (sender.stopped || !sender.lastFrame) {
            return;
          }
          // Later than the last one, and earlier than any that comes.
          const waited = win.Date.now() - sender.lastFrameAt;
          const frame = new win.VideoFrame(sender.lastFrame, { timestamp: sender.lastFrame.timestamp + waited * 500 });
          const sent = await encode(frame).catch(function () { return true; });
          frame.close();
          if (!sent) {
            sender.sendAgainSoon();
          }
        }, RELAY_STILL_MS);
      };

      void (async function pump() {
        while (!sender.stopped) {
          const { value: rawFrame, done } = await reader.read();
          if (done || !rawFrame) {
            break;
          }
          win.clearTimeout(sender.stillTimer);
          try {
            sender.lastFrame?.close();
            sender.lastFrame = rawFrame.clone();
            sender.lastFrameAt = win.Date.now();
            if (!await encode(rawFrame) || sender.keyframeRequested) {
              sender.sendAgainSoon();
            }
          } catch (_error) {
            // A frame that cannot be encoded is dropped, not fatal.
          } finally {
            rawFrame.close();
          }
        }
        if (sender.stopped) {
          sender.lastFrame?.close();
        }
      })();
    }

    function startEncodedAudioPump(sender, audioTrack) {
      const settings = typeof audioTrack.getSettings === 'function' ? audioTrack.getSettings() : {};
      const sampleRate = settings.sampleRate || 48000;
      const channels = settings.channelCount || 2;

      const encoder = new win.AudioEncoder({
        output: function (chunk) {
          const payload = new Uint8Array(chunk.byteLength);
          chunk.copyTo(payload);
          sendRelayFrame(RELAY_KIND.audio, chunk.timestamp, payload);
        },
        error: function () {
          // Losing audio must not take the picture down with it.
          try {
            sender.audioEncoder?.close();
          } catch (_error) {
            // Already closed.
          }
          sender.audioEncoder = null;
        },
      });
      sender.audioEncoder = encoder;
      encoder.configure({
        codec: 'opus',
        sampleRate,
        numberOfChannels: channels,
        bitrate: RELAY_AUDIO_BITRATE,
      });

      // The decoder needs the same parameters before the first packet.
      sender.audioConfigPayload = new win.TextEncoder().encode(JSON.stringify({ sampleRate, channels }));
      resendRelayAudioConfig(sender);

      const processor = new win.MediaStreamTrackProcessor({ track: audioTrack });
      const reader = processor.readable.getReader();
      sender.readers.push(reader);

      void (async function pump() {
        while (!sender.stopped) {
          const { value: audioData, done } = await reader.read();
          if (done || !audioData) {
            break;
          }
          try {
            if (encoder.state === 'configured') {
              encoder.encode(audioData);
            }
          } catch (_error) {
            // Drop this slice of audio.
          } finally {
            audioData.close();
          }
        }
      })();
    }

    function startImagePump(sender) {
      const video = ensureVideoSource();
      const document = getDocument();
      if (!video || !document) {
        return;
      }
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');

      sender.imageTimer = win.setInterval(function () {
        if (sender.stopped || !video.videoWidth || isRelayBehind(sender, RELAY_MIN_IMAGE_BACKLOG_BYTES)) {
          return;
        }
        // The image path has no layers to thin, so the audience tier is the
        // only lever it has: a bigger audience gets a smaller picture.
        const width = Math.min(video.videoWidth, sender.quality.width);
        const height = Math.round((video.videoHeight * width) / video.videoWidth);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.drawImage(video, 0, 0, width, height);
        canvas.toBlob(function (blob) {
          if (!blob || sender.stopped) {
            return;
          }
          void blob.arrayBuffer().then(function (buffer) {
            if (!sender.stopped) {
              sendRelayFrame(RELAY_KIND.videoImage, win.Date.now() * 1000, buffer);
            }
          });
        }, 'image/jpeg', RELAY_IMAGE_QUALITY);
      }, Math.round(1000 / RELAY_IMAGE_FPS));
    }

    // ── Receiver ─────────────────────────────────────────────────────────────

    function startRelayReceiver(message) {
      stopRelayReceiver();
      const document = getDocument();
      if (!document) {
        return;
      }

      // The relay owns the session from here: the abandoned direct attempt
      // must not linger (its dying ICE handlers would tear this down), and
      // the first-frame watchdogs have been answered.
      closeAllPeerConnections();
      if (refs.remoteFrameWatchTimer) {
        win.clearTimeout(refs.remoteFrameWatchTimer);
        refs.remoteFrameWatchTimer = null;
      }
      if (refs.viewerJoinWatchdogTimer) {
        win.clearTimeout(refs.viewerJoinWatchdogTimer);
        refs.viewerJoinWatchdogTimer = null;
      }
      if (message?.broadcasterId) {
        refs.activeBroadcasterId = message.broadcasterId;
      }

      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext('2d');
      // A canvas-backed MediaStream drops straight into the existing video
      // texture, so nothing downstream knows the media came from the relay.
      const stream = typeof canvas.captureStream === 'function' ? canvas.captureStream(30) : null;
      if (!stream) {
        return;
      }

      const receiver = {
        canvas,
        context,
        stream,
        videoDecoder: null,
        audioDecoder: null,
        audioContext: null,
        audioDestination: null,
        audioPlayhead: 0,
        sized: false,
        live: false,
        hasAudio: message?.hasAudio === true,
      };
      refs.relayReceiver = receiver;

      if (receiver.hasAudio && typeof win.AudioContext === 'function') {
        // Created upfront: a track added after the stream is attached would
        // never reach the audio element.
        receiver.audioContext = new win.AudioContext();
        receiver.audioDestination = receiver.audioContext.createMediaStreamDestination();
        const audioTrack = receiver.audioDestination.stream.getAudioTracks()[0];
        if (audioTrack) {
          stream.addTrack(audioTrack);
        }
        // Asleep at the start, or taken later by a call or another app (#1300):
        // resumed by the unlock button or by the next gesture anywhere.
        receiver.audioContext.onstatechange = followRemoteSound;
        followRemoteSound();
      }

      setBroadcastState('viewer', 'connecting');
      updateStatus(refs.config.labels.connecting);
    }

    function relaySoundTaken() {
      const context = refs.relayReceiver?.audioContext;
      return !!context && context.state !== 'running' && context.state !== 'closed';
    }

    function isRemoteAudioPaused() {
      const audio = refs.remoteAudioSource;
      return state.streamSourceType === 'remote' && !!audio?.srcObject && audio.paused === true;
    }

    /** Somebody else's screen has sound and this page is not playing it. */
    function isRemoteSoundTaken() {
      return relaySoundTaken() || isRemoteAudioPaused();
    }

    /** While the sound is taken, the unlock button shows and any gesture, or coming back to the page, wakes it. */
    function followRemoteSound() {
      const document = getDocument();
      const taken = isRemoteSoundTaken();
      ['pointerup', 'touchend', 'click', 'keydown', 'visibilitychange'].forEach(function (type) {
        if (taken) {
          document?.addEventListener?.(type, wakeRemoteSound, true);
        } else {
          document?.removeEventListener?.(type, wakeRemoteSound, true);
        }
      });
      if (state.audioUnlockRequired !== taken) {
        state.audioUnlockRequired = taken;
        refreshUi();
      }
    }

    function stopRelayReceiver() {
      const receiver = refs.relayReceiver;
      if (!receiver) {
        return;
      }
      refs.relayReceiver = null;
      win.clearTimeout(receiver.lastPictureTimer);
      if (receiver.audioContext) {
        followRemoteSound();
        receiver.audioContext.onstatechange = null;
      }
      [receiver.videoDecoder, receiver.audioDecoder].forEach(function (decoder) {
        try {
          if (decoder && decoder.state !== 'closed') {
            decoder.close();
          }
        } catch (_error) {
          // Already closed.
        }
      });
      try {
        void receiver.audioContext?.close();
      } catch (_error) {
        // Already closed.
      }
      receiver.stream.getTracks().forEach(function (track) {
        track.stop();
      });
    }

    function handleRelayFrame(buffer) {
      const receiver = refs.relayReceiver;
      const frame = receiver ? readRelayFrame(buffer) : null;
      if (!frame) {
        return;
      }

      switch (frame.kind) {
        case RELAY_KIND.videoKey:
        case RELAY_KIND.videoDelta:
          decodeRelayVideo(receiver, frame);
          return;
        case RELAY_KIND.videoImage:
          drawRelayImage(receiver, frame);
          return;
        case RELAY_KIND.audioConfig:
          configureRelayAudio(receiver, frame);
          return;
        case RELAY_KIND.audio:
          decodeRelayAudio(receiver, frame);
          return;
        default:
          return;
      }
    }

    function ensureRelayVideoDecoder(receiver) {
      if (receiver.videoDecoder) {
        return receiver.videoDecoder;
      }
      if (typeof win.VideoDecoder !== 'function') {
        // No WebCodecs here (older Safari, some headsets): say so instead of
        // leaving a black screen on "Connecting" (COLLAB-SCREEN-9).
        updateStatus(refs.config.labels.relayUnsupported);
        return null;
      }
      const decoder = new win.VideoDecoder({
        output: function (videoFrame) {
          try {
            paintRelayFrame(receiver, videoFrame, videoFrame.displayWidth, videoFrame.displayHeight);
          } finally {
            videoFrame.close();
          }
        },
        error: function () {
          // A broken decoder recovers on the next keyframe.
          try {
            receiver.videoDecoder?.close();
          } catch (_error) {
            // Already closed.
          }
          receiver.videoDecoder = null;
        },
      });
      decoder.configure({ codec: 'vp8', optimizeForLatency: true });
      receiver.videoDecoder = decoder;
      return decoder;
    }

    function decodeRelayVideo(receiver, frame) {
      const decoder = ensureRelayVideoDecoder(receiver);
      if (!decoder || decoder.state !== 'configured') {
        return;
      }
      const isKey = frame.kind === RELAY_KIND.videoKey;
      // Deltas before the first keyframe cannot be decoded; waiting for one
      // is normal when joining a broadcast already in progress.
      if (!isKey && !receiver.keyframeSeen) {
        return;
      }
      if (isKey) {
        receiver.keyframeSeen = true;
      }
      try {
        decoder.decode(new win.EncodedVideoChunk({
          type: isKey ? 'key' : 'delta',
          timestamp: frame.timestamp,
          data: frame.payload,
        }));
      } catch (_error) {
        receiver.keyframeSeen = false;
      }
    }

    function drawRelayImage(receiver, frame) {
      if (typeof win.createImageBitmap !== 'function') {
        return;
      }
      const blob = new win.Blob([frame.payload], { type: 'image/jpeg' });
      void win.createImageBitmap(blob).then(function (bitmap) {
        try {
          paintRelayFrame(receiver, bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close?.();
        }
      }).catch(function () {
        // Skip an image that failed to decode.
      });
    }

    function paintRelayFrame(receiver, source, width, height) {
      if (refs.relayReceiver !== receiver) {
        return;
      }
      if (width && height && (receiver.canvas.width !== width || receiver.canvas.height !== height)) {
        receiver.canvas.width = width;
        receiver.canvas.height = height;
      }
      receiver.context.drawImage(source, 0, 0, receiver.canvas.width, receiver.canvas.height);
      // The stream of a canvas can lose a drawing that comes right behind another,
      // and the video stayed on the earlier slide: the last one is drawn again (#1425).
      win.clearTimeout(receiver.lastPictureTimer);
      receiver.lastPictureTimer = win.setTimeout(function () {
        receiver.context.drawImage(receiver.canvas, 0, 0);
      }, RELAY_LAST_PICTURE_MS);
      markRelayLive(receiver);
    }

    /**
     * The viewer only counts as live once a real frame has been painted —
     * announcing it earlier is what used to leave people staring at black.
     */
    function markRelayLive(receiver) {
      if (receiver.live) {
        return;
      }
      receiver.live = true;
      releaseStream(false);
      state.stream = receiver.stream;
      state.streamSourceType = 'remote';
      state.hasAudio = receiver.hasAudio;
      state.currentSourceLabel = refs.config.labels.receiving;
      state.presentationMode = 'expanded';
      setBroadcastState('viewer', 'live');
      updateVideoSource(receiver.stream);
      setMode('viewing', refs.config.labels.receiving);
      showChrome();
    }

    function configureRelayAudio(receiver, frame) {
      if (!receiver.audioContext || typeof win.AudioDecoder !== 'function' || receiver.audioDecoder) {
        return;
      }
      let config = null;
      try {
        config = JSON.parse(new win.TextDecoder().decode(frame.payload));
      } catch (_error) {
        return;
      }

      const decoder = new win.AudioDecoder({
        output: function (audioData) {
          try {
            playRelayAudio(receiver, audioData);
          } finally {
            audioData.close();
          }
        },
        error: function () {
          receiver.audioDecoder = null;
        },
      });
      decoder.configure({
        codec: 'opus',
        sampleRate: config.sampleRate || 48000,
        numberOfChannels: config.channels || 2,
      });
      receiver.audioDecoder = decoder;
    }

    function decodeRelayAudio(receiver, frame) {
      const decoder = receiver.audioDecoder;
      if (!decoder || decoder.state !== 'configured') {
        return;
      }
      try {
        decoder.decode(new win.EncodedAudioChunk({
          type: 'key',
          timestamp: frame.timestamp,
          data: frame.payload,
        }));
      } catch (_error) {
        // Drop this slice of audio.
      }
    }

    function playRelayAudio(receiver, audioData) {
      const context = receiver.audioContext;
      const destination = receiver.audioDestination;
      if (!context || !destination) {
        return;
      }

      const channels = audioData.numberOfChannels;
      const frames = audioData.numberOfFrames;
      const buffer = context.createBuffer(channels, frames, audioData.sampleRate);
      for (let channel = 0; channel < channels; channel += 1) {
        const samples = new Float32Array(frames);
        audioData.copyTo(samples, { planeIndex: channel, format: 'f32-planar' });
        buffer.copyToChannel(samples, channel);
      }

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);
      // A small jitter cushion: scheduling exactly at currentTime would click
      // on every late packet.
      const earliest = context.currentTime + 0.06;
      // Bounded latency: a burst, or a context that was suspended, used to
      // push the playhead ever further ahead and the delay never recovered
      // (COLLAB-SCREEN-2). Past the cushion, this slice is dropped.
      if (receiver.audioPlayhead > earliest + RELAY_AUDIO_MAX_AHEAD_S) {
        return;
      }
      const startAt = Math.max(earliest, receiver.audioPlayhead);
      source.start(startAt);
      receiver.audioPlayhead = startAt + buffer.duration;
    }

    /**
     * Wakes what the sound of the shared screen needs: the AudioContext of the
     * relay, which browsers start suspended (COLLAB-SCREEN-2), and the element
     * that plays it, which a call may leave paused (#1300).
     */
    function wakeRemoteSound() {
      if (!isRemoteSoundTaken() || getDocument()?.visibilityState === 'hidden') {
        return;
      }
      const waking = relaySoundTaken() ? [refs.relayReceiver.audioContext.resume()] : [];
      if (isRemoteAudioPaused()) {
        waking.push(refs.remoteAudioSource.play());
      }
      void Promise.allSettled(waking).then(followRemoteSound);
    }
