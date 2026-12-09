// == agentFlowRuntime.js | planets (assembled per manifest.json; see COMPONENTS.md) ==
  // Planet models for the MCP servers an agent has loaded (docs/agent-flow/mcp-planets.md).
  // Every body of the solar system except the Earth (the city stands on it),
  // plus the Moon: eight procedural models, no image assets. Each surface is
  // painted once into an equirectangular canvas from 3-D value noise sampled
  // ON the sphere, so the texture has no seam at the date line and no pinch at
  // the poles; a seeded generator makes every body look the same on every run.

  // Assignment order for servers: the most recognisable bodies first.
  var PLANET_BODIES = ['jupiter', 'saturn', 'mars', 'neptune', 'venus', 'uranus', 'mercury', 'moon'];

  // size: radius relative to the planet slot; tilt: axial tilt in degrees;
  // spinMs: one turn (eased real periods, the giants turn fastest).
  var PLANET_SPECS = {
    mercury: { label: 'Mercury', size: 0.62, tilt: 0, spinMs: 90000 },
    venus: { label: 'Venus', size: 0.82, tilt: 177, spinMs: 110000, atmosphere: '#fde7b0' },
    mars: { label: 'Mars', size: 0.72, tilt: 25, spinMs: 50000 },
    jupiter: { label: 'Jupiter', size: 1, tilt: 3, spinMs: 30000 },
    saturn: { label: 'Saturn', size: 0.86, tilt: 27, spinMs: 32000, ring: { inner: 1.24, outer: 2.25 } },
    uranus: { label: 'Uranus', size: 0.8, tilt: 98, spinMs: 42000, atmosphere: '#b9f3f2', ring: { inner: 1.55, outer: 2.0, faint: true } },
    neptune: { label: 'Neptune', size: 0.8, tilt: 28, spinMs: 40000, atmosphere: '#7aa8ff' },
    moon: { label: 'Moon', size: 0.56, tilt: 7, spinMs: 120000 }
  };

  var PLANET_TEXTURE = { width: 512, height: 256 };
  // Painted surfaces, shared by every planet of the same body and variant.
  var planetTextureCache = {};

  function planetRandom(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6d2b79f5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 3-D value noise with smooth interpolation, values in 0..1. */
  function makeNoise3(seed) {
    var random = planetRandom(seed);
    var perm = new Uint8Array(512);
    var values = new Float32Array(256);
    for (var i = 0; i < 256; i += 1) { perm[i] = i; values[i] = random(); }
    for (var j = 255; j > 0; j -= 1) {
      var k = Math.floor(random() * (j + 1));
      var swap = perm[j]; perm[j] = perm[k]; perm[k] = swap;
    }
    for (var m = 0; m < 256; m += 1) { perm[m + 256] = perm[m]; }
    function lattice(x, y, z) { return values[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]]; }
    function smooth(t) { return t * t * (3 - 2 * t); }
    function lerp(a, b, t) { return a + (b - a) * t; }
    return function (x, y, z) {
      var xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
      var u = smooth(x - xi), w = smooth(y - yi), s = smooth(z - zi);
      return lerp(
        lerp(lerp(lattice(xi, yi, zi), lattice(xi + 1, yi, zi), u), lerp(lattice(xi, yi + 1, zi), lattice(xi + 1, yi + 1, zi), u), w),
        lerp(lerp(lattice(xi, yi, zi + 1), lattice(xi + 1, yi, zi + 1), u), lerp(lattice(xi, yi + 1, zi + 1), lattice(xi + 1, yi + 1, zi + 1), u), w),
        s
      );
    };
  }

  function fbm3(noise, x, y, z, octaves) {
    var sum = 0, amplitude = 0.5, frequency = 1, norm = 0;
    for (var i = 0; i < octaves; i += 1) {
      sum += amplitude * noise(x * frequency, y * frequency, z * frequency);
      norm += amplitude;
      amplitude *= 0.5;
      frequency *= 2.03;
    }
    return sum / norm;
  }

  function hexRgb(hex) {
    var n = parseInt(String(hex).replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixRgb(a, b, t) {
    var k = Math.max(0, Math.min(1, t));
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  }

  /** A colour from a ramp of hex stops, t in 0..1. */
  function rampRgb(stops, t) {
    var k = Math.max(0, Math.min(1, t)) * (stops.length - 1);
    var index = Math.min(stops.length - 2, Math.floor(k));
    return mixRgb(hexRgb(stops[index]), hexRgb(stops[index + 1]), k - index);
  }

  /**
   * Craters as a list of { x, y, z (unit centre), r (angular radius), rays };
   * shade() darkens the floor, lifts the rim and paints the ejecta rays.
   */
  function makeCraters(random, count, minR, maxR, rayChance) {
    var list = [];
    for (var i = 0; i < count; i += 1) {
      var zz = random() * 2 - 1, phi = random() * Math.PI * 2, rr = Math.sqrt(1 - zz * zz);
      var size = minR + Math.pow(random(), 2.6) * (maxR - minR);
      list.push({ x: rr * Math.cos(phi), y: zz, z: rr * Math.sin(phi), r: size, cos: Math.cos(size), rays: random() < rayChance ? size * 5 : 0, seed: random() * 100 });
    }
    return list;
  }

  /** Brightness factor of the craters at a point of the unit sphere. */
  function craterShade(craters, x, y, z) {
    var factor = 1;
    for (var i = 0; i < craters.length; i += 1) {
      var c = craters[i];
      var dot = x * c.x + y * c.y + z * c.z;
      if (c.rays) {
        // Bright ejecta rays fading out with distance from the crater.
        var reach = Math.cos(c.rays);
        if (dot > reach && dot < c.cos) {
          var along = (dot - reach) / (c.cos - reach);
          var east = Math.atan2(z * c.x - x * c.z, y - c.y * dot);
          var ray = Math.pow(0.5 + 0.5 * Math.sin(east * 7 + c.seed) * Math.sin(east * 3 + c.seed * 2), 3);
          factor *= 1 + ray * along * along * 0.45;
        }
      }
      if (dot < Math.cos(c.r * 1.4)) { continue; }
      var d = Math.acos(Math.min(1, dot)) / c.r;
      // A soft bowl, darker towards the middle, and a raised bright rim.
      if (d < 1) { factor *= 0.8 + 0.2 * d * d; }
      factor *= 1 + 0.16 * Math.exp(-((d - 1) / 0.14) * ((d - 1) / 0.14));
    }
    return factor;
  }

  /** Paints one body: returns its canvas (and the ring canvas for Saturn and Uranus). */
  function paintPlanet(body, variant) {
    var doc = root.document;
    var W = PLANET_TEXTURE.width, H = PLANET_TEXTURE.height;
    var canvas = doc.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var context = canvas.getContext('2d');
    var image = context.createImageData(W, H);
    var data = image.data;
    var seed = PLANET_BODIES.indexOf(body) * 7919 + 101 + (variant || 0) * 104729;
    var noise = makeNoise3(seed);
    var noiseB = makeNoise3(seed + 17);
    var random = planetRandom(seed + 3);
    var craters = body === 'mercury' ? makeCraters(random, 260, 0.012, 0.16, 0)
      : body === 'moon' ? makeCraters(random, 90, 0.012, 0.13, 0) : null;
    if (body === 'moon') {
      // Tycho: the big rayed crater of the southern highlands.
      craters.push({ x: 0.33, y: -0.6, z: -0.73, r: 0.05, cos: Math.cos(0.05), rays: 0.8, seed: 3 });
    }
    // Storms as { lat, lon (radians), a, b (angular half-axes), colour }.
    var spots = [];
    if (body === 'jupiter') { spots.push({ lat: -0.39, lon: -2.2, a: 0.3, b: 0.13, rgb: hexRgb('#c1502e') }); }
    if (body === 'neptune') { spots.push({ lat: -0.36, lon: -2.1, a: 0.24, b: 0.12, rgb: hexRgb('#14245e') }); }

    for (var py = 0; py < H; py += 1) {
      var lat = (0.5 - (py + 0.5) / H) * Math.PI;
      var cosLat = Math.cos(lat), y = Math.sin(lat);
      for (var px = 0; px < W; px += 1) {
        var lon = ((px + 0.5) / W) * Math.PI * 2 - Math.PI;
        var x = cosLat * Math.cos(lon), z = cosLat * Math.sin(lon);
        var rgb;
        if (body === 'mercury') {
          var m = fbm3(noise, x * 3 + 5, y * 3, z * 3, 5);
          var plains = fbm3(noiseB, x * 1.4, y * 1.4, z * 1.4, 3);
          rgb = rampRgb(['#3e3833', '#6a6159', '#8f857a', '#b0a697'], m * 1.15 - 0.05);
          if (plains > 0.58) { rgb = mixRgb(rgb, hexRgb('#7c7a76'), Math.min(0.6, (plains - 0.58) * 4)); }
          var mf = craterShade(craters, x, y, z);
          rgb = [rgb[0] * mf, rgb[1] * mf, rgb[2] * mf];
        } else if (body === 'moon') {
          // Maria: broad dark basalt plains, mostly on one hemisphere.
          var basin = fbm3(noiseB, x * 1.5 + 2, y * 1.5, z * 1.5, 4) - 0.22 * z + 0.08 * y;
          var mare = Math.max(0, Math.min(1, (basin - 0.6) * 6));
          var grit = fbm3(noise, x * 6, y * 6, z * 6, 4);
          rgb = mixRgb(rampRgb(['#9a978f', '#c2bfb7', '#dedbd3'], grit), rampRgb(['#4c4b49', '#6b6964'], grit), mare);
          var f = craterShade(craters, x, y, z);
          rgb = [rgb[0] * f, rgb[1] * f, rgb[2] * f];
        } else if (body === 'venus') {
          // Thick sulphuric cloud deck in swept, slightly sheared bands.
          var sweep = fbm3(noise, x * 2 + y * 1.5, y * 5, z * 2 - y, 5);
          var swirl = fbm3(noiseB, x * 4, y * 4 + sweep * 2, z * 4, 4);
          rgb = rampRgb(['#b88a4a', '#d9b47a', '#ecd5a3', '#f8ecd0'], 0.25 + sweep * 0.55 + (swirl - 0.5) * 0.35);
        } else if (body === 'mars') {
          var terrain = fbm3(noise, x * 2.4, y * 2.4, z * 2.4, 6);
          var dark = fbm3(noiseB, x * 1.8 + 7, y * 1.8, z * 1.8, 4);
          rgb = rampRgb(['#6e2e1a', '#a4462a', '#c4643a', '#dd8d5b'], terrain * 1.1 - 0.05);
          if (dark > 0.56) { rgb = mixRgb(rgb, hexRgb('#4a2418'), Math.min(1, (dark - 0.56) * 4)); }
          // Valles Marineris: a long dark gash just south of the equator.
          var canyon = Math.abs(lat + 0.14 + 0.05 * Math.sin(lon * 3)) < 0.022 && lon > -1.4 && lon < -0.2;
          if (canyon) { rgb = mixRgb(rgb, hexRgb('#3d1c12'), 0.7); }
          // Polar ice caps with a ragged noisy edge.
          var capEdge = 1.22 + (fbm3(noiseB, x * 5, y * 5, z * 5, 3) - 0.5) * 0.25;
          if (Math.abs(lat) > capEdge) { rgb = mixRgb(rgb, hexRgb('#f4f1ec'), Math.min(1, (Math.abs(lat) - capEdge) * 12)); }
        } else if (body === 'jupiter') {
          // Zones (light) and belts (dark) with turbulent edges.
          var wobble = (fbm3(noise, x * 3, y * 3, z * 3, 5) - 0.5) * 0.35;
          var bl = lat + wobble * 0.16;
          var band = 0.5 + 0.3 * Math.sin(bl * 12.5) + 0.15 * Math.sin(bl * 27 + 1.3) + 0.08 * Math.sin(bl * 51 + 0.4);
          var fine = fbm3(noiseB, x * 2, y * 40, z * 2, 3);
          rgb = rampRgb(['#8c5a3c', '#b98a63', '#dcc3a1', '#f2e8da'], band * 0.75 + fine * 0.3);
          if (Math.abs(lat) > 1.1) { rgb = mixRgb(rgb, hexRgb('#8a7f78'), (Math.abs(lat) - 1.1) * 1.6); }
        } else if (body === 'saturn') {
          var swell = (fbm3(noise, x * 2, y * 2, z * 2, 4) - 0.5) * 0.15;
          var stripes = Math.sin((lat + swell * 0.2) * 22) * 0.5 + 0.5;
          var softer = fbm3(noiseB, x * 1.5, y * 30, z * 1.5, 3);
          rgb = rampRgb(['#b08d57', '#d2b47e', '#e8d4a6', '#f4e8c8'], 0.35 + stripes * 0.35 + softer * 0.3);
          // The hexagon-ish north polar cap, darker and bluish-grey.
          if (lat > 1.2) { rgb = mixRgb(rgb, hexRgb('#8a8e8f'), (lat - 1.2) * 2.5); }
        } else if (body === 'uranus') {
          var haze = fbm3(noise, x * 2, y * 6, z * 2, 3);
          rgb = rampRgb(['#8fd5da', '#a9e3e4', '#c3eeee'], 0.3 + haze * 0.4 + Math.abs(lat) * 0.18);
        } else {
          // Neptune: deep blue, faint banding, high white cirrus streaks.
          var depth = fbm3(noise, x * 2.5, y * 7, z * 2.5, 4);
          rgb = rampRgb(['#1b3a99', '#2f5bd3', '#4d7ee8', '#6f9cf2'], depth * 0.9 + (Math.sin(lat * 9) * 0.08));
          var cirrus = fbm3(noiseB, x * 3, y * 26, z * 3, 3);
          if (cirrus > 0.7) { rgb = mixRgb(rgb, hexRgb('#f1f6ff'), Math.min(0.8, (cirrus - 0.7) * 5)); }
        }
        for (var s = 0; s < spots.length; s += 1) {
          var spot = spots[s];
          var dLon = Math.atan2(Math.sin(lon - spot.lon), Math.cos(lon - spot.lon));
          var e = (dLon / spot.a) * (dLon / spot.a) + ((lat - spot.lat) / spot.b) * ((lat - spot.lat) / spot.b);
          if (e < 1.6) {
            // Oval storm: a swirled core and a pale collar fading into the bands.
            var swirlRing = 0.5 + 0.5 * Math.sin(e * 8 + Math.atan2(lat - spot.lat, dLon) * 2);
            var core = mixRgb(spot.rgb, [255, 236, 220], 0.1 * swirlRing + Math.max(0, e - 0.7) * 0.5);
            var weight = e < 0.8 ? 0.92 : 0.92 * (1 - (e - 0.8) / 0.8);
            rgb = mixRgb(rgb, core, weight * weight * (3 - 2 * weight) / 0.92);
          }
        }
        var o = (py * W + px) * 4;
        data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return { surface: canvas, ring: PLANET_SPECS[body].ring ? paintRing(body, random) : null };
  }

  /** A ring's radial profile as a 1-pixel-high strip: x is inner (0) to outer edge. */
  function paintRing(body, random) {
    var doc = root.document;
    var canvas = doc.createElement('canvas');
    canvas.width = 512; canvas.height = 4;
    var context = canvas.getContext('2d');
    var image = context.createImageData(512, 4);
    for (var px = 0; px < 512; px += 1) {
      var t = px / 511;
      var rgb, alpha;
      if (body === 'saturn') {
        // C ring (faint), B ring (bright), Cassini division, A ring, Encke gap.
        var grain = 0.85 + random() * 0.3;
        if (t < 0.2) { rgb = hexRgb('#8f826c'); alpha = 0.25 + t * 1.2; } else if (t < 0.56) { rgb = hexRgb('#e6d2a8'); alpha = 0.92; } else if (t < 0.61) { rgb = hexRgb('#3b352c'); alpha = 0.12; } else if (t < 0.93) { rgb = hexRgb('#cdb68b'); alpha = (t > 0.85 && t < 0.865) ? 0.15 : 0.75; } else { rgb = hexRgb('#a8987a'); alpha = 0.4 * (1 - (t - 0.93) / 0.07); }
        rgb = [rgb[0] * grain, rgb[1] * grain, rgb[2] * grain];
        alpha *= grain;
      } else {
        // Uranus: a few thin dark rings, the epsilon ring outermost and widest.
        var lines = [0.08, 0.2, 0.33, 0.45, 0.6, 0.93];
        alpha = 0;
        lines.forEach(function (at, i) {
          var width = i === lines.length - 1 ? 0.035 : 0.012;
          if (Math.abs(t - at) < width) { alpha = i === lines.length - 1 ? 0.75 : 0.45; }
        });
        rgb = hexRgb('#c9d6dc');
      }
      for (var row = 0; row < 4; row += 1) {
        var o = (row * 512 + px) * 4;
        image.data[o] = rgb[0]; image.data[o + 1] = rgb[1]; image.data[o + 2] = rgb[2]; image.data[o + 3] = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
      }
    }
    context.putImageData(image, 0, 0);
    return canvas;
  }

  function planetTextures(body, variant) {
    var key = body + ':' + (variant || 0);
    if (!planetTextureCache[key]) {
      var T = three();
      var painted = paintPlanet(body, variant);
      var surface = new T.CanvasTexture(painted.surface);
      surface.colorSpace = T.SRGBColorSpace || surface.colorSpace;
      surface.anisotropy = 4;
      var ring = null;
      if (painted.ring) {
        ring = new T.CanvasTexture(painted.ring);
        ring.colorSpace = T.SRGBColorSpace || ring.colorSpace;
      }
      planetTextureCache[key] = { surface: surface, ring: ring };
    }
    return planetTextureCache[key];
  }

  /**
   * A ring in the planet's equatorial plane whose texture runs radially: the
   * ring geometry's UVs are planar, so they are rewritten to (radius, 0.5).
   */
  function buildPlanetRing(v, spec, radius, texture) {
    var T = three();
    var inner = radius * spec.ring.inner, outer = radius * spec.ring.outer;
    var geometry = track(v, new T.RingGeometry(inner, outer, 96, 1));
    var position = geometry.attributes.position, uv = geometry.attributes.uv;
    for (var i = 0; i < position.count; i += 1) {
      var r = Math.hypot(position.getX(i), position.getY(i));
      uv.setXY(i, (r - inner) / (outer - inner), 0.5);
    }
    var material = track(v, new T.MeshStandardMaterial({
      map: texture, transparent: true, side: T.DoubleSide, depthWrite: false, roughness: 0.9, metalness: 0,
      emissive: '#ffffff', emissiveMap: texture, emissiveIntensity: spec.ring.faint ? 0.25 : 0.18
    }));
    var ring = new T.Mesh(geometry, material);
    ring.rotation.x = -Math.PI / 2;
    ring.name = 'agentFlowPlanetRing';
    return ring;
  }

  /**
   * One planet: { group, body, radius, tick(timeMs) }. `slotRadius` is the
   * radius of the largest body (Jupiter); the others scale by their spec.
   * `variant` > 0 (a ninth server and on) repaints the body with another seed
   * and a shifted hue, so two servers never share one look.
   */
  function buildPlanet(v, body, slotRadius, variant) {
    var T = three();
    var spec = PLANET_SPECS[body] || PLANET_SPECS.moon;
    var radius = slotRadius * spec.size;
    var textures = planetTextures(body, variant);
    var group = new T.Group();
    group.name = 'agentFlowPlanet-' + body;
    var axis = new T.Group();
    axis.rotation.z = -(spec.tilt * Math.PI) / 180;
    var globeMaterial = track(v, new T.MeshStandardMaterial({
      map: textures.surface, roughness: 0.95, metalness: 0,
      // A little self-light so the night side still reads against the sky.
      emissive: '#ffffff', emissiveMap: textures.surface, emissiveIntensity: 0.22
    }));
    if (variant) { globeMaterial.color.setHSL(((variant * 0.27) % 1), 0.35, 0.75); }
    var globe = new T.Mesh(track(v, new T.SphereGeometry(radius, 48, 32)), globeMaterial);
    globe.name = 'agentFlowPlanetGlobe';
    axis.add(globe);
    if (spec.atmosphere) {
      // A thin limb of atmosphere: a slightly larger shell that only shows
      // where the view grazes it (fresnel), added on top of the sky.
      var air = new T.Mesh(track(v, new T.SphereGeometry(radius * 1.035, 40, 24)), track(v, new T.ShaderMaterial({
        uniforms: { tint: { value: new T.Color(spec.atmosphere) } },
        vertexShader: 'varying vec3 vN; varying vec3 vV; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-p.xyz); gl_Position = projectionMatrix * p; }',
        fragmentShader: 'uniform vec3 tint; varying vec3 vN; varying vec3 vV; void main() { float rim = 1.0 - abs(dot(vN, vV)); float a = pow(rim, 3.0) * smoothstep(1.0, 0.9, rim); gl_FragColor = vec4(tint * 1.6, a); }',
        transparent: true, depthWrite: false, side: T.FrontSide, blending: T.AdditiveBlending
      })));
      air.name = 'agentFlowPlanetAtmosphere';
      axis.add(air);
    }
    if (spec.ring && textures.ring) { axis.add(buildPlanetRing(v, spec, radius, textures.ring)); }
    group.add(axis);
    var spinMs = spec.spinMs;
    return {
      group: group,
      body: body,
      radius: radius,
      reach: radius * (spec.ring ? spec.ring.outer : 1),
      tick: function (timeMs) { globe.rotation.y = state.motion ? (timeMs / spinMs) * Math.PI * 2 : 0.6; }
    };
  }

  /** The body and variant of the n-th server (0-based): eight bodies, then repaints. */
  function planetForIndex(index) {
    var n = Math.max(0, Math.floor(Number(index) || 0));
    return { body: PLANET_BODIES[n % PLANET_BODIES.length], variant: Math.floor(n / PLANET_BODIES.length) };
  }
