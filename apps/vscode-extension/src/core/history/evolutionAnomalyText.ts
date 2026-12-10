/**
 * The wording of project-evolution anomalies (#622): locale-independent
 * numbers and the short path forms the one-line explanations use. Split out
 * of evolutionAnomalies.ts, which owns the statistics.
 */

export function ratioText(value: number, typical: number, noun: string): string {
    if (!(typical > 0)) { return ''; }
    const ratio = value / typical;
    return ratio >= 1.5 ? `, ${ratio.toFixed(1)}x the usual ${noun}` : '';
}

/** 1240 -> "1,240", independent of the host's locale. */
export function formatInt(value: number): string {
    const rounded = Math.round(Math.abs(value));
    const digits = String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return value < 0 && rounded ? `-${digits}` : digits;
}

export function plural(count: number, noun: string): string {
    return `${formatInt(count)} ${noun}${count === 1 ? '' : 's'}`;
}

export function baseName(file: string): string {
    const parts = String(file).split('/');
    return parts[parts.length - 1] || file;
}

/**
 * "code_analysis/commands/.../a.ts -> features/commands/.../a.ts": up to two
 * folders where the paths differ, then the file name (the shared folders in
 * between collapse to "...").
 */
export function describeMove(from: string, to: string): string {
    const a = String(from).split('/').filter(Boolean);
    const b = String(to).split('/').filter(Boolean);
    let shared = 1;
    while (shared < a.length && shared < b.length && a[a.length - 1 - shared] === b[b.length - 1 - shared]) {
        shared += 1;
    }
    const side = (parts: string[]) => {
        const differing = parts.slice(0, parts.length - shared).slice(-2);
        return differing.concat(shared > 1 ? ['...'] : [], parts.slice(-1)).join('/');
    };
    return `${side(a)} -> ${side(b)}`;
}

export function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
