/** Types of cityLayout.js, for the core (src/core/agent-flow/agentFlowLayout.ts). */
export interface LayoutInput {
    path: string;
    weight: number;
}

export interface LayoutRect {
    x: number;
    z: number;
    w: number;
    d: number;
    /** Elevation: a building's base, or the bottom of a district's plate (metres). */
    y?: number;
}

export interface CityLayout {
    files: Map<string, LayoutRect>;
    districts: Array<LayoutRect & { path: string; depth: number }>;
    /** The strip reserved for files outside the base layout, when any were placed. */
    extraStrip: LayoutRect | null;
    /** The rise of one folder level (metres). */
    plateHeight: number;
    /** The files of the city itself (not of the strip), in their order: a rebuild keeps this choice. */
    basePaths: string[];
    /** Metres per unit of side on each axis; null without a base city. */
    scale: { sx: number; sz: number } | null;
}

export function layoutCity(
    base: LayoutInput[],
    extra: LayoutInput[] | undefined,
    box: { width: number; depth: number },
    reserveStrip?: boolean,
    limit?: { sx: number; sz: number } | null,
): CityLayout;
