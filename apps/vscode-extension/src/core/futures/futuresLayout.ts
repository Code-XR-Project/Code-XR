/**
 * The shared ground plan of the XR `futures` mode (#1006): a squarified
 * treemap (Bruls, Huizing & van Wijk) of the folder tree over the union of
 * every city's paths, in a unit square, so a file stands on the same lot in
 * the base city and in every future. Pure.
 */

/** A lot of the shared ground plan: centre and size in a unit square centred on 0. */
export interface FuturesLot {
    readonly x: number;
    readonly z: number;
    readonly w: number;
    readonly d: number;
    readonly depth: number;
}

export interface FuturesDistrict extends FuturesLot {
    readonly name: string;
    readonly path: string;
}


interface TreeNode {
    readonly name: string;
    readonly path: string;
    readonly folders: Map<string, TreeNode>;
    readonly files: { readonly index: number; readonly weight: number }[];
    weight: number;
}

function newNode(name: string, nodePath: string): TreeNode {
    return { name, path: nodePath, folders: new Map(), files: [], weight: 0 };
}

function buildTree(paths: readonly string[], weights: readonly number[]): TreeNode {
    const tree = newNode('', '');
    paths.forEach((filePath, index) => {
        const parts = filePath.split('/');
        parts.pop();
        let node = tree;
        for (const part of parts) {
            let next = node.folders.get(part);
            if (!next) {
                next = newNode(part, node.path ? `${node.path}/${part}` : part);
                node.folders.set(part, next);
            }
            node = next;
        }
        node.files.push({ index, weight: weights[index] ?? 1 });
    });
    const sum = (node: TreeNode): number => {
        node.weight = node.files.reduce((total, file) => total + file.weight, 0);
        for (const child of node.folders.values()) {
            node.weight += sum(child);
        }
        return node.weight;
    };
    sum(tree);
    return tree;
}

interface Rect { x: number; z: number; w: number; d: number }

function worstRatio(areas: readonly number[], side: number): number {
    const total = areas.reduce((sum, area) => sum + area, 0);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    return Math.max((side * side * max) / (total * total), (total * total) / (side * side * min));
}

/** Squarifies weights into `rect`; returns one rectangle per weight, in order (x, z the min corner). */
export function squarifyFutures(weights: readonly number[], rect: Rect): Rect[] {
    const out: Rect[] = new Array<Rect>(weights.length);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (weights.length === 0 || total <= 0) {
        return out;
    }
    const scale = (rect.w * rect.d) / total;
    const queue = weights.map((weight, index) => ({ index, area: weight * scale })).sort((a, b) => b.area - a.area || a.index - b.index);
    const free = { ...rect };
    let row: { index: number; area: number }[] = [];
    const layoutRow = (): void => {
        const area = row.reduce((sum, item) => sum + item.area, 0);
        const horizontal = free.w >= free.d;
        const thickness = area / Math.max(1e-12, horizontal ? free.d : free.w);
        let offset = 0;
        for (const item of row) {
            const length = item.area / Math.max(1e-12, thickness);
            out[item.index] = horizontal
                ? { x: free.x, z: free.z + offset, w: thickness, d: length }
                : { x: free.x + offset, z: free.z, w: length, d: thickness };
            offset += length;
        }
        if (horizontal) { free.x += thickness; free.w -= thickness; } else { free.z += thickness; free.d -= thickness; }
        row = [];
    };
    for (const item of queue) {
        const side = Math.min(free.w, free.d);
        if (row.length > 0 && worstRatio([...row, item].map((entry) => entry.area), side) > worstRatio(row.map((entry) => entry.area), side)) {
            layoutRow();
        }
        row.push(item);
    }
    if (row.length > 0) {
        layoutRow();
    }
    return out;
}

const DISTRICT_PAD = 0.012;
const LOT_FILL = 0.8;
const MAX_PADDED_DEPTH = 4;

/** One lot per path and one district per folder, in a unit square centred on the origin. */
export function layoutFuturesCity(paths: readonly string[], weights: readonly number[]): { lots: FuturesLot[]; districts: FuturesDistrict[] } {
    const lots: FuturesLot[] = new Array<FuturesLot>(paths.length);
    const districts: FuturesDistrict[] = [];
    const place = (node: TreeNode, rect: Rect, depth: number): void => {
        const folders = [...node.folders.keys()].sort().map((key) => node.folders.get(key) as TreeNode);
        const children: ({ folder: TreeNode } | { file: { index: number; weight: number } })[] = [
            ...folders.map((folder) => ({ folder })),
            ...node.files.map((file) => ({ file })),
        ];
        const rects = squarifyFutures(children.map((child) => ('folder' in child ? child.folder.weight : child.file.weight)), rect);
        children.forEach((child, index) => {
            const r = rects[index];
            if (!r) { return; }
            if ('folder' in child) {
                const pad = depth < MAX_PADDED_DEPTH ? Math.min(DISTRICT_PAD, r.w * 0.12, r.d * 0.12) : 0;
                districts.push({ x: r.x + r.w / 2, z: r.z + r.d / 2, w: r.w, d: r.d, depth, name: child.folder.name, path: child.folder.path });
                place(child.folder, { x: r.x + pad, z: r.z + pad, w: Math.max(1e-6, r.w - 2 * pad), d: Math.max(1e-6, r.d - 2 * pad) }, depth + 1);
            } else {
                lots[child.file.index] = { x: r.x + r.w / 2, z: r.z + r.d / 2, w: r.w * LOT_FILL, d: r.d * LOT_FILL, depth };
            }
        });
    };
    place(buildTree(paths, weights), { x: -0.5, z: -0.5, w: 1, d: 1 }, 0);
    return { lots, districts };
}
