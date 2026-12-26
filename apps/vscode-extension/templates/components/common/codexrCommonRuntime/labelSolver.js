// == codexrCommonRuntime.js | labelSolver (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Label placement (#611) ---------------------------------------------------
  // One engine for every floating text of a scene (legends, tooltips, name
  // tags, cards): each label states where its own layout wants it (its home),
  // and the engine checks it the way the viewer sees it. A label covered by
  // scene geometry (a ray from the eye to one of its sample points hits
  // something first) or overlapping a label already placed moves to the
  // nearest candidate spot round its home that is fully visible, and back
  // home once home is clear. Checks are throttled; moves are eased.
  //
  // The geometry below is plain {x, y, z} maths (testable without three.js);
  // createLabelPlacer is the three.js adapter scenes use.

  const LABEL_PLACEMENT = {
    intervalMs: 150,
    // Angular padding between two labels, in tan units (~0.6 degrees).
    margin: 0.01,
    near: 0.05,
    // Samples are inset from the corners so a grazing ray does not count.
    inset: 0.12,
    easeMs: 180,
    // Covers below this opacity do not hide text (see-through neighbours, pick shells).
    minOccluderOpacity: 0.35,
    // A moved label shows at least this share of the viewport area its home showed.
    minViewShare: 0.5,
    // Time slicing (#675): a check spends at most this much of one frame,
    // then resumes on the next tick where it stopped.
    budgetMs: 2,
    // A pass dropped this many times in a row by labels coming and going
    // runs to its end instead (it would otherwise never finish).
    maxRestarts: 3,
  };

  // Offsets in label sizes (dx: widths along the viewer's right, dy: heights up),
  // nearest first. Below the home comes last: under a label is usually what it describes.
  const LABEL_CANDIDATES = [
    [0, 0], [0, 0.6], [0.6, 0], [-0.6, 0], [0, 1.2], [0.6, 0.6], [-0.6, 0.6],
    [1.15, 0], [-1.15, 0], [1.15, 0.6], [-1.15, 0.6], [0, 1.9], [0.6, 1.4], [-0.6, 1.4],
    [1.15, 1.4], [-1.15, 1.4], [0, 2.7],
    // A wide cover (a big card in front of a small plate) needs a longer step out.
    [1.7, 0], [-1.7, 0], [1.7, 1.2], [-1.7, 1.2], [0, 3.6], [0, 4.8],
  ];
  const LABEL_CANDIDATES_BELOW = [[0, -0.6], [0.6, -0.6], [-0.6, -0.6], [0, -1.2]];
  // When no spot of the default ring is clear: the same ring again, at these multiples.
  const LABEL_WIDER_STEPS = [2, 3.2];

  function vsub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function vdot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function vlen(a) { return Math.sqrt(vdot(a, a)); }

  /** The viewer's frame from where it stands and where it looks (forward need not be normalised). */
  function labelViewFrame(forward) {
    const length = vlen(forward) || 1;
    const f = { x: forward.x / length, y: forward.y / length, z: forward.z / length };
    // right = f x worldUp; a viewer looking straight down keeps +x.
    let right = { x: -f.z, y: 0, z: f.x };
    const rightLength = Math.hypot(right.x, right.z);
    right = rightLength < 1e-6 ? { x: 1, y: 0, z: 0 } : { x: right.x / rightLength, y: 0, z: right.z / rightLength };
    const up = { x: right.y * f.z - right.z * f.y, y: right.z * f.x - right.x * f.z, z: right.x * f.y - right.y * f.x };
    return { forward: f, right: right, up: up };
  }

  /** A yaw-facing label's own right axis (flat), seen from `eye`. */
  function labelFacingRight(eye, center) {
    const nx = eye.x - center.x;
    const nz = eye.z - center.z;
    const length = Math.hypot(nx, nz);
    return length < 1e-6 ? { x: 1, y: 0, z: 0 } : { x: nz / length, y: 0, z: -nx / length };
  }

  /**
   * The label's rectangle in world space: centre and corners, for a label
   * whose origin sits at `origin` with `pivot` ({x, y} in 0..1 of its size,
   * 0.5/0.5 = centre, 0.5/0 = bottom middle), facing the eye by yaw.
   */
  function labelWorldRect(eye, origin, width, height, pivot, fixedRight) {
    const right = fixedRight || labelFacingRight(eye, origin);
    const px = pivot && Number.isFinite(pivot.x) ? pivot.x : 0.5;
    const py = pivot && Number.isFinite(pivot.y) ? pivot.y : 0.5;
    const cx = (0.5 - px) * width;
    const cy = (0.5 - py) * height;
    const center = { x: origin.x + right.x * cx, y: origin.y + cy, z: origin.z + right.z * cx };
    function at(u, v) {
      return { x: center.x + right.x * u * width / 2, y: center.y + v * height / 2, z: center.z + right.z * u * width / 2 };
    }
    return { center: center, right: right, at: at };
  }

  /**
   * Projected bounds (tan units, depth-divided) of a world rect, or null when
   * it is wholly behind the viewer. A rect that crosses the viewer's near
   * plane (a card beside the camera after a close fly-to) is clipped there
   * first and keeps the bounds of its part in front, which is what shows.
   */
  function labelScreenRect(eye, frame, rect) {
    const near = LABEL_PLACEMENT.near;
    const corners = [rect.at(-1, -1), rect.at(1, -1), rect.at(1, 1), rect.at(-1, 1)].map(function (corner) {
      const d = vsub(corner, eye);
      return { x: vdot(d, frame.right), y: vdot(d, frame.up), z: vdot(d, frame.forward) };
    });
    const front = [];
    for (let i = 0; i < corners.length; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % corners.length];
      if (a.z >= near) {
        front.push(a);
      }
      if ((a.z >= near) !== (b.z >= near)) {
        const t = (near - a.z) / (b.z - a.z);
        front.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: near });
      }
    }
    if (!front.length) {
      return null;
    }
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    const poly = front.map(function (p) {
      const x = p.x / p.z;
      const y = p.y / p.z;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      return { x: x, y: y };
    });
    return {
      minX: minX, maxX: maxX, minY: minY, maxY: maxY, poly: poly,
      depth: vdot(vsub(rect.center, eye), frame.forward), clipped: corners.some(function (p) { return p.z < near; }),
    };
  }

  /**
   * The viewport edges in tan units. A view is {x, y} half-extents (a centred
   * desktop frustum) and may carry explicit minX/maxX/minY/maxY for an
   * off-centre one (a headset's projection, see labelViewFromProjection).
   */
  function viewEdges(view) {
    return {
      minX: Number.isFinite(view.minX) ? view.minX : -view.x,
      maxX: Number.isFinite(view.maxX) ? view.maxX : view.x,
      minY: Number.isFinite(view.minY) ? view.minY : -view.y,
      maxY: Number.isFinite(view.maxY) ? view.maxY : view.y,
    };
  }

  /**
   * The view (tan units) a perspective projection matrix shows, from its
   * column-major elements: tan(right) = (1 + e8) / e0, tan(left) = (e8 - 1) / e0,
   * and likewise e9/e5 vertically. In a WebXR session three.js copies the
   * headset's projection into the user camera and rewrites its fov, but not
   * its aspect, and the eyes' frustum is off-centre — so there the matrix is
   * the only faithful source. Null for anything that is not a usable
   * perspective matrix.
   */
  function labelViewFromProjection(elements) {
    const e = elements;
    if (!e || e.length < 16 || !(e[0] > 0) || !(e[5] > 0) || e[11] !== -1) {
      return null;
    }
    const minX = (e[8] - 1) / e[0];
    const maxX = (e[8] + 1) / e[0];
    const minY = (e[9] - 1) / e[5];
    const maxY = (e[9] + 1) / e[5];
    if (![minX, maxX, minY, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY) {
      return null;
    }
    return { x: Math.max(-minX, maxX), y: Math.max(-minY, maxY), minX: minX, maxX: maxX, minY: minY, maxY: maxY };
  }

  /** How much of the viewport (tan units squared) a screen rect shows; Infinity without a viewport. */
  function viewShare(rect, view) {
    if (!view || !rect) {
      return rect ? Infinity : 0;
    }
    const edge = viewEdges(view);
    const inX = Math.min(rect.maxX, edge.maxX) - Math.max(rect.minX, edge.minX);
    const inY = Math.min(rect.maxY, edge.maxY) - Math.max(rect.minY, edge.minY);
    return inX > 0 && inY > 0 ? inX * inY : 0;
  }

  /**
   * True when two screen rects overlap. With `view` ({x, y}: the half-extents
   * of the viewport in tan units) only the part of each rect inside the
   * viewport counts: two labels that meet off screen do not cover each other.
   */
  function screenRectsOverlap(a, b, margin, view) {
    const pad = Number.isFinite(margin) ? margin : LABEL_PLACEMENT.margin;
    const edge = view ? viewEdges(view) : null;
    if (edge) {
      const cut = function (r) {
        return { minX: Math.max(r.minX, edge.minX), maxX: Math.min(r.maxX, edge.maxX), minY: Math.max(r.minY, edge.minY), maxY: Math.min(r.maxY, edge.maxY), poly: r.poly };
      };
      a = cut(a);
      b = cut(b);
      if (a.minX >= a.maxX || a.minY >= a.maxY || b.minX >= b.maxX || b.minY >= b.maxY) {
        return false;
      }
    }
    if (!(a.minX < b.maxX + pad && b.minX < a.maxX + pad && a.minY < b.maxY + pad && b.minY < a.maxY + pad)) {
      return false;
    }
    // The bounds meet. A plane seen at an angle is a slanted quadrilateral
    // whose bounds are much larger than itself: when both shapes are known,
    // they clash only if the shapes (one grown by the margin, both cut to the
    // viewport) really intersect.
    if (a.poly && b.poly && a.poly.length >= 3 && b.poly.length >= 3) {
      let first = a.poly;
      let second = growPolygon(b.poly, pad);
      if (edge) {
        const box = [{ x: edge.minX, y: edge.minY }, { x: edge.maxX, y: edge.minY }, { x: edge.maxX, y: edge.maxY }, { x: edge.minX, y: edge.maxY }];
        first = clipConvexPolygon(first, box);
        second = clipConvexPolygon(second, box);
      }
      return first.length >= 3 && second.length >= 3 && clipConvexPolygon(first, second).length >= 3;
    }
    return true;
  }

  /** Signed area of a polygon (counter-clockwise positive). */
  function polygonSignedArea(poly) {
    let sum = 0;
    for (let i = 0; i < poly.length; i += 1) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      sum += p.x * q.y - q.x * p.y;
    }
    return sum / 2;
  }

  /** A convex polygon moved out from its centroid by `pad` on each axis. */
  function growPolygon(poly, pad) {
    let cx = 0; let cy = 0;
    poly.forEach(function (p) { cx += p.x; cy += p.y; });
    cx /= poly.length; cy /= poly.length;
    return poly.map(function (p) {
      return { x: p.x + Math.sign(p.x - cx) * pad, y: p.y + Math.sign(p.y - cy) * pad };
    });
  }

  /** `subject` clipped to the convex polygon `clip` (Sutherland-Hodgman); degenerate results are short. */
  function clipConvexPolygon(subject, clip) {
    const sign = polygonSignedArea(clip) < 0 ? -1 : 1;
    let out = subject;
    for (let i = 0; i < clip.length && out.length; i += 1) {
      const a = clip[i];
      const b = clip[(i + 1) % clip.length];
      const side = function (p) { return sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)); };
      const input = out;
      out = [];
      for (let j = 0; j < input.length; j += 1) {
        const p = input[j];
        const q = input[(j + 1) % input.length];
        const sp = side(p);
        const sq = side(q);
        if (sq > 0) {
          if (sp <= 0) { out.push({ x: p.x + (q.x - p.x) * sp / (sp - sq), y: p.y + (q.y - p.y) * sp / (sp - sq) }); }
          out.push(q);
        } else if (sp > 0) {
          out.push({ x: p.x + (q.x - p.x) * sp / (sp - sq), y: p.y + (q.y - p.y) * sp / (sp - sq) });
        }
      }
    }
    // Strictly inside only: two shapes that merely touch do not clash.
    return out.length >= 3 && Math.abs(polygonSignedArea(out)) > 1e-9 ? out : [];
  }

  /** Where the rays go: the centre, the four (inset) corners and the two side middles. */
  function labelSamplePoints(rect) {
    const k = 1 - 2 * LABEL_PLACEMENT.inset;
    return [rect.at(0, 0), rect.at(-k, -k), rect.at(k, -k), rect.at(k, k), rect.at(-k, k), rect.at(-k, 0), rect.at(k, 0)];
  }

  /** The near ring only: for a label that must stay next to what it names (a name tag). */
  const LABEL_CANDIDATES_NEAR = [[0, 0.6], [0.6, 0], [-0.6, 0], [0, 1.2], [0.6, 0.6], [-0.6, 0.6]];

  function labelCandidateList(item) {
    if (item.candidates === 'near') {
      return item.allowBelow ? LABEL_CANDIDATES_NEAR.concat(LABEL_CANDIDATES_BELOW.slice(0, 3)) : LABEL_CANDIDATES_NEAR;
    }
    if (Array.isArray(item.candidates) && item.candidates.length) {
      return item.candidates;
    }
    return item.allowBelow ? LABEL_CANDIDATES.concat(LABEL_CANDIDATES_BELOW) : LABEL_CANDIDATES;
  }

  /**
   * solveLabelPlacements(items, context) -> [{ id, dx, dy, x, y, z, clear, blocked, overlaps }]
   * items: { id, home {x,y,z} (world, at the label's pivot), width, height
   *   (world), pivot, priority (lower places first and keeps its home),
   *   current {dx, dy} (the spot it holds now), candidates, allowBelow, gap,
   *   overScene (drawn over the scene: never covered by it, only other labels move it) }
   * context: { eye, forward, isBlocked(eye, point) -> bool, maxRays, view ({x, y}
   *   half-extents of the viewport in tan units; overlaps off screen do not count) }
   * An item may give `right` (a flat world unit vector) when it does not turn
   * to the viewer. With the default candidates, a label no ring spot clears
   * tries the ring again at LABEL_WIDER_STEPS (close range, #651).
   * Items are solved in priority order; each placed one reserves its screen
   * rectangle. An item keeps home when home is clear, else keeps its current
   * spot when that is clear (no jitter), else takes the first clear candidate,
   * else stays where it is. `blocked` counts covered samples up to the first
   * (a covered spot is settled by one); `unknown` means the ray budget ran out.
   */
  function solveLabelPlacements(items, context) {
    const solve = createLabelSolve(items, context);
    solve.step(null);
    return solve.results;
  }

  /**
   * createLabelSolve(items, context) -> { step(shouldStop) -> done, done, results }
   * The same solve as solveLabelPlacements, cut into small units of work so a
   * scene can spread it over several frames (#675): one unit is one ray, or
   * the start of a spot (its screen rect against the labels placed), since a
   * single ray against an instanced city can cost a millisecond.
   * step() runs units until `shouldStop()` returns true (asked after every
   * unit, so each call makes progress) or the solve ends; the next step()
   * resumes where the last one stopped. Units run in exactly the order the
   * one-shot solve runs them, so with the same inputs the final placement is
   * identical, however the work is sliced. `results` is complete once `done`.
   */
  function createLabelSolve(items, context) {
    const eye = context.eye;
    const frame = labelViewFrame(context.forward);
    const isBlocked = typeof context.isBlocked === 'function' ? context.isBlocked : function () { return false; };
    let raysLeft = Number.isFinite(context.maxRays) ? context.maxRays : Infinity;
    const placed = [];
    const results = [];
    const order = items.slice().sort(function (a, b) { return (a.priority || 0) - (b.priority || 0); });
    let index = 0;
    let work = null;

    /** The work of one item: next() runs one unit and returns true once the item is placed. */
    function begin(item) {
      const gap = Number.isFinite(item.gap) ? item.gap : 0.02;
      const stepX = item.width + gap;
      const stepY = item.height + gap;
      // A label that does not turn to the viewer (a wall-fixed banner) states its own right axis.
      const fixedRight = item.right && Number.isFinite(item.right.x) ? item.right : null;
      const right = fixedRight || labelFacingRight(eye, item.home);
      function originFor(dx, dy) {
        return { x: item.home.x + right.x * dx * stepX, y: item.home.y + dy * stepY, z: item.home.z + right.z * dx * stepX };
      }
      /**
       * Starts measuring a spot: its screen rect and the labels it overlaps
       * now; its rays then go one per unit (sampleRay). A spot that already
       * overlaps a label is rejected: no rays spent on it.
       */
      function evaluate(dx, dy) {
        const origin = originFor(dx, dy);
        const rect = labelWorldRect(eye, origin, item.width, item.height, item.pivot, fixedRight);
        const screen = labelScreenRect(eye, frame, rect);
        if (!screen) {
          return { dx: dx, dy: dy, origin: origin, screen: null, blocked: 0, overlaps: 0, offscreen: true, samples: null };
        }
        let overlaps = 0;
        for (let i = 0; i < placed.length; i += 1) {
          if (screenRectsOverlap(screen, placed[i], undefined, context.view)) {
            overlaps += 1;
          }
        }
        return {
          dx: dx, dy: dy, origin: origin, screen: screen, blocked: 0, overlaps: overlaps, offscreen: false, unknown: false,
          // A label drawn over the scene (overScene) is never covered by it: no rays.
          seen: viewShare(screen, context.view), samples: overlaps || item.overScene ? null : labelSamplePoints(rect), sample: 0,
        };
      }
      /**
       * One ray of a spot (one unit of work); true once the spot is settled.
       * The centre goes first and the first covered sample settles it, so a
       * blocked candidate costs one or two rays.
       */
      function sampleRay(entry) {
        if (!entry.samples || entry.blocked || entry.unknown || entry.sample >= entry.samples.length) {
          return true;
        }
        if (raysLeft <= 0) {
          entry.unknown = true;
          return true;
        }
        raysLeft -= 1;
        if (isBlocked(eye, entry.samples[entry.sample])) {
          entry.blocked += 1;
        }
        entry.sample += 1;
        return !!entry.blocked || entry.sample >= entry.samples.length;
      }
      function clear(entry) { return !entry.offscreen && !entry.unknown && !entry.blocked && !entry.overlaps; }
      let home = null;
      let held = null;
      let found = null;
      let list = null;
      // The spot being measured, and what it is: 'home', 'held' or 'candidate'.
      let pending = null;
      let kind = 'home';
      // Close up the ring is too tight: a label a metre from the eye fills
      // much of the view, and one or two of its own sizes do not take it
      // clear of a label further away. The default ring is then walked
      // again at wider steps (#651). 'near' and custom lists stay as asked.
      // Pass 0 walks the list as is, pass w > 0 at LABEL_WIDER_STEPS[w - 1].
      let pass = 0;
      let cursor = 0;
      let passes = 1;
      // With the viewport known, a spot that pushes the label out of sight is
      // no answer: it must show at least half as much of it as home did (minViewShare).
      const keepsSight = function (entry) { return !context.view || entry === home || entry.seen >= home.seen * LABEL_PLACEMENT.minViewShare; };
      const usable = function (entry) { return clear(entry) && keepsSight(entry); };

      function finish(chosen) {
        if (chosen.screen) {
          placed.push(chosen.screen);
        }
        results.push({
          id: item.id, dx: chosen.dx, dy: chosen.dy,
          x: chosen.origin.x, y: chosen.origin.y, z: chosen.origin.z,
          clear: clear(chosen), blocked: chosen.blocked, overlaps: chosen.overlaps, unknown: !!chosen.unknown,
        });
        return true;
      }

      function walkCandidates() {
        list = labelCandidateList(item);
        passes = item.candidates ? 1 : 1 + LABEL_WIDER_STEPS.length;
        return settleIfDone();
      }

      /** Found a spot, walked every one, or out of rays: the item is placed. */
      function settleIfDone() {
        if (found || pass >= passes || raysLeft <= 0) {
          // Nowhere better (or no rays left to know): stay where it is, unless
          // that spot has gone out of sight (the viewer moved), then home.
          return finish(found || (held && keepsSight(held) ? held : home));
        }
        return false;
      }

      /** A spot is measured: what it means depends on which spot it was. */
      function measured(entry) {
        if (kind === 'home') {
          home = entry;
          if (clear(home) || home.offscreen) {
            return finish(home);
          }
          const current = item.current;
          if (current && (current.dx || current.dy)) {
            kind = 'held';
            pending = evaluate(current.dx, current.dy);
            return false;
          }
          return walkCandidates();
        }
        if (kind === 'held') {
          held = entry;
          found = usable(held) ? held : null;
          return walkCandidates();
        }
        if (usable(entry)) {
          found = entry;
        }
        return settleIfDone();
      }

      return {
        next: function () {
          if (!pending && !home) {
            pending = evaluate(0, 0);
          }
          if (pending) {
            if (!sampleRay(pending)) {
              return false;
            }
            const entry = pending;
            pending = null;
            return measured(entry);
          }
          // The next candidate spot; the home spot of a list is skipped for free.
          while (cursor < list.length && !list[cursor][0] && !list[cursor][1]) {
            cursor += 1;
          }
          if (cursor < list.length) {
            const scale = pass ? LABEL_WIDER_STEPS[pass - 1] : 1;
            kind = 'candidate';
            pending = evaluate(list[cursor][0] * scale, list[cursor][1] * scale);
          }
          cursor += 1;
          if (cursor >= list.length) {
            pass += 1;
            cursor = 0;
          }
          return pending ? false : settleIfDone();
        },
      };
    }

    const solve = {
      results: results,
      done: !order.length,
      step: function (shouldStop) {
        while (index < order.length) {
          work = work || begin(order[index]);
          if (work.next()) {
            work = null;
            index += 1;
          }
          if (index < order.length && typeof shouldStop === 'function' && shouldStop()) {
            return false;
          }
        }
        solve.done = true;
        return true;
      },
    };
    return solve;
  }

  /** True when a hit on `object` should not count as covering a label. */
  function ignoredOccluder(object, labelRoots) {
    if (!object || object.isLine || object.isLineSegments || object.isPoints || object.isSprite) {
      return true;
    }
    for (let node = object; node; node = node.parent) {
      if (node.visible === false || labelRoots.has(node) || node.userData?.codexrLabelIgnore) {
        return true;
      }
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    return materials.every(function (material) {
      // Additive glows, beams and halos are light, not matter: text reads through them.
      return !material || material.visible === false || material.colorWrite === false || material.blending === 2
        || (material.transparent && Number(material.opacity) < LABEL_PLACEMENT.minOccluderOpacity);
    });
  }
