import * as fs from 'fs';
import * as path from 'path';
import { analysedFolderOf, readDependencyGraph, readMetrics, type DependencyGraph, type FileMetrics } from './analysisFiles';

/**
 * #945 (M4): what the "Draft AGENTS.md with the agent" brief is built from,
 * read from disk for the shared builder (core/agent-prompts/instructionsDraft):
 * the analysis records (data.json) and dependency graph of the project's open
 * Code-XR analysis, with their paths made relative to the project root, the
 * package manifests (the root's, and the workspaces a root package.json
 * lists), and the names at the root. Read-only and bounded. Shared by the
 * Code-XR IDE's main process and the VS Code extension's command.
 */

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_MANIFESTS = 12;
const ROOT_MANIFESTS = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'Makefile'];

export interface ProjectBriefSources {
    readonly projectName: string;
    readonly records: readonly FileMetrics[] | null;
    readonly graph: DependencyGraph | null;
    readonly manifests: readonly { readonly path: string; readonly text: string }[];
    readonly rootEntries: readonly string[];
}

async function readSmall(file: string): Promise<string | null> {
    try {
        const stat = await fs.promises.stat(file);
        return stat.isFile() && stat.size <= MAX_MANIFEST_BYTES ? await fs.promises.readFile(file, 'utf8') : null;
    } catch {
        return null;
    }
}

/** The folders a root package.json's `workspaces` names (`apps/*`, `packages/core`), resolved one level deep. */
async function workspaceFolders(root: string, packageText: string): Promise<string[]> {
    let patterns: unknown;
    try {
        const parsed = JSON.parse(packageText) as { workspaces?: unknown };
        patterns = Array.isArray(parsed.workspaces) ? parsed.workspaces : (parsed.workspaces as { packages?: unknown } | undefined)?.packages;
    } catch {
        return [];
    }
    if (!Array.isArray(patterns)) {
        return [];
    }
    const folders: string[] = [];
    for (const pattern of patterns.filter((value): value is string => typeof value === 'string' && !value.includes('..'))) {
        const clean = pattern.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
        if (clean.endsWith('/*') && !clean.slice(0, -2).includes('*')) {
            const parent = clean.slice(0, -2);
            const entries = await fs.promises.readdir(path.join(root, ...parent.split('/')), { withFileTypes: true }).catch(() => []);
            folders.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => `${parent}/${entry.name}`).sort());
        } else if (!clean.includes('*')) {
            folders.push(clean);
        }
    }
    return folders;
}

/** `relative` (from the analysed folder) made relative to the project root, with `/`. */
function rootRelative(prefix: string, relative: string): string {
    const clean = relative.replace(/\\/gu, '/').replace(/^\.?\/+/u, '');
    return prefix ? `${prefix}/${clean}` : clean;
}

/** The analysis records and graph, with their paths made relative to the project root (null when there is no analysis). */
async function readAnalysis(root: string, analysisDir: string): Promise<{ records: FileMetrics[] | null; graph: DependencyGraph | null }> {
    const records = await readMetrics(analysisDir).catch(() => null);
    if (!records) {
        return { records: null, graph: null };
    }
    const analysed = analysedFolderOf(records);
    const relative = analysed ? path.relative(root, analysed) : '';
    const prefix = relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : '';
    const read = await readDependencyGraph(analysisDir);
    return {
        records: records.map((record) => ({ ...record, relativePath: rootRelative(prefix, record.relativePath) })),
        graph: read ? { ...read, nodes: read.nodes.map((node) => (node.relativePath ? { ...node, relativePath: rootRelative(prefix, node.relativePath) } : node)) } : null,
    };
}

/** What the brief of `root` is built from; `analysisDir` is the open analysis's static folder, or null. */
export async function readProjectBriefSources(root: string, analysisDir: string | null): Promise<ProjectBriefSources> {
    const rootEntries = await fs.promises.readdir(root).catch(() => [] as string[]);
    const manifests: { path: string; text: string }[] = [];
    for (const name of ROOT_MANIFESTS) {
        const text = rootEntries.includes(name) ? await readSmall(path.join(root, name)) : null;
        if (text !== null) {
            manifests.push({ path: name, text });
        }
    }
    const rootPackage = manifests.find((manifest) => manifest.path === 'package.json');
    for (const folder of rootPackage ? await workspaceFolders(root, rootPackage.text) : []) {
        if (manifests.length >= MAX_MANIFESTS) {
            break;
        }
        const text = await readSmall(path.join(root, ...folder.split('/'), 'package.json'));
        if (text !== null) {
            manifests.push({ path: `${folder}/package.json`, text });
        }
    }
    const { records, graph } = analysisDir ? await readAnalysis(root, analysisDir) : { records: null, graph: null };
    return { projectName: path.basename(root) || root, records, graph, manifests, rootEntries };
}
