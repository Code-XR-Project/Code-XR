import { t } from '../../shared/i18n/i18n.ts';

/**
 * The launch animation's model (#403): when it plays, how the analysis
 * progress reads, how the open folder becomes a city of buildings, where
 * the camera is and how a point of that city lands on the screen. No DOM
 * and no clock of its own, so it is unit-tested in Node
 * (test/launchModel.test.ts); launchAnimation.ts only draws what this says.
 */

/** The animation plays for the first automatic analysis that starts this long after the window opened, at most. */
export const LAUNCH_WINDOW_MS = 45_000;
/** It never lasts longer than this, whatever the analysis does. */
export const MAX_DURATION_MS = 12_000;
/** The finished city holds this long before the lenses open. */
export const FINISH_BEAT_MS = 900;
/** The "headset" exit: the two lenses widen until the workbench shows through. */
export const EXIT_MS = 1100;
/** A skip (any key, click or touch) fades this fast. */
export const SKIP_MS = 180;
/** The fade-in. */
export const ENTER_MS = 500;
/** One building takes this long to rise. */
export const RISE_MS = 650;
/** Buildings that become due together start this far apart, so they rise as a wave. */
export const RISE_STAGGER_MS = 22;
/** The city never draws more buildings than this, sampled evenly from the folder's files. */
export const MAX_BUILDINGS = 168;
/** The title of the core's analysis progress (executePython.ts). */
export const ANALYSIS_PROGRESS_TITLE = 'Code-XR Analysis';

export interface LaunchGate {
    /** The `workbench.startupAnimation` setting. */
    readonly enabled: boolean;
    /** The analysis was started by the folder opening, not by the person. */
    readonly automatic: boolean;
    /** Milliseconds since the window's renderer started. */
    readonly sinceStartMs: number;
    readonly alreadyPlayed: boolean;
}

/** Only once per window, only for the analysis of the folder the IDE opened with. */
export function shouldPlayLaunchAnimation(gate: LaunchGate): boolean {
    return gate.enabled && gate.automatic && !gate.alreadyPlayed && gate.sinceStartMs >= 0 && gate.sinceStartMs <= LAUNCH_WINDOW_MS;
}

export interface CountedProgress {
    readonly current: number;
    readonly total: number;
    readonly percent: number;
    /** The file just analysed (its base name), when the backend named one. */
    readonly file: string | null;
}

export interface AnalysisStep {
    /** What the analysis is doing, as one short line. */
    readonly text: string;
    /** Present while the backend counts files ("242/399 (60%) - file.ts"). */
    readonly counted: CountedProgress | null;
}

const COUNTED = /^\s*(\d+)\s*\/\s*(\d+)\s*\((\d+(?:\.\d+)?)%\)\s*(?:-\s*(.*))?$/;

/**
 * Reads one progress message of the analysis. The backend's counted lines
 * become "Analysing file 242 of 399" plus the file; anything else (the
 * set-up steps) is kept as it is, trailing dots and all.
 */
export function readAnalysisStep(message: string | undefined): AnalysisStep | null {
    const text = (message ?? '').trim();
    if (text === '') {
        return null;
    }
    const match = COUNTED.exec(text);
    if (!match) {
        return { text, counted: null };
    }
    const current = Number(match[1]);
    const total = Number(match[2]);
    if (!(total > 0)) {
        return { text, counted: null };
    }
    const percent = Math.max(0, Math.min(100, Number(match[3])));
    const rawFile = (match[4] ?? '').trim();
    const file = rawFile === '' || rawFile === 'Processing file...' ? null : baseName(rawFile);
    return {
        text: t('launch.fileOf', { current: Math.min(current, total), total }),
        counted: { current: Math.min(current, total), total, percent, file },
    };
}

/** `list[index]`, which the caller knows is there (an index it computed from the list itself). */
export function itemAt<T>(list: readonly T[], index: number): T {
    const value = list[index];
    if (value === undefined) {
        throw new RangeError(`No item at ${index} of ${list.length}`);
    }
    return value;
}

export function baseName(path: string): string {
    const parts = path.split(/[\\/]/).filter((part) => part !== '');
    return parts.at(-1) ?? path;
}

/** The share of the city that stands: the real progress, or a slow ambient rise while the backend has not counted yet. */
export function cityFraction(counted: CountedProgress | null, elapsedMs: number, finished: boolean): number {
    if (finished) {
        return 1;
    }
    const real = counted ? counted.current / counted.total : 0;
    return Math.max(real, ambientFraction(elapsedMs));
}

/** Up to a quarter of the city rises on time alone, easing out, so a backend that is slow to count still shows a city. */
export function ambientFraction(elapsedMs: number): number {
    const t = clamp01((elapsedMs - ENTER_MS) / (MAX_DURATION_MS - ENTER_MS));
    return 0.25 * easeOutCubic(t);
}

// ---------------------------------------------------------------- the city

export interface Building {
    readonly name: string;
    readonly path: string;
    readonly district: number;
    /** Centre of the footprint on the floor (y = 0). */
    readonly x: number;
    readonly z: number;
    readonly w: number;
    readonly d: number;
    /** Full height, in floor units. */
    readonly h: number;
    /** 0-1: which colour of the palette it wears, as the XR city colours a metric. */
    readonly tone: number;
    /** Its place in the order buildings rise when the progress names no file. */
    readonly order: number;
}

export interface District {
    readonly name: string;
    readonly x: number;
    readonly z: number;
    readonly w: number;
    readonly d: number;
}

export interface Arc {
    readonly from: number;
    readonly to: number;
}

export interface City {
    readonly buildings: readonly Building[];
    readonly districts: readonly District[];
    /** Dependency-like arcs between two buildings, drawn once both stand. */
    readonly arcs: readonly Arc[];
    /** Half the city's diagonal: what the camera frames. */
    readonly radius: number;
}

/** File extensions the analysis measures (a generous list: it only shapes the picture). */
const SOURCE_EXTENSIONS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'kts', 'scala', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'go', 'rs', 'rb', 'php',
    'swift', 'm', 'mm', 'lua', 'dart', 'r', 'jl', 'pl', 'sh', 'vue', 'svelte', 'html', 'css', 'scss', 'sql', 'erl', 'ex', 'exs', 'hs', 'fs', 'f90', 'zig', 'sol', 'gd',
]);

export function isSourceFile(path: string): boolean {
    const name = baseName(path);
    const dot = name.lastIndexOf('.');
    return dot > 0 && SOURCE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** A stable 0-1 value per string (FNV-1a), so a folder always builds the same city. */
export function hashUnit(text: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) / 0x100000000;
}

/** Up to `max` items, spread evenly over the list (first and last kept). */
export function sampleEvenly<T>(items: readonly T[], max: number): T[] {
    if (items.length <= max) {
        return [...items];
    }
    if (max <= 1) {
        return items.slice(0, Math.max(0, max));
    }
    const out: T[] = [];
    for (let i = 0; i < max; i++) {
        out.push(itemAt(items, Math.round((i * (items.length - 1)) / (max - 1))));
    }
    return out;
}

/** How many leading folders every path shares (`src/` alone would make a one-district city). */
export function sharedFolderDepth(paths: readonly string[]): number {
    const split = paths.map((path) => path.split('/').slice(0, -1));
    const first = split[0] ?? [];
    let depth = 0;
    while (depth < first.length && split.every((folders) => folders.length > depth && folders[depth] === first[depth])) {
        depth++;
    }
    return depth;
}

const CELL = 1;
const DISTRICT_PAD = 0.35;
const DISTRICT_GAP = 0.9;
/** A city of this many anonymous buildings stands in when the folder lists nothing measurable. */
const PLACEHOLDER_COUNT = 72;

/**
 * Lays the folder's files out as the XR "city": one district per top-level
 * folder (the root's own files share one), a square grid of buildings in
 * each, and the districts packed in rows, largest first, centred on the
 * origin. Heights and colours come from a hash of the path: the metrics do
 * not exist yet, the animation only promises their shape.
 */
export function layoutCity(files: readonly string[], max = MAX_BUILDINGS): City {
    const sources = files.filter(isSourceFile);
    const picked = sampleEvenly(sources.length > 0 ? sources : files, max);
    const paths = picked.length > 0 ? picked : Array.from({ length: PLACEHOLDER_COUNT }, (_, i) => `file-${i}`);

    const groups = new Map<string, string[]>();
    const shared = sharedFolderDepth(paths);
    for (const path of paths) {
        const segments = path.split('/');
        const key = segments.length > shared + 1 ? segments.slice(0, shared + 1).join('/') : '.';
        const group = groups.get(key);
        if (group) {
            group.push(path);
        } else {
            groups.set(key, [path]);
        }
    }
    const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

    // Each district's footprint: a near-square grid.
    const blocks = ordered.map(([name, members]) => {
        const cols = Math.ceil(Math.sqrt(members.length));
        const rows = Math.ceil(members.length / cols);
        return { name, members, cols, rows, w: cols * CELL + DISTRICT_PAD * 2, d: rows * CELL + DISTRICT_PAD * 2 };
    });

    // Shelf packing to a near-square city.
    const area = blocks.reduce((sum, block) => sum + (block.w + DISTRICT_GAP) * (block.d + DISTRICT_GAP), 0);
    const targetWidth = Math.max(blocks[0]?.w ?? 1, Math.sqrt(area) * 1.08);
    const placed: { block: (typeof blocks)[number]; left: number; top: number }[] = [];
    let cursorX = 0;
    let cursorZ = 0;
    let rowDepth = 0;
    for (const block of blocks) {
        if (cursorX > 0 && cursorX + block.w > targetWidth) {
            cursorX = 0;
            cursorZ += rowDepth + DISTRICT_GAP;
            rowDepth = 0;
        }
        placed.push({ block, left: cursorX, top: cursorZ });
        cursorX += block.w + DISTRICT_GAP;
        rowDepth = Math.max(rowDepth, block.d);
    }
    const width = Math.max(...placed.map((p) => p.left + p.block.w));
    const depth = Math.max(...placed.map((p) => p.top + p.block.d));
    const offsetX = -width / 2;
    const offsetZ = -depth / 2;

    const districts: District[] = [];
    const buildings: Building[] = [];
    placed.forEach(({ block, left, top }, districtIndex) => {
        // Rows centred when the last one is short.
        const x0 = offsetX + left;
        const z0 = offsetZ + top;
        districts.push({ name: block.name, x: x0 + block.w / 2, z: z0 + block.d / 2, w: block.w, d: block.d });
        block.members.forEach((path, i) => {
            const col = i % block.cols;
            const row = Math.floor(i / block.cols);
            const a = hashUnit(path);
            const b = hashUnit(`${path}#tone`);
            const c = hashUnit(`${path}#size`);
            const foot = 0.56 + 0.2 * c;
            buildings.push({
                name: baseName(path),
                path,
                district: districtIndex,
                x: x0 + DISTRICT_PAD + col * CELL + CELL / 2,
                z: z0 + DISTRICT_PAD + row * CELL + CELL / 2,
                w: foot,
                d: foot,
                // A few towers among many low blocks, as a real project's lines are spread.
                h: 0.35 + 3.4 * a ** 2.2,
                tone: b,
                order: 0,
            });
        });
    });

    // The rise order interleaves the districts, so the whole city grows at once.
    const order = buildings.map((_, i) => i).sort((i, j) => hashUnit(`${itemAt(buildings, i).path}#order`) - hashUnit(`${itemAt(buildings, j).path}#order`));
    const withOrder = buildings.map((building, i) => ({ ...building, order: order.indexOf(i) }));

    return { buildings: withOrder, districts, arcs: chooseArcs(withOrder), radius: Math.hypot(width, depth) / 2 };
}

/** About one arc per twelve buildings (twelve at most), each joining two different districts when there are several. */
export function chooseArcs(buildings: readonly Building[]): Arc[] {
    const count = Math.min(12, Math.floor(buildings.length / 12));
    const arcs: Arc[] = [];
    const seen = new Set<string>();
    const districts = new Set(buildings.map((b) => b.district)).size;
    for (let k = 0; k < count * 4 && arcs.length < count; k++) {
        const from = Math.floor(hashUnit(`arc-from-${k}`) * buildings.length);
        const to = Math.floor(hashUnit(`arc-to-${k}`) * buildings.length);
        const key = from < to ? `${from}-${to}` : `${to}-${from}`;
        if (from === to || seen.has(key) || (districts > 1 && itemAt(buildings, from).district === itemAt(buildings, to).district)) {
            continue;
        }
        seen.add(key);
        arcs.push({ from, to });
    }
    return arcs;
}

/**
 * Which buildings start rising now: the one the progress names first (the
 * city is the person's own project), then the next in the rise order until
 * `target` stand.
 */
export function buildingsToRaise(city: City, risen: ReadonlySet<number>, target: number, file: string | null): number[] {
    const out: number[] = [];
    const goal = Math.min(city.buildings.length, Math.max(0, Math.round(target)));
    let count = risen.size;
    if (file) {
        const named = city.buildings.findIndex((b, i) => b.name === file && !risen.has(i));
        if (named >= 0) {
            out.push(named);
            count++;
        }
    }
    if (count >= goal) {
        return out;
    }
    const byOrder = city.buildings.map((_, i) => i).sort((a, b) => itemAt(city.buildings, a).order - itemAt(city.buildings, b).order);
    for (const index of byOrder) {
        if (count >= goal) {
            break;
        }
        if (!risen.has(index) && !out.includes(index)) {
            out.push(index);
            count++;
        }
    }
    return out;
}

// ---------------------------------------------------------------- camera

export interface Camera {
    /** Orbit angle around the city's centre, radians. */
    readonly yaw: number;
    /** Angle above the floor, radians. */
    readonly pitch: number;
    readonly distance: number;
}

export interface Viewport {
    /** The screen point the city's centre projects to. */
    readonly cx: number;
    readonly cy: number;
    /** Focal length in pixels. */
    readonly f: number;
}

export interface ScreenPoint {
    readonly x: number;
    readonly y: number;
    /** Distance along the view axis (bigger is farther). */
    readonly depth: number;
}

/** A slow orbit and dolly over the whole animation; frozen at its middle with reduced motion. */
export function cameraAt(elapsedMs: number, radius: number, reducedMotion = false): Camera {
    const t = reducedMotion ? 0.5 : clamp01(elapsedMs / MAX_DURATION_MS);
    const eased = easeInOutSine(t);
    const r = Math.max(radius, 3);
    return {
        yaw: -0.62 + 0.9 * eased,
        pitch: 0.5 - 0.06 * eased,
        distance: r * (2.75 - 0.4 * easeOutCubic(t)),
    };
}

/** Projects a world point (y up, the camera looking at the origin) to the screen, or null behind the near plane. */
export function project(x: number, y: number, z: number, camera: Camera, view: Viewport): ScreenPoint | null {
    const cosP = Math.cos(camera.pitch);
    const sinP = Math.sin(camera.pitch);
    const sinY = Math.sin(camera.yaw);
    const cosY = Math.cos(camera.yaw);
    // Camera position on its orbit.
    const px = sinY * cosP * camera.distance;
    const py = sinP * camera.distance;
    const pz = cosY * cosP * camera.distance;
    const vx = x - px;
    const vy = y - py;
    const vz = z - pz;
    // forward = -position / distance; right = (cosY, 0, -sinY); up = right x forward.
    const fx = -sinY * cosP;
    const fy = -sinP;
    const fz = -cosY * cosP;
    const rx = cosY;
    const rz = -sinY;
    const ux = -sinY * sinP;
    const uy = cosP;
    const uz = -cosY * sinP;
    const depth = vx * fx + vy * fy + vz * fz;
    if (depth < 0.2) {
        return null;
    }
    const cxv = vx * rx + vz * rz;
    const cyv = vx * ux + vy * uy + vz * uz;
    return { x: view.cx + (view.f * cxv) / depth, y: view.cy - (view.f * cyv) / depth, depth };
}

export interface ScreenBox {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

/**
 * The viewport that fits the whole city, at its full height, inside `box`
 * (the screen between the title and the status), centred in it. It follows
 * the orbit, so the city never spills over the words, whatever its shape.
 */
export function fitViewport(city: City, camera: Camera, box: ScreenBox, maxF = Infinity): Viewport {
    const xs = city.buildings.flatMap((b) => [b.x - b.w / 2, b.x + b.w / 2]).concat(city.districts.flatMap((d) => [d.x - d.w / 2, d.x + d.w / 2]));
    const zs = city.buildings.flatMap((b) => [b.z - b.d / 2, b.z + b.d / 2]).concat(city.districts.flatMap((d) => [d.z - d.d / 2, d.z + d.d / 2]));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const top = Math.max(0, ...city.buildings.map((b) => b.h));
    const unit: Viewport = { cx: 0, cy: 0, f: 1 };
    let left = Infinity;
    let right = -Infinity;
    let up = Infinity;
    let down = -Infinity;
    for (const x of [minX, maxX]) {
        for (const z of [minZ, maxZ]) {
            for (const y of [0, top]) {
                const point = project(x, y, z, camera, unit);
                if (point) {
                    left = Math.min(left, point.x);
                    right = Math.max(right, point.x);
                    up = Math.min(up, point.y);
                    down = Math.max(down, point.y);
                }
            }
        }
    }
    const boxWidth = Math.max(1, box.right - box.left);
    const boxHeight = Math.max(1, box.bottom - box.top);
    if (!Number.isFinite(left) || right - left <= 0 || down - up <= 0) {
        return { cx: (box.left + box.right) / 2, cy: (box.top + box.bottom) / 2, f: boxHeight };
    }
    const f = Math.min(boxWidth / (right - left), boxHeight / (down - up), maxF);
    return {
        cx: (box.left + box.right) / 2 - (f * (left + right)) / 2,
        cy: (box.top + box.bottom) / 2 - (f * (up + down)) / 2,
        f,
    };
}

/** Where the floor meets the sky on screen. */
export function horizonY(camera: Camera, view: Viewport): number {
    return view.cy - view.f * Math.tan(camera.pitch);
}

/** The camera position, to tell which faces of a box it sees. */
export function cameraPosition(camera: Camera): { readonly x: number; readonly y: number; readonly z: number } {
    const cosP = Math.cos(camera.pitch);
    return { x: Math.sin(camera.yaw) * cosP * camera.distance, y: Math.sin(camera.pitch) * camera.distance, z: Math.cos(camera.yaw) * cosP * camera.distance };
}

// ---------------------------------------------------------------- colour and easing

export interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

/** A design token's value (`#rgb`, `#rrggbb`, `rgb(r g b)` or `rgb(r, g, b)`), or null. */
export function parseColor(value: string): Rgb | null {
    const text = value.trim();
    let match = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
    if (match) {
        const short = (index: number): number => parseInt((match?.[index] ?? '0').repeat(2), 16);
        return { r: short(1), g: short(2), b: short(3) };
    }
    match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text);
    if (match) {
        const hex = match[1] ?? '000000';
        return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
    }
    match = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(text);
    if (match) {
        return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
    }
    return null;
}

/** Mixes `a` towards `b` by `t` (0 keeps a). */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
    const k = clamp01(t);
    return { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k };
}

export function css(color: Rgb, alpha = 1): string {
    return `rgb(${Math.round(color.r)} ${Math.round(color.g)} ${Math.round(color.b)} / ${Math.round(clamp01(alpha) * 1000) / 1000})`;
}

export function clamp01(value: number): number {
    return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function easeOutCubic(t: number): number {
    const k = 1 - clamp01(t);
    return 1 - k * k * k;
}

export function easeInOutSine(t: number): number {
    return -(Math.cos(Math.PI * clamp01(t)) - 1) / 2;
}

/** A small overshoot, so a building settles rather than stops. */
export function easeOutBack(t: number): number {
    const k = clamp01(t);
    const c1 = 1.25;
    const c3 = c1 + 1;
    return 1 + c3 * (k - 1) ** 3 + c1 * (k - 1) ** 2;
}
