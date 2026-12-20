/**
 * The geometry of the in-chat city (#1106): pure functions, shared by the
 * MCP App view (cityView.mjs) and its unit tests. No DOM here.
 *
 * Districts are folders and buildings are files, as in the XR scene's city:
 * a squarified treemap gives every file a footprint proportional to its
 * lines of code inside its folder's district, and the height comes from the
 * chosen metric. The view projects the result isometrically.
 */

/** Builds the folder tree of the files; `value` is the footprint weight (lines of code, at least 1). */
export function buildTree(files) {
    const root = { name: '', path: '', children: new Map(), files: [], value: 0 };
    for (const file of files) {
        const parts = String(file.p).split('/').filter(Boolean);
        let node = root;
        for (const part of parts.slice(0, -1)) {
            let child = node.children.get(part);
            if (!child) {
                child = { name: part, path: node.path ? `${node.path}/${part}` : part, children: new Map(), files: [], value: 0 };
                node.children.set(part, child);
            }
            node = child;
        }
        node.files.push(file);
    }
    const total = (node) => {
        let sum = 0;
        for (const child of node.children.values()) {
            sum += total(child);
        }
        for (const file of node.files) {
            sum += Math.max(1, Number(file.loc) || 0);
        }
        node.value = sum;
        return sum;
    };
    total(root);
    return collapse(root);
}

/** A folder with a single sub-folder and no files of its own is merged into it (src/main/java/… reads as one district). */
function collapse(node) {
    for (const [key, child] of node.children) {
        node.children.set(key, collapse(child));
    }
    if (node.path && node.files.length === 0 && node.children.size === 1) {
        const only = [...node.children.values()][0];
        return { ...only, name: `${node.name}/${only.name}` };
    }
    return node;
}

function worst(row, side) {
    const sum = row.reduce((acc, item) => acc + item.area, 0);
    if (sum <= 0 || side <= 0) {
        return Infinity;
    }
    let max = -Infinity;
    let min = Infinity;
    for (const item of row) {
        max = Math.max(max, item.area);
        min = Math.min(min, item.area);
    }
    const s2 = side * side;
    const sum2 = sum * sum;
    return Math.max((s2 * max) / sum2, sum2 / (s2 * min));
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk) of `items` ({ value }) in the
 * rectangle; returns [{ item, x, y, w, h }] in the same units.
 */
export function squarify(items, rect) {
    const total = items.reduce((acc, item) => acc + Math.max(0, item.value), 0);
    if (!items.length || total <= 0 || rect.w <= 0 || rect.h <= 0) {
        return [];
    }
    const scale = (rect.w * rect.h) / total;
    const queue = items
        .filter((item) => item.value > 0)
        .map((item) => ({ item, area: item.value * scale }))
        .sort((a, b) => b.area - a.area);
    const placed = [];
    let { x, y, w, h } = rect;
    let row = [];
    const layoutRow = () => {
        const sum = row.reduce((acc, entry) => acc + entry.area, 0);
        if (w >= h) {
            const width = sum / h;
            let offset = y;
            for (const entry of row) {
                const height = entry.area / width;
                placed.push({ item: entry.item, x, y: offset, w: width, h: height });
                offset += height;
            }
            x += width;
            w -= width;
        } else {
            const height = sum / w;
            let offset = x;
            for (const entry of row) {
                const width = entry.area / height;
                placed.push({ item: entry.item, x: offset, y, w: width, h: height });
                offset += width;
            }
            y += height;
            h -= height;
        }
        row = [];
    };
    for (const entry of queue) {
        const side = Math.min(w, h);
        if (row.length === 0 || worst([...row, entry], side) <= worst(row, side)) {
            row.push(entry);
        } else {
            layoutRow();
            row.push(entry);
        }
    }
    if (row.length) {
        layoutRow();
    }
    return placed;
}

/**
 * Lays the tree out on a square ground of `size` units: districts (folders,
 * with their depth) and buildings (files) with footprints. A district keeps a
 * margin so its plinth shows around its buildings.
 */
export function layoutCity(tree, size = 1000) {
    const districts = [];
    const buildings = [];
    const visit = (node, rect, depth) => {
        const margin = Math.min(rect.w, rect.h) * (depth === 0 ? 0.02 : 0.06);
        const inner = { x: rect.x + margin, y: rect.y + margin, w: Math.max(0, rect.w - 2 * margin), h: Math.max(0, rect.h - 2 * margin) };
        if (depth > 0) {
            districts.push({ path: node.path, name: node.name, depth, x: rect.x, y: rect.y, w: rect.w, h: rect.h });
        }
        const items = [
            ...[...node.children.values()].map((child) => ({ kind: 'folder', node: child, value: child.value })),
            ...node.files.map((file) => ({ kind: 'file', file, value: Math.max(1, Number(file.loc) || 0) })),
        ];
        for (const cell of squarify(items, inner)) {
            if (cell.item.kind === 'folder') {
                visit(cell.item.node, cell, depth + 1);
            } else {
                const inset = Math.min(cell.w, cell.h) * 0.12;
                buildings.push({
                    file: cell.item.file,
                    depth: depth + 1,
                    x: cell.x + inset,
                    y: cell.y + inset,
                    w: Math.max(0.5, cell.w - 2 * inset),
                    h: Math.max(0.5, cell.h - 2 * inset),
                });
            }
        }
    };
    visit(tree, { x: 0, y: 0, w: size, h: size }, 0);
    return { size, districts, buildings };
}

/** Height of a building for a metric value: square-root scaled to the tallest, with a floor so flat files stay visible. */
export function heightOf(value, max, tallest = 260, floor = 6) {
    const v = Math.max(0, Number(value) || 0);
    if (!max || max <= 0) {
        return floor;
    }
    return floor + (tallest - floor) * Math.sqrt(Math.min(v, max) / max);
}

/**
 * Isometric projection of a ground point (gx, gz) at height y, after a
 * rotation `yaw` (radians) around the city's centre. Returns screen
 * coordinates and the depth used for painter's ordering (larger = nearer).
 */
export function project(gx, gz, y, view) {
    const c = view.size / 2;
    const dx = gx - c;
    const dz = gz - c;
    const cos = Math.cos(view.yaw);
    const sin = Math.sin(view.yaw);
    const rx = dx * cos - dz * sin;
    const rz = dx * sin + dz * cos;
    return {
        x: view.cx + (rx - rz) * 0.866 * view.scale,
        y: view.cy + (rx + rz) * 0.5 * view.scale - y * view.scale,
        depth: rx + rz,
    };
}

/** Which of a box's four side faces face the viewer after the rotation (outward normal toward +x+z on screen depth). */
export function visibleSides(yaw) {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // Side normals in ground space: -z (north), +x (east), +z (south), -x (west).
    const normals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    return normals.map(([nx, nz]) => (nx * cos - nz * sin) + (nx * sin + nz * cos) > 1e-9);
}

/** A colour ramp from good (0) to bad (1): steel blue → amber → red, as hsl. */
export function rampColour(t) {
    const v = Math.max(0, Math.min(1, Number(t) || 0));
    const hue = 210 - 210 * v;
    const saturation = 45 + 25 * v;
    return `hsl(${hue.toFixed(0)}, ${saturation.toFixed(0)}%, 52%)`;
}

/** A stable colour per language. */
export function languageColour(language) {
    let hash = 0;
    for (const ch of String(language || '?')) {
        hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    }
    return `hsl(${hash % 360}, 42%, 55%)`;
}

export function pointInPolygon(x, y, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i];
        const b = points[j];
        if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
            inside = !inside;
        }
    }
    return inside;
}
