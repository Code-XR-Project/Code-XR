/**
 * Coverage report readers for the city climate's sunshine (#990): LCOV,
 * Cobertura XML, Istanbul JSON (full and summary) and JaCoCo XML, each
 * reduced to covered / total lines per file. Pure string in, entries out;
 * no XML or JSON library beyond JSON.parse (the formats are regular enough
 * for a careful scan, and a malformed entry is skipped, never thrown).
 */
import type { CoverageFormat, CoverageReport } from './climateModels';

type Entries = CoverageReport['entries'];

/** LCOV: `SF:<path>` ... `LF:<lines found>` `LH:<lines hit>` ... `end_of_record`; DA lines when LF/LH are absent. */
export function parseLcov(text: string): Entries {
    const entries: Entries = [];
    let file: string | null = null;
    let found = -1;
    let hit = -1;
    let daTotal = 0;
    let daHit = 0;
    const flush = (): void => {
        if (file) {
            const total = found >= 0 ? found : daTotal;
            const covered = hit >= 0 ? hit : daHit;
            if (total > 0) { entries.push({ path: file, covered: Math.min(covered, total), total }); }
        }
        file = null; found = -1; hit = -1; daTotal = 0; daHit = 0;
    };
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('SF:')) { flush(); file = line.slice(3).trim(); }
        else if (line.startsWith('LF:')) { found = Number(line.slice(3)) || 0; }
        else if (line.startsWith('LH:')) { hit = Number(line.slice(3)) || 0; }
        else if (line.startsWith('DA:')) {
            const parts = line.slice(3).split(',');
            daTotal += 1;
            if (Number(parts[1]) > 0) { daHit += 1; }
        } else if (line === 'end_of_record') { flush(); }
    }
    flush();
    return entries;
}

function attribute(tag: string, name: string): string | null {
    const match = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag) ?? new RegExp(`\\s${name}\\s*=\\s*'([^']*)'`).exec(tag);
    return match ? decodeXml(match[1]) : null;
}

function decodeXml(value: string): string {
    return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** Lines and covered lines of one `<class>`, or its line-rate on a nominal 100 lines. */
function coberturaClass(attributes: string, body: string): { covered: number; total: number } {
    // Only the class's own <lines>, not the per-method copies of the same rows.
    const own = body.replace(/<methods>[\s\S]*?<\/methods>/g, '');
    let total = 0;
    let covered = 0;
    for (const line of own.matchAll(/<line\b([^>]*)\/?>/g)) {
        total += 1;
        if (Number(attribute(line[1], 'hits')) > 0) { covered += 1; }
    }
    if (total) { return { covered, total }; }
    // Some writers only give the rate: keep it, on a nominal 100 lines.
    const rate = Number(attribute(attributes, 'line-rate'));
    return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? { covered: Math.round(rate * 100), total: 100 } : { covered: 0, total: 0 };
}

/**
 * Cobertura (coverage.py `coverage xml`, .NET coverlet, istanbul's
 * `cobertura` reporter): `<class filename="...">` with `<line hits="n">`
 * rows. A file split across several classes is summed; `<source>` roots are
 * returned so the caller can resolve relative names.
 */
export function parseCobertura(text: string): { entries: Entries; sources: string[] } {
    const source = String(text);
    const sources = Array.from(source.matchAll(/<source>([^<]*)<\/source>/g)).map((match) => decodeXml(match[1]).trim()).filter(Boolean);
    const byFile = new Map<string, { covered: number; total: number }>();
    const classPattern = /<class\b([^>]*?)(\/>|>([\s\S]*?)<\/class>)/g;
    for (const match of source.matchAll(classPattern)) {
        const filename = attribute(match[1], 'filename');
        if (!filename) { continue; }
        const { covered, total } = coberturaClass(match[1], match[3] ?? '');
        if (!total) { continue; }
        const entry = byFile.get(filename) ?? { covered: 0, total: 0 };
        entry.covered += covered;
        entry.total += total;
        byFile.set(filename, entry);
    }
    return { entries: Array.from(byFile, ([path, value]) => ({ path, ...value })), sources };
}

/** JaCoCo: `<package name="com/acme">` / `<sourcefile name="Foo.java">` / `<counter type="LINE" missed covered>`. */
export function parseJacoco(text: string): Entries {
    const entries: Entries = [];
    for (const pkg of String(text).matchAll(/<package\b([^>]*)>([\s\S]*?)<\/package>/g)) {
        const name = (attribute(pkg[1], 'name') ?? '').replace(/^\/+|\/+$/g, '');
        for (const file of pkg[2].matchAll(/<sourcefile\b([^>]*)>([\s\S]*?)<\/sourcefile>/g)) {
            const fileName = attribute(file[1], 'name');
            const counter = Array.from(file[2].matchAll(/<counter\b([^>]*)\/?>/g)).find((match) => attribute(match[1], 'type') === 'LINE');
            if (!fileName || !counter) { continue; }
            const missed = Number(attribute(counter[1], 'missed')) || 0;
            const covered = Number(attribute(counter[1], 'covered')) || 0;
            if (missed + covered > 0) { entries.push({ path: name ? `${name}/${fileName}` : fileName, covered, total: missed + covered }); }
        }
    }
    return entries;
}

type IstanbulRecord = { s?: Record<string, number>; lines?: { total?: number; covered?: number }; path?: string };

/** One file of an Istanbul report: a summary row (lines) or a full one (statements). */
function istanbulEntry(key: string, value: unknown): { entry: Entries[number]; summary: boolean } | null {
    if (!value || typeof value !== 'object') { return null; }
    const record = value as IstanbulRecord;
    return record.lines && typeof record.lines === 'object' ? istanbulSummary(key, record.lines) : istanbulStatements(key, record);
}

function istanbulSummary(key: string, lines: { total?: number; covered?: number }): { entry: Entries[number]; summary: boolean } | null {
    const total = Number(lines.total) || 0;
    const covered = Number(lines.covered) || 0;
    return total > 0 ? { entry: { path: key, covered: Math.min(covered, total), total }, summary: true } : null;
}

function istanbulStatements(key: string, record: IstanbulRecord): { entry: Entries[number]; summary: boolean } | null {
    const hits = record.s && typeof record.s === 'object' ? Object.values(record.s).map(Number) : [];
    if (!hits.length) { return null; }
    const path = typeof record.path === 'string' ? record.path : key;
    return { entry: { path, covered: hits.filter((hit) => hit > 0).length, total: hits.length }, summary: false };
}

/**
 * Istanbul `coverage-final.json` ({ path: { s: { id: hits }, statementMap } })
 * by statements (Istanbul's line counts are derived from them), or
 * `coverage-summary.json` ({ path: { lines: { total, covered } }, total }).
 */
export function parseIstanbul(text: string): { entries: Entries; format: 'istanbul' | 'istanbul-summary' } | null {
    let data: unknown;
    try { data = JSON.parse(String(text)); } catch { return null; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { return null; }
    const entries: Entries = [];
    let summary = false;
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
        const entry = key === 'total' ? null : istanbulEntry(key, value);
        if (entry) {
            summary = summary || entry.summary;
            entries.push(entry.entry);
        }
    }
    return { entries, format: summary ? 'istanbul-summary' : 'istanbul' };
}

/** Reads a report whatever its format, from its name and its first bytes; null when it is none of them. */
export function parseCoverageReport(fileName: string, text: string): { format: CoverageFormat; entries: Entries; sources: string[] } | null {
    const name = fileName.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
    const head = String(text).slice(0, 4096);
    if (name.endsWith('.info') || /^\s*(TN:|SF:)/m.test(head)) {
        return { format: 'lcov', entries: parseLcov(text), sources: [] };
    }
    if (name.endsWith('.json')) {
        const istanbul = parseIstanbul(text);
        return istanbul ? { format: istanbul.format, entries: istanbul.entries, sources: [] } : null;
    }
    if (/<report\b/.test(head) && /jacoco/i.test(head + name)) {
        return { format: 'jacoco', entries: parseJacoco(text), sources: [] };
    }
    if (/<coverage\b/.test(head)) {
        const cobertura = parseCobertura(text);
        return { format: 'cobertura', entries: cobertura.entries, sources: cobertura.sources };
    }
    return null;
}
