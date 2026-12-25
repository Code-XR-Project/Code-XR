// == codexrVoiceRuntime.js | roomVoice (assembled per manifest.json; see COMPONENTS.md) ==
  // #367: the people of the room hear each other. Everybody arrives muted; with
  // the microphone open, what is said is sent as it is said (voiceCodec.js) and
  // sounds in the others' pages from where the person stands. Who listens
  // decides how loud each one is, or silences them, for themselves only.
  //
  // window.CodeXRRoomVoice is what the rest of the page uses (the people panel):
  //   isAvailable()             this browser can play the others (whether it can record, setMuted says)
  //   microphone()              { muted, state: off | opening | on | prompt | unavailable, reason, level }
  //   setMuted(muted)           call it straight from the click
  //   person(peerId)            { muted, speaking, prompting, level, silenced, volume, sameRoom }
  //   setSilenced(peerId, on), setVolume(peerId, 0..2)
  //   onChange(listener)        anything but the levels; returns the unsubscribe function

  /** Heard for this long after the last word: a sentence is not cut at its pauses. */
  var SPEAKING_TAIL_SECONDS = 0.6;
  /** What was heard just before the voice is taken for one goes too: every block of it is 20 ms that the others hear later. */
  var SPEAKING_LEAD_BLOCKS = 4;
  // What waits before it sounds, so a frame that comes late is not missed. It grows with a bad connection and goes back slowly.
  var BUFFER_SECONDS = { least: 0.04, start: 0.07, most: 0.4, late: 0.05, calm: 0.01 };
  /** Further behind than this over the buffer, frames are dropped to catch up: a conversation is of now. */
  var BEHIND_SECONDS = 0.35;
  /** While the AI is being given a prompt the others are lower, so the person can hear themselves think and the microphone hears only them. */
  var PROMPT_VOLUME = 0.15;
  var ROOM_LEVEL_SCALE = 4;

  /**
   * deps: microphone (createMicrophone), prompting(), lang(), onMicrophone(state) as
   * it opens, closes or fails, onBlocked(blocked) when the browser gives the page no sound yet,
   * onSameRoom(name) when somebody's device is found in this real room (sameRoom.js).
   */
  function createRoomVoice(scope, deps) {
    var state = 'off';
    var reason = '';
    var level = 0;
    var listeners = [];
    var client = null;
    var people = new Map();
    // How each person sounds here: { silenced, volume, name }, also of who left, who may come back under the same name.
    var ears = new Map();
    var sound = null;
    var blocked = false;
    var sending = null;
    var inRoom = false;
    /** The others hear this person from another window of theirs (#1458). */
    var elsewhere = false;
    var earsAsked = false;
    /** Counts the times it was turned on or off: what an earlier one still brings does not count. */
    var asked = 0;
    var sameRoom = createSameRoom({
      others: function () { return Array.from(people.keys()); },
      setApart: publishApart,
      onFound: function (id) { deps.onSameRoom(people.get(id)?.name || ''); },
      now: function () { return Date.now(); }
    });

    function isOpen() { return state === 'on' || state === 'opening'; }

    function changed() { listeners.slice().forEach(function (listener) { listener(); }); }

    // ---- This person's voice ----------------------------------------------------

    var microphoneListener = { onBlock: onBlock, onLost: function () { setState('unavailable', 'local-lost'); } };

    function setState(next, code, quietly) {
      if (state === next && !code) { return; }
      state = next;
      reason = code ? describeRecognitionError(code, deps.lang()) : '';
      if (next !== 'on') { level = 0; if (sending) { sending = null; sameRoom.closed(); } }
      if (!quietly) { publish(); }
      deps.onMicrophone(next, reason);
      changed();
    }

    /** The room is told whether this person can be heard, and by whom. */
    function publish() { client?.sendMessage('microphone', { state: state !== 'on' ? 'off' : deps.prompting() ? 'prompt' : 'on' }); }

    /** Those who must not sound here nor this person there: the room is told, so both pages do it. */
    function publishApart(ids) { client?.sendMessage('microphone-apart', { people: ids }); }

    function setMuted(muted) {
      if (muted) {
        if (elsewhere) { elsewhere = false; publish(); changed(); }
        close();
        return;
      }
      if (isOpen()) { return; }
      wake();
      if (!deps.microphone.supported) { setState('unavailable', scope.isSecureContext === false ? 'local-insecure' : 'local-unsupported'); return; }
      var turn = asked += 1;
      setState('opening');
      deps.microphone.join(microphoneListener).then(function (rate) {
        if (state !== 'opening' || turn !== asked) { return; }
        sending = { resampler: createResampler(rate, ROOM_VOICE_RATE), low: createResampler(rate, RETURN_RATE), encode: createVoiceEncoder(), rate: rate, lead: [], samples: new Float32Array(0), speaking: false, silence: 0 };
        sameRoom.opened();
        setState('on');
      }, function (error) {
        if (state === 'opening' && turn === asked) { setState('unavailable', microphoneFailure(error)); }
      });
    }

    function close(quietly) {
      asked += 1;
      deps.microphone.leave(microphoneListener);
      setState('off', '', quietly);
    }

    /** #1458: this person opened or muted it in another window: said again from here, it would close there. */
    function closedElsewhere() { close(true); }

    function onBlock(samples, info) {
      if (!sending) { return; }
      level = level * 0.6 + Math.min(1, info.level * ROOM_LEVEL_SCALE) * 0.4;
      if (people.size) { sameRoom.hear(sending.low.push(samples, false), info.voiced); }
      sending.lead.push(samples);
      // Its own loudspeakers are not this person: sent back, everybody would hear themselves again.
      var voiced = info.voiced && !info.echo;
      sending.silence = voiced ? 0 : sending.silence + samples.length / sending.rate;
      if (sending.speaking ? sending.silence > SPEAKING_TAIL_SECONDS : !voiced) {
        sending.speaking = false;
        sending.samples = new Float32Array(0);
        if (sending.lead.length > SPEAKING_LEAD_BLOCKS) { sending.lead.shift(); }
        return;
      }
      var first = !sending.speaking;
      sending.speaking = true;
      if (people.size) { sendFrames(joinSamples(sending.lead), first); }
      sending.lead = [];
    }

    function sendFrames(samples, first) {
      var waiting = joinSamples([sending.samples, sending.resampler.push(samples, false)]);
      var at = 0;
      for (; at + ROOM_FRAME_SAMPLES <= waiting.length; at += ROOM_FRAME_SAMPLES) {
        client?.sendBinary(sending.encode(waiting.subarray(at, at + ROOM_FRAME_SAMPLES), first));
        first = false;
      }
      sending.samples = waiting.slice(at);
    }

    // ---- The others' voices -----------------------------------------------------

    function output() {
      if (sound) { return sound; }
      var Context = scope.AudioContext || scope.webkitAudioContext;
      if (!Context) { return null; }
      var context;
      // The rate of the voices, so a frame follows the one before it sample by sample.
      try { context = new Context({ sampleRate: ROOM_VOICE_RATE, latencyHint: 'interactive' }); } catch (error) { context = new Context(); }
      var voices = context.createGain();
      // Several people at once, or one turned up to the double, never crackle.
      var limiter = context.createDynamicsCompressor();
      var analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      voices.connect(limiter);
      limiter.connect(analyser);
      analyser.connect(context.destination);
      sound = { context: context, voices: voices, analyser: analyser, samples: new Float32Array(analyser.fftSize) };
      setPromptVolume();
      return sound;
    }

    /** From a click, a key or a touch: the browser lets the page sound. */
    function wake() {
      var context = output()?.context;
      if (soundTaken(context)) { context.resume().then(function () { setBlocked(false); }, function () { /* not yet */ }); }
    }

    function setBlocked(next) {
      if (blocked === next) { return; }
      blocked = next;
      deps.onBlocked(next);
    }

    function setPromptVolume() {
      sound?.voices.gain.setTargetAtTime(deps.prompting() ? PROMPT_VOLUME : 1, sound.context.currentTime, 0.1);
    }

    function applyVolume(person) {
      if (!person.gain) { return; }
      var ear = ears.get(person.id);
      person.gain.gain.setTargetAtTime(ear?.silenced || person.apart ? 0 : ear?.volume ?? 1, sound.context.currentTime, 0.03);
    }

    /** Who speaks sounds from where they stand, and far away only a little lower: it is a conversation, not a simulation. */
    function place(person) {
      var THREE = scope.THREE;
      var camera = scope.document?.querySelector?.('a-scene')?.camera;
      var avatar = scope.document?.getElementById?.('codexr-avatar-' + person.id.replace(/[^a-zA-Z0-9_-]/g, '-'))?.components?.['codexr-avatar']?.bodyRoot;
      if (!THREE || !camera || !avatar?.object3D) { return; }
      person.at = person.at || new THREE.Vector3();
      // Seen from the camera, so the listener never has to move.
      camera.worldToLocal(avatar.object3D.getWorldPosition(person.at));
      ['x', 'y', 'z'].forEach(function (axis) {
        var target = person.panner['position' + axis.toUpperCase()];
        if (target) { target.setTargetAtTime(person.at[axis], sound.context.currentTime, 0.05); }
      });
    }

    function voiceOf(person) {
      if (person.gain) { return; }
      person.gain = sound.context.createGain();
      person.panner = sound.context.createPanner();
      person.panner.panningModel = 'HRTF';
      person.panner.refDistance = 3;
      person.panner.rolloffFactor = 0.2;
      person.panner.positionZ.value = -1;
      person.gain.connect(person.panner);
      person.panner.connect(sound.voices);
      applyVolume(person);
    }

    function onFrame(buffer) {
      var frame = decodeRoomFrame(buffer);
      var person = frame && people.get(frame.speaker);
      if (!person || !output()) { return; }
      var context = sound.context;
      if (soundTaken(context)) { setBlocked(true); return; }
      setBlocked(false);
      voiceOf(person);
      place(person);
      var now = context.currentTime;
      if (person.playedTo < now) {
        // Starting, or its buffer ran out: a frame came too late, so the next ones wait a little longer.
        var ranOut = !frame.first && now - person.playedTo < SPEAKING_TAIL_SECONDS;
        person.buffer = Math.max(BUFFER_SECONDS.least, Math.min(BUFFER_SECONDS.most, person.buffer + (ranOut ? BUFFER_SECONDS.late : -BUFFER_SECONDS.calm)));
        person.playedTo = Math.round((now + person.buffer) * context.sampleRate) / context.sampleRate;
      } else if (person.playedTo - now > person.buffer + BEHIND_SECONDS) {
        return;
      }
      var block = context.createBuffer(1, frame.samples.length, ROOM_VOICE_RATE);
      block.getChannelData(0).set(frame.samples);
      var source = context.createBufferSource();
      source.buffer = block;
      source.connect(person.gain);
      source.start(person.playedTo);
      person.playedTo += block.duration;
      person.level = person.level * 0.5 + Math.min(1, rmsOf(frame.samples) * ROOM_LEVEL_SCALE) * 0.5;
      if (!person.speaking) { person.speaking = true; changed(); }
      scope.clearTimeout(person.quiet);
      person.quiet = scope.setTimeout(function () { person.speaking = false; person.level = 0; changed(); }, (person.playedTo - now) * 1000 + 250);
    }

    // ---- Who is in the room -----------------------------------------------------

    function earOf(id) {
      if (!ears.has(id)) { ears.set(id, { silenced: false, volume: 1, name: people.get(id)?.name || '' }); }
      return ears.get(id);
    }

    /** Somebody who dropped and came back has another id: whoever silenced them still does not hear them. */
    function sameEar(person) {
      if (!person.name || ears.has(person.id)) { return; }
      ears.forEach(function (ear, id) {
        if (ear.name !== person.name || people.has(id)) { return; }
        ears.delete(id);
        ears.set(person.id, ear);
      });
    }

    function onRoom() {
      var room = client.getState();
      if ((room.kicked || room.sessionEnded) && isOpen()) { setMuted(true); }
      var here = new Set(room.participants.map(function (participant) { return participant.peerId; }));
      // In the room again after a dropped connection: it does not know that this microphone is open.
      var joined = room.connectionStatus === 'connected';
      if (joined && !inRoom && state === 'on') {
        publish();
        if (sameRoom.apart().length) { publishApart(sameRoom.apart()); }
      }
      inRoom = joined;
      people.forEach(function (person, id) {
        if (here.has(id)) { return; }
        scope.clearTimeout(person.quiet);
        person.panner?.disconnect();
        people.delete(id);
      });
      if (joined) { sameRoom.present(Array.from(here)); }
      var self = room.participants.find(function (participant) { return participant.peerId === room.peerId; });
      var mine = self?.apart || [];
      elsewhere = joined && !isOpen() && (self?.microphone || 'off') !== 'off';
      room.participants.forEach(function (participant) {
        if (participant.peerId === room.peerId) { return; }
        var person = people.get(participant.peerId);
        if (!person) {
          person = { id: participant.peerId, name: '', microphone: 'off', apart: false, gain: null, panner: null, at: null, buffer: BUFFER_SECONDS.start, playedTo: 0, level: 0, speaking: false, quiet: null };
          people.set(person.id, person);
        }
        person.name = participant.displayName || '';
        person.microphone = participant.microphone || 'off';
        var apart = mine.includes(person.id) || (participant.apart || []).includes(room.peerId);
        if (apart !== person.apart) { person.apart = apart; applyVolume(person); }
        if (ears.has(person.id)) { ears.get(person.id).name = person.name; } else { sameEar(person); }
      });
      if (joined && !earsAsked) { earsAsked = true; client.sendMessage('voice-ears', { ask: true }); }
      changed();
    }

    /** Whom this person silences counts in all their windows (#1459): the voices go to the one used last. */
    function tellEars(ids) {
      client?.sendMessage('voice-ears', { ears: ids.map(function (id) { return { peerId: id, silenced: ears.get(id).silenced, volume: ears.get(id).volume }; }) });
    }

    function onEars(message) {
      var told = message?.payload || {};
      if (told.ask) { if (ears.size) { tellEars(Array.from(ears.keys())); } return; }
      (Array.isArray(told.ears) ? told.ears : []).forEach(function (ear) {
        if (ear && typeof ear.peerId === 'string') { changeEar(ear.peerId, { silenced: !!ear.silenced, volume: volumeOf(ear.volume) }); }
      });
    }

    function volumeOf(volume) { return Math.max(0, Math.min(2, Number(volume) || 0)); }

    function changeEar(peerId, change) {
      Object.assign(earOf(peerId), change);
      var person = people.get(peerId);
      if (person) { applyVolume(person); }
      changed();
    }

    var api = {
      isAvailable: function () { return !!(scope.AudioContext || scope.webkitAudioContext); },
      microphone: function () {
        if (elsewhere) { return { muted: false, state: 'on', reason: '', level: 0 }; }
        return { muted: !isOpen(), state: state === 'on' && deps.prompting() ? 'prompt' : state, reason: reason, level: level };
      },
      setMuted: setMuted,
      person: function (peerId) {
        var person = people.get(peerId);
        var ear = ears.get(peerId);
        return {
          muted: (person?.microphone || 'off') === 'off',
          speaking: !!person?.speaking,
          prompting: person?.microphone === 'prompt',
          level: person?.level || 0,
          silenced: !!ear?.silenced,
          volume: ear?.volume ?? 1,
          sameRoom: !!person?.apart
        };
      },
      setSilenced: function (peerId, silenced) { changeEar(peerId, { silenced: !!silenced }); tellEars([peerId]); },
      setVolume: function (peerId, volume) { changeEar(peerId, { volume: volumeOf(volume) }); tellEars([peerId]); },
      onChange: function (listener) {
        listeners.push(listener);
        return function () { listeners = listeners.filter(function (entry) { return entry !== listener; }); };
      }
    };

    return {
      api: api,
      /** The room client of the page, once there is one. */
      connect: function (roomClient, stateEvent) {
        if (client === roomClient || typeof roomClient?.onBinary !== 'function') { return; }
        client = roomClient;
        client.onBinary(onFrame);
        client.onMessage('microphone-elsewhere', closedElsewhere);
        client.onMessage('voice-ears', onEars);
        scope.document.addEventListener(stateEvent, onRoom);
        onRoom();
      },
      alone: function () { return !people.size; },
      /** A prompt to the AI began or ended. */
      promptChanged: function () { setPromptVolume(); if (state === 'on') { publish(); } changed(); },
      wake: wake,
      /** #1300: the page is shown again after a call or another app took its sound. One that never sounded opens nothing. */
      back: function () { deps.microphone.wake(); if (sound) { wake(); } },
      waiting: function () { return blocked; },
      /** How loud the others sound on this page now. */
      playedLevel: function () {
        if (!sound || sound.context.state !== 'running') { return 0; }
        sound.analyser.getFloatTimeDomainData(sound.samples);
        return rmsOf(sound.samples);
      }
    };
  }
