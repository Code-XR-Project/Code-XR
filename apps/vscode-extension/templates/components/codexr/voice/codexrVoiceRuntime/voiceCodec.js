// == codexrVoiceRuntime.js | voiceCodec (assembled per manifest.json; see COMPONENTS.md) ==
  // #367: how the voice of a person travels to the others of the room: frames of
  // 40 ms at 24 kHz (wide-band speech), four bits a sample (IMA ADPCM), about
  // 100 kbit/s while somebody speaks and nothing while they are silent. Each
  // frame carries the state of the codec, so one that is lost costs its own 40 ms
  // and nothing else. Plain JavaScript on purpose: it works the same in every
  // browser and headset, with no codec to negotiate. Pure: no I/O.
  //
  // The server (core/server/collaboration/voiceRelay.ts; the two must match)
  // writes the speaker's participant id in front of each frame.

  var ROOM_VOICE_RATE = 24000;
  var ROOM_FRAME_SAMPLES = ROOM_VOICE_RATE * 0.04;
  var ROOM_FRAME_HEADER = 8;
  var ROOM_FRAME_BYTES = ROOM_FRAME_HEADER + ROOM_FRAME_SAMPLES / 2;
  var ROOM_FRAME_MARK = 0x56;
  /** The first frame after a silence: the listener starts its buffer again. */
  var ROOM_FRAME_FIRST = 1;

  var ADPCM_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
  // The IMA table: each step is about 1.1 times the one before.
  var ADPCM_STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190,
    209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];

  /** The next state after `code`, the same on both sides. */
  function adpcmStep(state, code) {
    var step = ADPCM_STEPS[state.index];
    var change = (step >> 3) + (code & 4 ? step : 0) + (code & 2 ? step >> 1 : 0) + (code & 1 ? step >> 2 : 0);
    state.value = Math.max(-32768, Math.min(32767, state.value + (code & 8 ? -change : change)));
    state.index = Math.max(0, Math.min(ADPCM_STEPS.length - 1, state.index + ADPCM_INDEX[code & 7]));
  }

  function adpcmCode(state, sample) {
    var step = ADPCM_STEPS[state.index];
    var difference = sample - state.value;
    var code = 0;
    if (difference < 0) { code = 8; difference = -difference; }
    if (difference >= step) { code |= 4; difference -= step; }
    if (difference >= step >> 1) { code |= 2; difference -= step >> 1; }
    if (difference >= step >> 2) { code |= 1; }
    return code;
  }

  /** The frames of one speaker, one after another: encode(samples, first) → bytes for the room. */
  function createVoiceEncoder() {
    var state = { value: 0, index: 0 };
    var seq = 0;
    return function (samples, first) {
      var bytes = new Uint8Array(ROOM_FRAME_BYTES);
      var view = new DataView(bytes.buffer);
      bytes[0] = ROOM_FRAME_MARK;
      bytes[1] = first ? ROOM_FRAME_FIRST : 0;
      view.setUint16(2, seq);
      seq = (seq + 1) & 0xffff;
      view.setInt16(4, state.value);
      bytes[6] = state.index;
      for (var at = 0; at < ROOM_FRAME_SAMPLES; at++) {
        var code = adpcmCode(state, Math.round(Math.max(-1, Math.min(1, samples[at] || 0)) * 32767));
        adpcmStep(state, code);
        bytes[ROOM_FRAME_HEADER + (at >> 1)] |= at & 1 ? code << 4 : code;
      }
      return bytes;
    };
  }

  /** What the room delivers: { speaker, seq, first, samples }, or null when it is not a voice frame. */
  function decodeRoomFrame(buffer) {
    var bytes = new Uint8Array(buffer);
    var from = 1 + (bytes[0] || 0);
    if (bytes.length !== from + ROOM_FRAME_BYTES || bytes[from] !== ROOM_FRAME_MARK) { return null; }
    var view = new DataView(buffer, from);
    var state = { value: view.getInt16(4), index: Math.min(ADPCM_STEPS.length - 1, bytes[from + 6]) };
    var samples = new Float32Array(ROOM_FRAME_SAMPLES);
    for (var at = 0; at < ROOM_FRAME_SAMPLES; at++) {
      var pair = bytes[from + ROOM_FRAME_HEADER + (at >> 1)];
      adpcmStep(state, at & 1 ? pair >> 4 : pair & 15);
      samples[at] = state.value / 32768;
    }
    return {
      speaker: String.fromCharCode.apply(null, bytes.subarray(1, from)),
      seq: view.getUint16(2),
      first: (bytes[from + 1] & ROOM_FRAME_FIRST) !== 0,
      samples: samples
    };
  }
