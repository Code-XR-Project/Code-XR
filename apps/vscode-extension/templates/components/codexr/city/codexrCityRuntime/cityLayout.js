/**
 * == codexrCityRuntime.js | cityLayout (assembled per manifest.json; see COMPONENTS.md) ==
 * The ground plan of the Code-XR city: the babia-boats spiral (see below) of
 * the files, folders as nested elevated quarters, inside a box in metres. The
 * one source for every city: the core lays Agent Flow's out with it
 * (src/core/agent-flow/agentFlowLayout.ts, once per session, so the reader's
 * mental map holds while the agent moves; docs/agent-flow/research.md §1.1),
 * and the city chart of the other analyses runs it in the scene
 * (codeCityComponent.js). Files that the plan does not cover go to a reserved
 * strip on the right edge instead of reshuffling the city.
 *
 * Unlike the other parts it is a module of its own, closed here: Node loads
 * this same file.
 */
(function (root, factory) {
  const api = factory();
  // Written name by name, which is how an ES module finds what it can import from here.
  if (typeof module === 'object' && module.exports) { module.exports.layoutCity = api.layoutCity; }
  if (root) { root.CodeXRCityLayout = api; }
})(typeof window !== 'undefined' ? window : null, function () {
'use strict';

const DISTRICT_PADDING = 0.035;
const FILE_GAP = 0.012;
const EXTRA_STRIP_RATIO = 0.16;
/** Files the strip has room for before its cells shrink; then it doubles, so arrivals move it only at 24, 48, 96... */
const STRIP_FIRST_CAPACITY = 24;
/** The rise of each folder level's terrace (babia's zone elevation), metres: tall enough to read as a step. */
const LEVEL_RISE = 0.032;
/** What all the levels of a deep project may rise together, so the city stays under the eye line. */
const MAX_TOTAL_RISE = 0.17;
/**
 * The ground a district leaves round its content, metres (#1545): the front
 * strip carries the folder's name and is wider the higher the folder is in the
 * tree; the street is the parent's ground seen between two siblings.
 */
const FRONT_STRIP = [0.09, 0.062, 0.046];
const SIDE_STRIP = 0.014;
const STREET = 0.016;
/** With many districts the ground shrinks with their mean side, and never takes more than this from the buildings' scale. */
const STRIP_PER_SIDE = 3.2;
const MIN_BUILDING_SCALE = 0.7;
/** How far the city may be stretched on one axis to fill the table (babia fits x and z separately). */
const MAX_STRETCH = 1.6;
function buildTree(inputs) {
  const root = { path: '', depth: 0, weight: 0, dirs: new Map(), files: [] };
  for (const input of inputs) {
    const parts = input.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      let child = node.dirs.get(name);
      if (!child) {
        child = { path: node.path ? `${node.path}/${name}` : name, depth: node.depth + 1, weight: 0, dirs: new Map(), files: [] };
        node.dirs.set(name, child);
      }
      node = child;
    }
    node.files.push(input);
  }
  const weigh = (node) => {
    node.weight = node.files.reduce((sum, file) => sum + file.weight, 0);
    for (const child of node.dirs.values()) {
      node.weight += weigh(child);
    }
    return node.weight;
  };
  weigh(root);
  // A chain of single-folder levels (src/main/java/...) adds padding and no information.
  const collapse = (node) => {
    for (const [name, child] of node.dirs) {
      node.dirs.set(name, collapse(child));
    }
    if (node.files.length === 0 && node.dirs.size === 1 && node.depth > 0) {
      const only = [...node.dirs.values()][0];
      return { ...only, depth: node.depth };
    }
    return node;
  };
  // Collapsing leaves gaps in the levels; the plates rise one level each, so number them again.
  const renumber = (node, depth) => {
    node.depth = depth;
    for (const child of node.dirs.values()) {
      renumber(child, depth + 1);
    }
  };
  const tree = collapse(root);
  renumber(tree, 0);
  return tree;
}

function spiral(boxes) {
  let limitUp = 0;
  let limitDown = 0;
  let limitRight = 0;
  let limitLeft = 0;
  let maxRight = 0;
  let maxLeft = 0;
  let maxDown = 0;
  let maxUp = 0;
  let currentVertical = 0;
  let currentHorizontal = 0;
  let side = 'right';
  const placed = [];
  boxes.forEach((box, index) => {
    let x = 0;
    let y = 0;
    if (index === 0) {
      limitUp += box.d / 2;
      limitDown -= box.d / 2;
      limitRight += box.w / 2;
      limitLeft -= box.w / 2;
      currentHorizontal = limitUp;
    }
    else if (side === 'right') {
      x = limitRight + box.w / 2;
      y = currentHorizontal - box.d / 2;
      currentHorizontal -= box.d;
      maxRight = Math.max(maxRight, limitRight + box.w);
      if (currentHorizontal < limitDown) {
        maxDown = currentHorizontal;
        side = 'down';
        limitUp = Math.max(limitUp, maxUp);
        currentVertical = limitRight;
      }
    }
    else if (side === 'down') {
      x = currentVertical - box.w / 2;
      y = limitDown - box.d / 2;
      currentVertical -= box.w;
      maxDown = Math.min(maxDown, limitDown - box.d);
      if (currentVertical < limitLeft) {
        maxLeft = currentVertical;
        side = 'left';
        limitRight = Math.max(limitRight, maxRight);
        currentHorizontal = limitDown;
      }
    }
    else if (side === 'left') {
      x = limitLeft - box.w / 2;
      y = currentHorizontal + box.d / 2;
      currentHorizontal += box.d;
      maxLeft = Math.min(maxLeft, limitLeft - box.w);
      if (currentHorizontal > limitUp) {
        maxUp = currentHorizontal;
        side = 'up';
        limitDown = Math.min(limitDown, maxDown);
        currentVertical = limitLeft;
      }
    }
    else {
      x = currentVertical + box.w / 2;
      y = limitUp + box.d / 2;
      currentVertical += box.w;
      maxUp = Math.max(maxUp, limitUp + box.d);
      if (currentVertical > limitRight) {
        maxRight = currentVertical;
        side = 'right';
        limitLeft = Math.min(limitLeft, maxLeft);
        currentHorizontal = limitUp;
      }
    }
    placed.push({ x, y });
  });
  return {
    placed,
    left: Math.min(limitLeft, maxLeft),
    right: Math.max(limitRight, maxRight),
    down: Math.min(limitDown, maxDown),
    up: Math.max(limitUp, maxUp),
  };
}
const NO_GROUND = { sideX: 0, back: 0, front: 0, streetX: 0, streetY: 0 };
/** Largest first, so the spiral starts from the heaviest block; ties by name, so the plan is deterministic. */
function byWeight(a, b) {
  return b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/**
 * The widths tried for a block are steps of one ladder for every city, and a
 * plan is only left for one clearly better: a file that grows a little does not
 * move the others.
 */
const PACK_STEP = 1.1;
const PACK_TRIES = [0, 1, 2, 3, 4];
const CLEARLY_BETTER = 0.95;
/** The shapes (width over depth) tried for the folders inside another. */
const PACK_SHAPES = [1, 0.6, 1.65];

/** Lays `boxes`, in their order, each as far back as it fits in `width` (then as far left). */
function pack(boxes, width) {
  // The front edge of what is placed: runs of { x, w, at }.
  let edge = [{ x: 0, w: width, at: 0 }];
  let depth = 0;
  let used = 0;
  const placed = boxes.map((box) => {
    let best = null;
    for (let first = 0; first < edge.length && edge[first].x + box.w <= width + 1e-9; first += 1) {
      let at = 0;
      let run = first;
      for (; run < edge.length && edge[run].x < edge[first].x + box.w - 1e-9; run += 1) {
        at = Math.max(at, edge[run].at);
      }
      if (!best || at < best.at - 1e-9) {
        best = { x: edge[first].x, at };
      }
    }
    const end = best.x + box.w;
    const rest = edge.flatMap((run) => [
      { x: run.x, w: Math.min(run.x + run.w, best.x) - run.x, at: run.at },
      { x: Math.max(run.x, end), w: run.x + run.w - Math.max(run.x, end), at: run.at },
    ]).filter((run) => run.w > 1e-9);
    edge = [...rest, { x: best.x, w: box.w, at: best.at + box.d }].sort((a, b) => a.x - b.x);
    depth = Math.max(depth, best.at + box.d);
    used = Math.max(used, end);
    return { x: best.x + box.w / 2, y: -(best.at + box.d / 2) };
  });
  return { placed, left: 0, right: used, up: 0, down: -depth };
}

/** The first plan, unless another is clearly smaller; `size` measures one. */
function clearlySmallest(plans, size) {
  const least = Math.min(...plans.map(size));
  return plans.find((plan) => size(plan) * CLEARLY_BETTER <= least);
}

/** `boxes` packed in the width, of a few (`tries`: which steps), that fits best in a shape of `aspect` (width over depth). */
function bestPack(boxes, aspect, tries) {
  const area = boxes.reduce((sum, box) => sum + box.w * box.d, 0);
  const widest = Math.max(...boxes.map((box) => box.w));
  const first = Math.ceil(Math.log(Math.sqrt(area * aspect)) / Math.log(PACK_STEP));
  const plans = tries.map((step) => ({ ...pack(boxes, Math.max(widest, PACK_STEP ** (first + step))), step }));
  return clearlySmallest(plans, (plan) => Math.max((plan.right - plan.left) / aspect, plan.up - plan.down));
}

/**
 * layoutBoats for a box that has to be filled: every folder takes the shape,
 * of a few, that leaves the least ground empty in the one it is in. `chosen`
 * keeps what was, for the passes that only settle the ground.
 */
function layoutFilled(node, groundOf, aspect, chosen, known = new Map()) {
  const key = `${node.path}:${aspect}`;
  if (!known.has(key)) {
    const before = chosen.get(key);
    const shapes = before ? [before.shape] : (node.dirs.size ? PACK_SHAPES : [1]);
    const plans = shapes.map((shape) => {
      let step = 0;
      const arrange = (boxes) => {
        const plan = bestPack(boxes, aspect, before ? [before.step] : PACK_TRIES);
        step = plan.step;
        return plan;
      };
      const plan = layoutNode(node, groundOf, (dir) => layoutFilled(dir, groundOf, shape, chosen, known), arrange);
      return { ...plan, shape, step };
    });
    const best = clearlySmallest(plans, (plan) => Math.max(plan.w / aspect, plan.d));
    known.set(key, best);
    chosen.set(key, { shape: best.shape, step: best.step });
  }
  return known.get(key);
}

function layoutBoats(node, groundOf) {
  return layoutNode(node, groundOf, (dir) => layoutBoats(dir, groundOf), spiral);
}

/** One folder: its subfolders laid out by `layoutDir` and, with its files, placed by `arrange`. */
function layoutNode(node, groundOf, layoutDir, arrange) {
  const entries = [
    ...[...node.dirs.values()].map((dir) => ({ weight: dir.weight, key: dir.path, dir, file: null })),
    ...node.files.map((file) => ({ weight: file.weight, key: file.path, dir: null, file })),
  ].sort(byWeight);
  const laid = entries.map((entry) => {
    if (entry.dir) {
      const child = layoutDir(entry.dir);
      return { entry, box: { w: child.w, d: child.d }, child, side: 0 };
    }
    const side = Math.sqrt(Math.max(1, entry.weight));
    return { entry, box: { w: side, d: side }, child: null, side };
  });
  const result = arrange(laid.map((item) => item.box));
  const ground = node.depth > 0 ? groundOf(node.depth) : NO_GROUND;
  const cx = (result.left + result.right) / 2;
  // The front (the viewer's side, down in babia's plan) is wider than the back.
  const cy = (result.down + result.up) / 2 + (ground.back - ground.front) / 2;
  return {
    w: result.right - result.left + (ground.sideX + ground.streetX) * 2,
    d: result.up - result.down + ground.back + ground.front + ground.streetY * 2,
    children: laid.map((item, index) => ({
      x: result.placed[index].x - cx,
      y: result.placed[index].y - cy,
      node: item.child,
      file: item.entry.file,
      side: item.side,
      dir: item.entry.dir,
    })),
  };
}

function inset(rect, by) {
  const insetX = Math.min(by, rect.w / 4);
  const insetZ = Math.min(by, rect.d / 4);
  return { x: rect.x + insetX, z: rect.z + insetZ, w: rect.w - insetX * 2, d: rect.d - insetZ * 2 };
}

/** Rect corner coordinates -> centre coordinates around the table centre. */
function centred(rect, box) {
  return { x: rect.x + rect.w / 2 - box.width / 2, z: rect.z + rect.d / 2 - box.depth / 2, w: rect.w, d: rect.d };
}

/** babia's autoscale: x and z are fitted on their own, within a bounded stretch. */
function fitScale(cityRect, plan) {
  let sx = cityRect.w / Math.max(plan.w, 1e-9);
  let sz = cityRect.d / Math.max(plan.d, 1e-9);
  if (sx > sz * MAX_STRETCH) {
    sx = sz * MAX_STRETCH;
  }
  if (sz > sx * MAX_STRETCH) {
    sz = sx * MAX_STRETCH;
  }
  return { sx, sz };
}

function countDistricts(node) {
  let count = 0;
  for (const child of node.dirs.values()) {
    count += 1 + countDistricts(child);
  }
  return count;
}

function deepestLevel(node) {
  let depth = node.depth;
  for (const child of node.dirs.values()) {
    depth = Math.max(depth, deepestLevel(child));
  }
  return depth;
}

/** One level's rise for a project `levels` folders deep. */
function plateHeightFor(levels) {
  return Math.min(LEVEL_RISE, MAX_TOTAL_RISE / Math.max(1, levels));
}

/** The metres of ground a district at `depth` gets, `size` of the full measure, at a given scale. */
function groundAt(size, sx, sz) {
  return (depth) => ({
    sideX: SIDE_STRIP * size / sx,
    back: SIDE_STRIP * size / sz,
    front: FRONT_STRIP[Math.min(depth, FRONT_STRIP.length) - 1] * size / sz,
    streetX: STREET * size / sx,
    streetY: STREET * size / sz,
  });
}

/**
 * The plan with its districts' ground measured in metres. The ground changes
 * the scale it is measured with, so a few passes settle it; when it would
 * take too much from the buildings, it is tried smaller.
 */
function planWithGround(tree, cityRect, fill) {
  const aspect = cityRect.w / cityRect.d;
  const chosen = new Map();
  const lay = (groundOf) => (fill ? layoutFilled(tree, groundOf, aspect, chosen) : layoutBoats(tree, groundOf));
  const bare = lay(() => NO_GROUND);
  const full = fitScale(cityRect, bare);
  const meanSide = Math.sqrt((cityRect.w * cityRect.d) / Math.max(1, countDistricts(tree)));
  let size = Math.min(1, meanSide * STRIP_PER_SIDE);
  for (; size > 0.02; size *= 0.7) {
    let { sx, sz } = full;
    let ground = groundAt(size, sx, sz);
    let plan = bare;
    for (let pass = 0; pass < 5; pass += 1) {
      ground = groundAt(size, sx, sz);
      plan = lay(ground);
      ({ sx, sz } = fitScale(cityRect, plan));
    }
    if (Math.sqrt(sx * sz) >= Math.sqrt(full.sx * full.sz) * MIN_BUILDING_SCALE) {
      return { plan, sx, sz, ground };
    }
  }
  return { plan: bare, ...full, ground: () => NO_GROUND };
}

/** The side a building of a cell takes, the gap to its neighbours left out; `maxSide`: the largest cell of the city. */
function footprintSide(side, maxSide) {
  const gap = Math.max(1.5, maxSide * 0.06) * 0.35;
  return Math.max(side - gap, side * 0.55);
}

/** The analysed files as the boats city inside `cityRect`, written into `files` and `districts`; returns the rise of a level. */
function layoutBaseCity(base, cityRect, box, files, districts, fill) {
  const tree = buildTree(base);
  const maxSide = Math.sqrt(Math.max(1, ...base.map((file) => file.weight)));
  const { plan, sx, sz, ground } = planWithGround(tree, cityRect, fill);
  const plateHeight = plateHeightFor(deepestLevel(tree));
  // babia units -> table metres, centred in the city rect (corner coordinates).
  const originX = cityRect.x + cityRect.w / 2;
  const originZ = cityRect.z + cityRect.d / 2;
  const place = (laid, dir, cx, cy) => {
    if (dir.depth > 0) {
      // The block includes the street round it: the terrace stands inside.
      const { streetX, streetY } = ground(dir.depth);
      const w = laid.w - streetX * 2;
      const d = laid.d - streetY * 2;
      districts.push({
        path: dir.path, depth: dir.depth,
        ...centred({ x: originX + (cx - w / 2) * sx, z: originZ - (cy + d / 2) * sz, w: w * sx, d: d * sz }, box),
        y: (dir.depth - 1) * plateHeight,
      });
    }
    for (const child of laid.children) {
      const x = cx + child.x;
      const y = cy + child.y;
      if (child.node && child.dir) {
        place(child.node, child.dir, x, y);
      }
      else if (child.file) {
        const side = footprintSide(child.side, maxSide);
        files.set(child.file.path, {
          ...centred({ x: originX + (x - side / 2) * sx, z: originZ - (y + side / 2) * sz, w: side * sx, d: side * sz }, box),
          y: dir.depth * plateHeight,
        });
      }
    }
  };
  place(plan, tree, 0, 0);
  return { plateHeight, scale: { sx, sz } };
}

/** The city's share of the table: all of it, or what the reserved strip leaves (none when only the strip is drawn). */
function cityArea(hasExtra, hasBase, box) {
  const cityW = hasExtra && hasBase ? box.width * (1 - EXTRA_STRIP_RATIO) : box.width;
  return { cityW, cityRect: { x: 0, z: 0, w: hasExtra && !hasBase ? 0 : cityW, d: box.depth } };
}

/** The strip on the right of the city, or the whole table when there is no city. */
function stripArea(hasBase, cityW, box) {
  return hasBase
    ? { x: cityW, z: 0, w: box.width - cityW, d: box.depth }
    : { x: 0, z: 0, w: box.width, d: box.depth };
}

/** The files outside the analysis in `stripRect`; returns the strip, centred. */
function layoutExtraStrip(extra, stripRect, box, files, plateHeight) {
  // A plain grid, in arrival order, with cells sized for a capacity and not
  // for the count: a new file does not move the old ones while there is room.
  const inner = inset(stripRect, DISTRICT_PADDING);
  let capacity = STRIP_FIRST_CAPACITY;
  while (capacity < extra.length) {
    capacity *= 2;
  }
  const cell = Math.min(0.22, Math.sqrt((inner.w * inner.d) / capacity) * 0.88);
  const perColumn = Math.max(1, Math.floor(inner.d / cell));
  extra.forEach((file, index) => {
    const column = Math.floor(index / perColumn);
    const row = index % perColumn;
    files.set(file.path, {
      ...centred(inset({ x: inner.x + column * cell, z: inner.z + row * cell, w: cell, d: cell }, FILE_GAP * 2), box),
      // On the strip's own plate, one level up.
      y: plateHeight,
    });
  });
  return centred(stripRect, box);
}

/**
 * Lays out `base` (the analysed files) in the city and `extra` (files outside
 * the analysis) in the strip on the right. Rects are returned centred on the
 * table origin, in metres. `fill` leaves the spiral where another order of the
 * blocks takes more of the box.
 */
function layoutCity(base, extra, box, reserveStrip, fill) {
  extra = extra || [];
  const files = new Map();
  const districts = [];
  // Reserving the strip up front is what lets the first outside file arrive without moving the city.
  const hasExtra = extra.length > 0 || reserveStrip;
  const { cityW, cityRect } = cityArea(hasExtra, base.length > 0, box);
  let plateHeight = LEVEL_RISE;
  let scale = null;
  if (base.length > 0 && cityRect.w > 0) {
    ({ plateHeight, scale } = layoutBaseCity(base, cityRect, box, files, districts, fill));
  }
  let extraStrip = null;
  if (hasExtra && (extra.length > 0 || base.length > 0)) {
    extraStrip = layoutExtraStrip(extra, stripArea(base.length > 0, cityW, box), box, files, plateHeight);
  }
  return { files, districts, extraStrip, plateHeight, scale, basePaths: base.map((file) => file.path) };
}

return { layoutCity, footprintSide };
});
