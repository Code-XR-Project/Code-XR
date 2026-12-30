// == codexrCityRuntime.js | cityColors (assembled per manifest.json; see COMPONENTS.md) ==
  // Hex colours, mixed and put on a ramp.

  // Parsed once per distinct hex: the scene mixes the same few colours every
  // frame, and parsing allocated on each call (#475). Callers only read it.
  var RGB_CACHE = new Map();
  var RGB_CACHE_CAP = 1024;

  function hexToRgb(hex) {
    var cached = RGB_CACHE.get(hex);
    if (cached) { return cached; }
    var rgb = parseHex(hex);
    if (RGB_CACHE.size >= RGB_CACHE_CAP) { RGB_CACHE.clear(); }
    RGB_CACHE.set(hex, rgb);
    return rgb;
  }

  function parseHex(hex) {
    var value = String(hex || '').replace('#', '');
    if (value.length === 3) { value = value.split('').map(function (c) { return c + c; }).join(''); }
    var parsed = parseInt(value, 16);
    if (!Number.isFinite(parsed) || value.length !== 6) { return { r: 0, g: 0, b: 0 }; }
    return { r: (parsed >> 16) & 255, g: (parsed >> 8) & 255, b: parsed & 255 };
  }

  var HEX_BYTE = [];
  for (var byteValue = 0; byteValue < 256; byteValue += 1) { HEX_BYTE.push(byteValue.toString(16).padStart(2, '0')); }

  function hexByte(part) { return HEX_BYTE[Math.max(0, Math.min(255, Math.round(part)))]; }

  /** Linear mix of two hexes, t = 0 gives a, t = 1 gives b. */
  function mixHex(a, b, t) {
    var from = hexToRgb(a);
    var to = hexToRgb(b);
    var k = Math.max(0, Math.min(1, Number(t) || 0));
    return '#' + hexByte(from.r + (to.r - from.r) * k) + hexByte(from.g + (to.g - from.g) * k) + hexByte(from.b + (to.b - from.b) * k);
  }

  function rampColor(stops, t) {
    if (!stops.length) { return '#ffffff'; }
    if (stops.length === 1) { return stops[0]; }
    var k = Math.max(0, Math.min(1, Number(t) || 0)) * (stops.length - 1);
    var index = Math.min(stops.length - 2, Math.floor(k));
    return mixHex(stops[index], stops[index + 1], k - index);
  }
