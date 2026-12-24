// == agentFlowRuntime.js | webmDuration (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- pure: a WebM's duration ----------------------------------------------
  //
  // MediaRecorder writes a live WebM: its Segment Info has no Duration, so a
  // player shows no length and some cannot seek. withWebmDuration() adds the
  // Duration element the recorder could not know (the bytes are otherwise
  // untouched); anything it does not recognise comes back unchanged.

  var EBML = { header: 0x1A45DFA3, segment: 0x18538067, info: 0x1549A966, cluster: 0x1F43B675, timecodeScale: 0x2AD7B1, duration: 0x4489 };

  function ebmlElement(bytes, pos) {
    var first = bytes[pos];
    var idLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0;
    if (!idLength || pos + idLength >= bytes.length) { return null; }
    var id = 0;
    for (var i = 0; i < idLength; i += 1) { id = id * 256 + bytes[pos + i]; }
    var at = pos + idLength;
    var lead = bytes[at];
    if (!lead) { return null; }
    var sizeLength = 1;
    var mask = 0x80;
    while (!(lead & mask)) { sizeLength += 1; mask >>= 1; }
    if (at + sizeLength > bytes.length) { return null; }
    var size = lead & (mask - 1);
    var unknown = size === mask - 1;
    for (var k = 1; k < sizeLength; k += 1) {
      size = size * 256 + bytes[at + k];
      if (bytes[at + k] !== 0xff) { unknown = false; }
    }
    var dataStart = at + sizeLength;
    return { id: id, start: pos, idLength: idLength, sizeLength: sizeLength, dataStart: dataStart, size: size, unknown: unknown, end: dataStart + size };
  }

  /** `value` as an EBML size of `length` bytes, null when it does not fit. */
  function ebmlSizeBytes(value, length) {
    if (value >= Math.pow(2, 7 * length) - 1) { return null; }
    var out = new Uint8Array(length);
    var rest = value;
    for (var i = length - 1; i >= 0; i -= 1) { out[i] = rest % 256; rest = Math.floor(rest / 256); }
    out[0] |= 0x80 >> (length - 1);
    return out;
  }

  function webmInfoWithDuration(bytes, segment, info, durationMs) {
    var scale = 1000000;
    var existing = null;
    for (var pos = info.dataStart; pos < info.end;) {
      var child = ebmlElement(bytes, pos);
      if (!child || child.unknown || child.end > info.end) { return bytes; }
      if (child.id === EBML.timecodeScale && child.size > 0 && child.size <= 6) {
        var value = 0;
        for (var i = 0; i < child.size; i += 1) { value = value * 256 + bytes[child.dataStart + i]; }
        if (value > 0) { scale = value; }
      }
      if (child.id === EBML.duration) { existing = child; }
      pos = child.end;
    }
    var duration = durationMs * 1e6 / scale;
    var out;
    if (existing) {
      if (existing.size !== 8 && existing.size !== 4) { return bytes; }
      out = bytes.slice();
      var view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      if (existing.size === 8) { view.setFloat64(existing.dataStart, duration); } else { view.setFloat32(existing.dataStart, duration); }
      return out;
    }
    // Duration (0x4489), 8 bytes, a float64: 11 bytes at the end of Info.
    var element = new Uint8Array(11);
    element[0] = 0x44; element[1] = 0x89; element[2] = 0x88;
    new DataView(element.buffer).setFloat64(3, duration);
    var infoSize = ebmlSizeBytes(info.size + element.length, info.sizeLength);
    var segmentSize = segment.unknown ? null : ebmlSizeBytes(segment.size + element.length, segment.sizeLength);
    if (!infoSize || (!segment.unknown && !segmentSize)) { return bytes; }
    out = new Uint8Array(bytes.length + element.length);
    out.set(bytes.subarray(0, info.end), 0);
    out.set(infoSize, info.start + info.idLength);
    if (segmentSize) { out.set(segmentSize, segment.start + segment.idLength); }
    out.set(element, info.end);
    out.set(bytes.subarray(info.end), info.end + element.length);
    return out;
  }

  /** The WebM `bytes` (a Uint8Array) with its Duration set to `durationMs`; unchanged when it cannot tell. */
  function withWebmDuration(bytes, durationMs) {
    if (!bytes || typeof bytes.length !== 'number' || !(Number(durationMs) > 0)) { return bytes; }
    var header = ebmlElement(bytes, 0);
    if (!header || header.id !== EBML.header || header.unknown) { return bytes; }
    var segment = ebmlElement(bytes, header.end);
    if (!segment || segment.id !== EBML.segment) { return bytes; }
    var end = segment.unknown ? bytes.length : Math.min(bytes.length, segment.end);
    for (var pos = segment.dataStart; pos < end;) {
      var child = ebmlElement(bytes, pos);
      if (!child || child.unknown || child.id === EBML.cluster) { return bytes; }
      if (child.id === EBML.info) { return child.end <= bytes.length ? webmInfoWithDuration(bytes, segment, child, Number(durationMs)) : bytes; }
      pos = child.end;
    }
    return bytes;
  }

  /** "12.3 MB", "820 KB": the size in the saved notice. */
  function formatBytes(bytes) {
    var value = Math.max(0, Number(bytes) || 0);
    if (value >= 1024 * 1024) { return (value / (1024 * 1024)).toFixed(value >= 100 * 1024 * 1024 ? 0 : 1) + ' MB'; }
    return Math.max(1, Math.round(value / 1024)) + ' KB';
  }
