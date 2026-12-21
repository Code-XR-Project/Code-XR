// == futuresRuntime.js | cityLayout (assembled per manifest.json; see COMPONENTS.md) ==
  // Where each city stands on the table. The ground plan itself (one lot per
  // file, shared by every city) comes from the server (futuresScene.ts), in
  // a unit square: here each city is that square scaled into its slot of the
  // row. Pure: plain numbers in, slots out (tested in Node).

  /** The row of `count` cities: { size, scale, maxHeight, slots: [{ x, z }] } (root coordinates). */
  function slotLayout(count) {
    var n = Math.max(1, Math.min(MAX_FUTURES + 1, Number(count) || 1));
    var size = Math.min(ROW.maxDepth, (ROW.width - (n - 1) * ROW.gap) / n);
    var span = n * size + (n - 1) * ROW.gap;
    var slots = [];
    for (var i = 0; i < n; i += 1) {
      slots.push({ x: -span / 2 + size / 2 + i * (size + ROW.gap), z: ROW.z });
    }
    var scale = size / ROW.maxDepth;
    return {
      size: size,
      slots: slots,
      // Lower skylines in smaller cities, but never flat.
      maxHeight: Math.max(0.16, HEIGHT.max * Math.sqrt(scale)),
      plaqueWidth: Math.min(PLAQUE.maxWidth, size * 0.98)
    };
  }

  /** A lot of the unit ground plan placed in a slot: centre and size in root coordinates. */
  function placeLot(lot, slot, size) {
    return { x: slot.x + lot.x * size, z: slot.z + lot.z * size, w: lot.w * size, d: lot.d * size };
  }

  /** Building height in metres from the dataset's normalised height. */
  function buildingHeight(normalised, maxHeight) {
    var value = Math.max(0, Math.min(1, Number(normalised) || 0));
    return HEIGHT.min + (maxHeight - HEIGHT.min) * value;
  }

  function plateBaseY(depth) { return depth * HEIGHT.plateStep; }
