// == codexrCityRuntime.js | cityFacades (assembled per manifest.json; see COMPONENTS.md) ==
  // The look of the buildings (docs/agent-flow/buildings.md): windows, ledges,
  // rooms behind the glass and the plan of each tower. Everything is computed
  // in the shader from the size of the instance, so there are no textures to
  // load, a window has the same size on every building, and the city keeps
  // drawing with one InstancedMesh per layer.
  //
  // The geometry is a box whose walls are cut in four strips a side. The
  // vertex shader bends that box into the building's plan (square, round or
  // with cut corners); on the CPU it stays the box, which is what the
  // raycaster picks: the whole footprint answers to the pointer.
  //
  // Per instance, `codexrFacade` = (seed + floor, style + 8 * plan, 1 ground + 2 top + 4 dark floor, light).
  // `light` is the share of windows lit: it tells where the agent has been.

  var FACADE_STRIPS = 4;
  var FACADE_CUT = 0.3;
  var FACADE_STYLES = { masonry: 0, ribbon: 1, curtain: 2, piers: 3, grid: 4 };
  var FACADE_PLANS = { square: 0, round: 1, cut: 2 };
  // How the upper floors step in: [from this share of the floors, plan scale].
  var FACADE_PROFILES = {
    straight: [],
    stepped: [[0.55, 0.84], [0.82, 0.66]],
    podium: [[0.2, 0.8]],
    crown: [[0.85, 0.74]]
  };
  // Below this footprint or height a building is a plain house: no steps, no round plan.
  var FACADE_TOWER_MIN = { side: 0.07, height: 0.12, floors: 5 };
  // Share of lit windows: nobody has been here, the agent has, the agent is here now.
  var FACADE_LIGHT = { rest: 0.06, touched: 0.45, now: 0.92 };

  /** A stable number in [0, 1) for a text (FNV-1a): the same file always looks the same. */
  function facadeHash(value) {
    var text = String(value || '');
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i += 1) { hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193); }
    // One more mix: names that differ in the last letter must not end up side by side.
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
  }

  function pickFrom(list, t) { return list[Math.min(list.length - 1, Math.floor(t * list.length))]; }

  /**
   * How one file's building looks: { seed, style, plan, profile }. It says
   * nothing about the code. Most of a folder shares the folder's style, so a
   * district reads as a neighbourhood; a few buildings go their own way.
   */
  function buildingLook(file) {
    var path = String(file?.path || file?.name || '');
    var seed = facadeHash(path);
    var own = facadeHash(path + '#look');
    var folder = facadeHash(path.slice(0, Math.max(0, path.lastIndexOf('/'))) + '#folder');
    var style = pickFrom(Object.keys(FACADE_STYLES), own < 0.6 ? folder : facadeHash(path + '#style'));
    var tower = Math.min(file?.w || 0, file?.d || 0) >= FACADE_TOWER_MIN.side && (file?.h || 0) >= FACADE_TOWER_MIN.height;
    var plan = 'square';
    if (tower && style !== 'masonry') { plan = pickFrom(['square', 'square', 'square', 'square', 'cut', 'round'], facadeHash(path + '#plan')); }
    var steps = tower && (file?.floors?.length || 0) >= FACADE_TOWER_MIN.floors;
    var profile = steps ? pickFrom(['straight', 'straight', 'stepped', 'podium', 'crown'], facadeHash(path + '#profile')) : 'straight';
    return { seed: seed, style: style, plan: plan, profile: profile };
  }

  /** The plan scale of floor `index` of `count`: 1 at street level, less where the tower steps in. */
  function floorPlanScale(look, index, count) {
    var share = count > 1 ? index / count : 0;
    return (FACADE_PROFILES[look?.profile] || []).reduce(function (scale, step) { return share >= step[0] ? step[1] : scale; }, 1);
  }

  /**
   * What the shader has to know about the floor `rank` places above the
   * street: 1 for street level, 4 for the dark one of each pair. Its glass is
   * darker too, or the windows would hide the two tones: a tall function has
   * several rows of windows, so a row is not a function and a tone is.
   */
  function floorEdges(rank) { return (rank === 0 ? 1 : 0) + 4 * (rank % 2); }

  /** The share of lit windows for a floor (or a whole building) with those touches. */
  function facadeLight(touches, now) {
    if (now) { return FACADE_LIGHT.now; }
    return (touches?.reads > 0 || touches?.writes > 0) ? FACADE_LIGHT.touched : FACADE_LIGHT.rest;
  }

  /**
   * The light of one floor: its own touches when the session knows which
   * functions were touched, else the building's (a step can name only the file).
   */
  function floorLight(fileState, floor, lit, buildingLight) {
    if (lit) { return FACADE_LIGHT.now; }
    var floors = fileState?.floors || [];
    var known = floors.some(function (entry) { return entry.reads > 0 || entry.writes > 0; });
    return known ? facadeLight(floors[floor], false) : buildingLight;
  }

  var WALL_SIDES = [[0, 1], [1, 0], [0, -1], [-1, 0]];

  /**
   * The unit building: x and z in [-0.5, 0.5], y in [0, 1]. `codexrWall` =
   * (place along the side from -1 to 1, side 0-3, 0 wall / 1 roof / 2 underside).
   * `strips` cuts each side (1 is a plain box, enough for a square plan);
   * `open` leaves only the walls (the parapet).
   */
  function facadeGeometry(T, strips, open) {
    var positions = [];
    var walls = [];
    var indices = [];
    function point(side, strip, y, face) {
      var n = WALL_SIDES[side];
      var t = -1 + 2 * strip / strips;
      positions.push(0.5 * (n[0] + n[1] * t), y, 0.5 * (n[1] - n[0] * t));
      walls.push(t, side, face);
      return positions.length / 3 - 1;
    }
    WALL_SIDES.forEach(function (unused, side) {
      // Two rows of points a side, shared by its strips.
      for (var s = 0; s <= strips; s += 1) {
        var foot = point(side, s, 0, 0);
        point(side, s, 1, 0);
        if (s < strips) { indices.push(foot, foot + 2, foot + 3, foot, foot + 3, foot + 1); }
      }
    });
    (open ? [] : [1, 2]).forEach(function (face) {
      var ring = [];
      WALL_SIDES.forEach(function (unused, side) {
        for (var s = 0; s < strips; s += 1) { ring.push(point(side, s, face === 1 ? 1 : 0, face)); }
      });
      for (var k = 1; k < ring.length - 1; k += 1) {
        if (face === 1) { indices.push(ring[0], ring[k], ring[k + 1]); } else { indices.push(ring[0], ring[k + 1], ring[k]); }
      }
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('codexrWall', new T.Float32BufferAttribute(walls, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  /** Adds the per-building attribute to a facade geometry and returns it. */
  function facadeAttribute(T, geometry, count) {
    var attribute = new T.InstancedBufferAttribute(new Float32Array(Math.max(1, count) * 4), 4);
    attribute.setUsage?.(T.DynamicDrawUsage);
    geometry.setAttribute('codexrFacade', attribute);
    return attribute;
  }

  /**
   * Adds the data of the 'metrics' variant: per building, how many windows it
   * has (-1 leaves the look's own) and how much it glows (0 is not at all).
   */
  function metricsAttribute(T, geometry, values) {
    var attribute = new T.InstancedBufferAttribute(new Float32Array(Math.max(1, values.length) * 2), 2);
    values.forEach(function (value, index) { attribute.setXY(index, value.windows, value.glow); });
    geometry.setAttribute('codexrData', attribute);
    return attribute;
  }

  function facadeCode(look) { return FACADE_STYLES[look.style] + 8 * FACADE_PLANS[look.plan]; }

  /** Writes one instance's look; returns true when it changed. */
  function writeFacade(attribute, slot, look, floor, edges, light) {
    var array = attribute.array;
    var at = slot * 4;
    var code = facadeCode(look);
    var seed = floor + look.seed;
    if (array[at + 1] === code && array[at + 2] === edges && Math.abs(array[at + 3] - light) < 1e-4 && Math.abs(array[at] - seed) < 1e-4) { return false; }
    array[at] = seed;
    array[at + 1] = code;
    array[at + 2] = edges;
    array[at + 3] = light;
    attribute.needsUpdate = true;
    return true;
  }

  function setFacadeLight(attribute, slot, light) {
    var at = slot * 4 + 3;
    if (Math.abs(attribute.array[at] - light) < 1e-4) { return; }
    attribute.array[at] = light;
    attribute.needsUpdate = true;
  }

  // Bends the box into the building's plan. Shared by the walls and the parapet.
  var FACADE_PLAN_GLSL = [
    'attribute vec4 codexrFacade;',
    'attribute vec3 codexrWall;',
    'vec2 codexrSide() {',
    '  if (codexrWall.y < 0.5) { return vec2(0.0, 1.0); }',
    '  if (codexrWall.y < 1.5) { return vec2(1.0, 0.0); }',
    '  if (codexrWall.y < 2.5) { return vec2(0.0, -1.0); }',
    '  return vec2(-1.0, 0.0);',
    '}',
    'vec2 codexrPlan(vec2 box, float plan) {',
    '  vec2 n = codexrSide();',
    '  vec2 along = vec2(n.y, -n.x);',
    '  float t = codexrWall.x;',
    '  if (plan > 1.5) {',
    '    float cut = ' + FACADE_CUT.toFixed(2) + ';',
    '    if (abs(t) > 0.75) { return 0.5 * (1.0 - 0.5 * cut) * (n + along * sign(t)); }',
    '    return 0.5 * (n + along * sign(t) * (abs(t) > 0.25 ? 1.0 - cut : 0.0));',
    '  }',
    '  if (plan > 0.5) { return 0.5 * (n * cos(t * 0.7853982) + along * sin(t * 0.7853982)); }',
    '  return box;',
    '}'
  ].join('\n');

  // What the fragment shader needs, all in metres of the city.
  var FACADE_VERTEX_GLSL = [
    '  float cxPlan = floor(codexrFacade.y / 8.0 + 0.01);',
    '  vec3 cxScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));',
    '  transformed.xz = codexrPlan(transformed.xz, cxPlan);',
    '  float cxOdd = mod(codexrWall.y, 2.0);',
    '  float cxLength = mix(cxScale.x, cxScale.z, cxOdd);',
    '  float cxU = 0.5 + 0.5 * codexrWall.x;',
    '  if (cxPlan > 1.5) {',
    '    float straight = 1.0 - ' + FACADE_CUT.toFixed(2) + ';',
    '    float around = straight + 0.7071 * ' + FACADE_CUT.toFixed(2) + ';',
    '    cxLength *= around;',
    '    if (abs(codexrWall.x) > 0.25 && abs(codexrWall.x) < 0.75) { cxU = 0.5 + 0.5 * sign(codexrWall.x) * straight / around; }',
    '  } else if (cxPlan > 0.5) { cxLength *= 0.7853982; }',
    '  vCxWall = vec4(cxU, position.y, cxLength, cxScale.y);',
    '  vCxLook = vec4(codexrFacade.x, codexrFacade.y - 8.0 * cxPlan, codexrFacade.z, codexrFacade.w);',
    '  vCxRoof = vec4(transformed.xz * cxScale.xz, cxScale.xz * 0.5);',
    '  vec2 cxN = codexrSide();',
    '  if (cxPlan > 0.5 && cxPlan < 1.5) { cxN = normalize(transformed.xz); }',
    // Some sun from one side, so the edges of a building read where the room only has ambient light.
    '  vCxFace = vec3(codexrWall.z, cxPlan, 1.0 + 0.1 * dot(cxN, vec2(0.5, 0.86)));',
    // The ray from the eye in the axes of the wall, from the view matrix: right in both eyes of a headset.
    '  vec3 cxRay = (modelViewMatrix * (instanceMatrix * vec4(transformed, 1.0))).xyz * mat3(modelViewMatrix);',
    '  vCxRay = vec3(dot(cxRay.xz, vec2(cxN.y, -cxN.x)), cxRay.y, -dot(cxRay.xz, cxN));'
  ].join('\n');

  var FACADE_VARYINGS_GLSL = [
    'varying vec4 vCxWall;', 'flat varying vec4 vCxLook;', 'varying vec4 vCxRoof;', 'varying vec3 vCxFace;', 'varying vec3 vCxRay;'
  ].join('\n');

  // Every line is the average of the pattern over the pixel (its exact
  // integral), so far facades settle into their mean colour instead of
  // shimmering, which in a headset is worse than having no windows.
  var FACADE_FRAGMENT_GLSL = [
    'uniform float codexrDetail;',
    'float cxHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1130, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }',
    // Share of a pixel of width w that a repeated band [a, b] covers around x (period 1).
    'float cxBand(float x, float w, float a, float b) {',
    '  float size = b - a;',
    '  vec2 e = vec2(x - 0.5 * w, x + 0.5 * w) - a;',
    '  vec2 total = floor(e) * size + min(fract(e), vec2(size));',
    '  return clamp((total.y - total.x) / w, 0.0, 1.0);',
    '}',
    'float cxLine(float d, float w, float size) { return clamp((size - d) / w + 0.5, 0.0, 1.0); }',
    // The room behind a window: where the ray meets the back wall, a side, the floor or the ceiling.
    'vec3 cxRoom(vec2 at, vec2 size, float dice) {',
    '  vec3 ray = vec3(vCxRay.xy, max(vCxRay.z, 1e-4));',
    '  float depth = size.x * (1.0 + dice);',
    '  vec2 spot = at * size;',
    '  vec2 side = (step(vec2(0.0), ray.xy) * size - spot) / (abs(ray.xy) + 1e-5) * sign(ray.xy + 1e-9);',
    '  side = abs(side);',
    '  float back = depth / ray.z;',
    '  float hit = min(back, min(side.x, side.y));',
    '  vec3 p = vec3(spot, 0.0) + ray * hit;',
    '  float far = clamp(p.z / depth, 0.0, 1.0);',
    '  vec3 paint = mix(vec3(0.95, 0.72, 0.42), vec3(0.80, 0.84, 0.90), step(0.7, dice));',
    '  vec3 tone = paint * 0.75;',
    '  if (hit >= side.y - 1e-6) { tone = ray.y > 0.0 ? paint * 1.15 : vec3(0.30, 0.20, 0.13); }',
    '  else if (hit < back) { tone = paint * 0.55; }',
    '  else {',
    '    vec2 q = p.xy / size;',
    '    float desk = step(q.y, 0.34 + 0.2 * fract(dice * 7.0)) * step(abs(q.x - 0.3 - 0.4 * fract(dice * 13.0)), 0.2);',
    '    tone *= 1.0 - 0.6 * desk;',
    '  }',
    '  return tone * (1.0 - 0.45 * far);',
    '}'
  ].join('\n');

  // `wall` comes in with the building's colour (what the agent did to it) and
  // leaves with the facade; `glow` is the light of the windows, `gloss` the glass.
  // With `metrics`, a building whose data counts its windows has exactly those
  // lit, from the top row down; the others are the look's own, dark.
  function facadeMainGlsl(metrics) { return [
    'void cxFacade(inout vec3 wall, out vec3 glow, out float gloss) {',
    '  glow = vec3(0.0); gloss = 0.0;',
    '  vec3 state = wall;',
    '  float seed = fract(vCxLook.x);',
    '  float style = floor(vCxLook.y + 0.5);',
    '  float edges = floor(vCxLook.z + 0.5);',
    '  float ground = mod(edges, 2.0);',
    '  float tone = edges > 3.5 ? 0.6 : 1.15;',
    // A little warmth or cold per building; the state colour stays in charge.
    '  wall *= mix(vec3(1.10, 1.0, 0.90), vec3(0.92, 1.0, 1.10), seed) * (1.05 + 0.4 * fract(seed * 17.0));',
    '  if (vCxFace.x > 1.5) { wall *= 0.45; return; }',
    '  if (vCxFace.x > 0.5) {',
    '    vec2 half2 = vCxRoof.zw;',
    '    vec2 at = abs(vCxRoof.xy);',
    '    float rim = min(half2.x - at.x, half2.y - at.y);',
    '    if (vCxFace.y > 1.5) { rim = min(rim, (2.0 - ' + FACADE_CUT.toFixed(2) + ' - at.x / half2.x - at.y / half2.y) / length(1.0 / half2)); }',
    '    else if (vCxFace.y > 0.5) { rim = (1.0 - length(vCxRoof.xy / half2)) * min(half2.x, half2.y); }',
    '    vec2 px = max(abs(dFdx(vCxRoof.xy)) + abs(dFdy(vCxRoof.xy)), vec2(1e-5));',
    '    float w = max(px.x, px.y);',
    '    vec2 tile = vCxRoof.xy / 0.021;',
    '    float seam = max(cxBand(tile.x, px.x / 0.021, 0.0, 0.07), cxBand(tile.y, px.y / 0.021, 0.0, 0.07));',
    '    vec3 deck = mix(wall * 0.62, vec3(0.20, 0.22, 0.25), 0.35) * (1.0 - 0.22 * seam);',
    '    deck *= 1.0 - 0.45 * cxLine(rim, w + 0.004, 0.0075);',
    '    wall = mix(deck, wall * 1.25, cxLine(rim, w, 0.0035));',
    '    return;',
    '  }',
    '  wall *= vCxFace.z;',
    '  float len = vCxWall.z;',
    '  float tall = vCxWall.w;',
    '  float bay = 0.0125; float storey = 0.0135;',
    '  vec4 pane = vec4(0.24, 0.76, 0.24, 0.80);',
    '  float tint = 0.12;',
    '  if (style > 3.5) { bay = 0.015; storey = 0.0145; pane = vec4(0.14, 0.86, 0.18, 0.84); }',
    '  else if (style > 2.5) { bay = 0.0095; storey = 0.016; pane = vec4(0.30, 0.84, 0.10, 0.88); }',
    '  else if (style > 1.5) { bay = 0.0115; storey = 0.0125; pane = vec4(0.06, 0.94, 0.17, 0.95); tint = 0.42; }',
    '  else if (style > 0.5) { bay = 0.021; storey = 0.0125; pane = vec4(0.03, 0.97, 0.34, 0.86); tint = 0.2; }',
    '  vec2 grid = max(vec2(1.0), floor(vec2(len / bay, tall / storey) + 0.5));',
    metrics ? [
      '  float counted = vCxData.x;',
      '  if (counted > -0.5 && grid.y < 1.5) { ground = 0.0; }',
      // More to light than windows fit: as many as it takes, as square as the wall allows.
      '  if (counted > grid.x * (grid.y - ground)) {',
      '    grid.x = max(1.0, ceil(sqrt(counted * len / max(tall, 1e-4))));',
      '    grid.y = ceil(counted / grid.x) + ground;',
      '  }',
      '  vec2 place = min(floor(vCxWall.xy * grid), grid - 1.0);',
      '  float counts = step((grid.y - 1.0 - place.y) * grid.x + place.x, counted - 0.5);'
    ].join('\n') : '',
    // Street level: shop windows twice as wide, under a sign band.
    '  float street = ground * step(vCxWall.y * grid.y, 1.0);',
    '  if (street > 0.5) { grid.x = max(1.0, floor(grid.x * 0.5 + 0.5)); pane = vec4(0.07, 0.93, 0.0, 0.72); tint = 0.1; }',
    '  vec2 p = vCxWall.xy * grid;',
    '  vec2 px = max(abs(dFdx(vCxWall.xy)) + abs(dFdy(vCxWall.xy)), vec2(1e-5)) * grid;',
    '  vec2 cell = min(floor(p), grid - 1.0);',
    '  vec2 at = clamp(p - cell, 0.0, 1.0);',
    '  float glass = cxBand(p.x, px.x, pane.x, pane.y) * cxBand(p.y, px.y, pane.z, pane.w);',
    '  float near = 1.0 - smoothstep(0.10, 0.45, max(px.x, px.y));',
    '  float each = 1.0 - smoothstep(0.35, 1.1, max(px.x, px.y));',
    // Masonry: courses of brick, only from close up.
    '  if (style < 0.5 && street < 0.5 && codexrDetail > 0.5 && px.y < 0.12) {',
    '    vec2 m = vec2(vCxWall.x * len / 0.0042, vCxWall.y * tall / 0.0016);',
    '    vec2 mx = max(abs(dFdx(m)) + abs(dFdy(m)), vec2(1e-4));',
    '    float joint = max(cxBand(m.y, mx.y, 0.0, 0.16), cxBand(m.x + 0.5 * mod(floor(m.y), 2.0), mx.x, 0.0, 0.07));',
    '    wall *= 1.0 - 0.3 * joint * (1.0 - smoothstep(0.35, 0.95, mx.y));',
    '  }',
    // Trim: sills and lintels, fins between the piers, the frame of the grid.
    '  float trim = 0.0;',
    '  if (street > 0.5) { trim = 0.55 * cxBand(p.y, px.y, 0.78, 0.96); }',
    '  else if (style < 0.5) { trim = cxBand(p.x, px.x, pane.x - 0.08, pane.y + 0.08) * (cxBand(p.y, px.y, pane.z - 0.11, pane.z) + 0.7 * cxBand(p.y, px.y, pane.w, pane.w + 0.09)); }',
    '  else if (style > 2.5 && style < 3.5) { trim = 0.8 * cxBand(p.x, px.x, 0.0, 0.15); }',
    '  else if (style > 3.5) { trim = 0.4 * (1.0 - glass); }',
    '  else { trim = 0.3 * cxBand(p.y, px.y, 0.0, 0.10); }',
    '  wall *= 1.0 + 0.55 * trim;',
    // The ledge that closes each function: where one floor ends and the next begins.
    '  float up = vCxWall.y * tall;',
    '  float upx = max(fwidth(up), 1e-5);',
    '  float ledge = min(0.0022, tall * 0.16);',
    '  wall *= 1.0 + 0.35 * cxLine(tall - up, upx, ledge);',
    '  wall *= 1.0 - 0.45 * clamp(cxLine(tall - up, upx, ledge * 2.1) - cxLine(tall - up, upx, ledge), 0.0, 1.0);',
    '  wall *= 1.0 - 0.35 * ground * (1.0 - smoothstep(0.0, 0.03, up));',
    '  glass *= 1.0 - cxLine(tall - up, upx, ledge);',
    // Window bars, and the shade the wall throws on the recessed glass.
    '  float bars = 0.0;',
    '  if (style < 0.5 || street > 0.5) { bars = max(cxBand(p.x, px.x, 0.48, 0.52), cxBand(p.y, px.y, 0.50, 0.535)); }',
    '  else if (style < 1.5) { bars = max(cxBand(p.x * 3.0, px.x * 3.0, 0.0, 0.07), 0.0); }',
    '  float shade = 0.55 * cxBand(p.y, px.y, pane.w - 0.14, pane.w) + 0.25 * cxBand(p.x, px.x, pane.x, pane.x + 0.06);',
    '  float dice = cxHash(vec3(cell, floor(seed * 4096.0) + 3.7 * floor(vCxLook.x)));',
    '  float light = vCxLook.w;',
    '  float lit = mix(light, step(dice, light), each);',
    metrics ? '  if (counted > -0.5) { lit = counts * (1.0 - street); }' : '',
    '  vec3 ray = normalize(vCxRay);',
    '  float skim = pow(1.0 - clamp(ray.z, 0.0, 1.0), 3.0);',
    '  vec3 pale = mix(vec3(0.035, 0.055, 0.085), vec3(0.30, 0.42, 0.56), clamp(0.10 + 0.6 * skim - 0.30 * ray.y + 0.22 * (dice - 0.5) * each, 0.0, 1.0));',
    '  vec3 paneColor = mix(pale, state * 0.75, tint) * (1.0 - shade) * tone;',
    '  vec3 lamp = mix(vec3(0.95, 0.70, 0.38), vec3(0.78, 0.84, 0.92), step(0.7, fract(dice * 11.0)) * each) * 0.62;',
    '  float open = glass * (1.0 - 0.8 * bars);',
    '  if (near > 0.01 && open > 0.01 && codexrDetail > 0.5) {',
    '    vec3 room = cxRoom(at, vec2(len, tall) / grid, fract(dice * 11.0));',
    '    lamp = mix(lamp, room, near);',
    '    paneColor += room * 0.05 * near * (1.0 - lit);',
    '  }',
    '  wall = mix(wall, paneColor * (1.0 - 0.85 * lit), open);',
    '  glow = lamp * lit * open * (1.0 - 0.5 * shade);',
    '  gloss = open;',
    '}'
  ].join('\n'); }

  /**
   * Patches a MeshStandardMaterial so it draws facades. Variants: 'alpha' adds
   * the ghosts' own opacity; 'square' draws only the square plans (the round
   * and cut ones, folded to a point here, have their own mesh); 'metrics' reads
   * `codexrData` (metricsAttribute): a count of windows and a glow.
   */
  function patchFacadeMaterial(material, detail, variant) {
    var alpha = variant === 'alpha';
    var square = variant === 'square';
    var metrics = variant === 'metrics';
    material.onBeforeCompile = function (shader) {
      shader.uniforms.codexrDetail = detail;
      shader.vertexShader = FACADE_PLAN_GLSL + '\n' + FACADE_VARYINGS_GLSL + '\n' + (alpha ? 'attribute float codexrAlpha;\nvarying float vCodexrAlpha;\n' : '')
        + (metrics ? 'attribute vec2 codexrData;\nflat varying vec2 vCxData;\n' : '')
        + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + FACADE_VERTEX_GLSL + (alpha ? '\n  vCodexrAlpha = codexrAlpha;' : '') + (square ? '\n  if (cxPlan > 0.5) { transformed = vec3(0.0); }' : '')
          // A quarter of the windows on each wall, the odd ones on the first.
          + (metrics ? '\n  vCxData = vec2(codexrData.x < 0.0 ? -1.0 : floor(codexrData.x / 4.0) + step(codexrWall.y + 0.5, mod(codexrData.x, 4.0)), codexrData.y);' : ''));
      shader.fragmentShader = FACADE_VARYINGS_GLSL + '\n' + (alpha ? 'varying float vCodexrAlpha;\n' : '') + (metrics ? 'flat varying vec2 vCxData;\n' : '')
        + shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + FACADE_FRAGMENT_GLSL + '\n' + facadeMainGlsl(metrics))
          .replace('#include <color_fragment>', '#include <color_fragment>\n  vec3 cxGlow; float cxGloss; vec3 cxTint = diffuseColor.rgb;\n  cxFacade(diffuseColor.rgb, cxGlow, cxGloss);'
            // The glow is the building's own colour; behind a lit window it would hide it.
            + (metrics ? '\n  cxGlow += cxTint * vCxData.y * mix(0.5, 0.08, cxGloss);' : '') + (alpha ? '\n  diffuseColor.a *= vCodexrAlpha;' : ''))
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.22, cxGloss);')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += cxGlow;');
    };
    material.customProgramCacheKey = function () { return 'codexr-facade' + (variant ? '-' + variant : ''); };
    return material;
  }

  /** The parapet's material: only the plan, in the colour of what happened to the file. */
  function patchPlanMaterial(material) {
    material.onBeforeCompile = function (shader) {
      shader.vertexShader = FACADE_PLAN_GLSL + '\n' + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n  transformed.xz = codexrPlan(transformed.xz, floor(codexrFacade.y / 8.0 + 0.01));');
    };
    material.customProgramCacheKey = function () { return 'codexr-facade-plan'; };
    return material;
  }
