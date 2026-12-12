/**
 * #945 (M4): "Draft AGENTS.md / CLAUDE.md with the agent". A compact brief of
 * what Code-XR knows about the project (languages and file counts, the top
 * complexity hotspots, the most depended-on modules, the test folders, and
 * the build and test commands of its manifests) and the first message that
 * asks a coding agent to write (or improve) the instructions file from it.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM. The hosts read the
 * analysis and the manifests (core/agent-context/projectBriefSources) and
 * pass the data in; the Code-XR IDE puts the message in a new chat's
 * composer (editable, never sent on its own), the VS Code extension opens it
 * in an editor tab and copies it. The text is English whatever the display
 * language: it is addressed to the agent.
 */

/** One measured file, as data.json has it (paths relative to the project root, `/`). */
export interface BriefRecord {
    readonly relativePath: string;
    readonly language?: string;
    readonly maxComplexity?: unknown;
    readonly codeLines?: unknown;
    readonly functionCount?: unknown;
}

/** The parts of the dependency graph the brief reads. */
export interface BriefGraph {
    readonly nodes: readonly { readonly id: string; readonly relativePath?: string; readonly label?: string; readonly external?: boolean; readonly metrics?: Readonly<Record<string, number | string>> }[];
    readonly edges: readonly { readonly source: string; readonly target: string }[];
}

/** A manifest found in the project: its path relative to the root (`/`) and its text. */
export interface BriefManifest {
    readonly path: string;
    readonly text: string;
}

export interface ProjectBriefInput {
    /** The project folder's name, for the heading. */
    readonly projectName: string;
    /** Null when no Code-XR analysis is open (the brief then says so). */
    readonly records: readonly BriefRecord[] | null;
    readonly graph: BriefGraph | null;
    readonly manifests: readonly BriefManifest[];
    /** The file names at the project root (lockfiles pick the package manager, test folders are found there too). */
    readonly rootEntries: readonly string[];
}

export interface ProjectBrief {
    readonly projectName: string;
    readonly analysed: boolean;
    readonly fileCount: number;
    readonly languages: readonly { readonly language: string; readonly files: number }[];
    readonly hotspots: readonly { readonly path: string; readonly maxComplexity: number; readonly codeLines: number | null }[];
    readonly central: readonly { readonly path: string; readonly dependents: number }[];
    readonly testFolders: readonly { readonly path: string; readonly files: number | null }[];
    readonly commands: readonly { readonly manifest: string; readonly name: string; readonly command: string }[];
}

export type InstructionsFileName = 'AGENTS.md' | 'CLAUDE.md';

const LIMITS = { languages: 8, hotspots: 8, central: 8, tests: 6, commands: 16 } as const;
const TEST_SEGMENT = /^(tests?|__tests__|specs?|e2e|testing)$/iu;
/** The package.json scripts worth naming, in this order (plus any `test:*`). */
const SCRIPT_NAMES = ['build', 'compile', 'dev', 'start', 'test', 'lint', 'typecheck', 'check', 'format'];

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function languagesOf(records: readonly BriefRecord[]): ProjectBrief['languages'] {
    const counts = new Map<string, number>();
    for (const record of records) {
        const language = record.language?.trim() || 'Other';
        counts.set(language, (counts.get(language) ?? 0) + 1);
    }
    return [...counts].map(([language, files]) => ({ language, files }))
        .sort((a, b) => b.files - a.files || a.language.localeCompare(b.language))
        .slice(0, LIMITS.languages);
}

function hotspotsOf(records: readonly BriefRecord[]): ProjectBrief['hotspots'] {
    return records
        .map((record) => ({ path: record.relativePath, maxComplexity: num(record.maxComplexity) ?? 0, codeLines: num(record.codeLines) }))
        .filter((entry) => entry.maxComplexity > 0)
        .sort((a, b) => b.maxComplexity - a.maxComplexity || a.path.localeCompare(b.path))
        .slice(0, LIMITS.hotspots);
}

/** The project files most others depend on: the graph's `fanIn`, else the count of incoming edges. */
function centralOf(graph: BriefGraph | null): ProjectBrief['central'] {
    if (!graph) {
        return [];
    }
    const incoming = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
        if (edge.source !== edge.target) {
            incoming.set(edge.target, (incoming.get(edge.target) ?? new Set()).add(edge.source));
        }
    }
    return graph.nodes
        .filter((node) => !node.external && node.relativePath)
        .map((node) => ({ path: (node.relativePath ?? '').replace(/\\/gu, '/'), dependents: num(node.metrics?.['fanIn']) ?? incoming.get(node.id)?.size ?? 0 }))
        .filter((entry) => entry.dependents > 0)
        .sort((a, b) => b.dependents - a.dependents || a.path.localeCompare(b.path))
        .slice(0, LIMITS.central);
}

/** Folders named like tests (`test`, `tests`, `__tests__`, `spec`, `e2e`...), from the measured files and the root's entries. */
function testFoldersOf(records: readonly BriefRecord[] | null, rootEntries: readonly string[]): ProjectBrief['testFolders'] {
    const counts = new Map<string, number>();
    for (const record of records ?? []) {
        const parts = record.relativePath.split('/');
        const index = parts.slice(0, -1).findIndex((part) => TEST_SEGMENT.test(part));
        if (index >= 0) {
            const folder = parts.slice(0, index + 1).join('/');
            counts.set(folder, (counts.get(folder) ?? 0) + 1);
        }
    }
    const measured = [...counts].map(([path, files]) => ({ path, files: files as number | null }));
    const unmeasured = rootEntries.filter((name) => TEST_SEGMENT.test(name) && !counts.has(name)).map((path) => ({ path, files: null }));
    return [...measured, ...unmeasured]
        .sort((a, b) => (b.files ?? 0) - (a.files ?? 0) || a.path.localeCompare(b.path))
        .slice(0, LIMITS.tests);
}

/** The package manager the root's lockfile names (npm without one). */
export function packageManagerOf(rootEntries: readonly string[]): 'npm' | 'pnpm' | 'yarn' | 'bun' {
    const names = new Set(rootEntries);
    if (names.has('pnpm-lock.yaml')) {
        return 'pnpm';
    }
    if (names.has('yarn.lock')) {
        return 'yarn';
    }
    if (names.has('bun.lockb') || names.has('bun.lock')) {
        return 'bun';
    }
    return 'npm';
}

function packageScripts(manifest: BriefManifest, runner: string): ProjectBrief['commands'] {
    let scripts: Record<string, unknown> = {};
    try {
        const parsed = JSON.parse(manifest.text) as { scripts?: unknown };
        scripts = parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts as Record<string, unknown> : {};
    } catch {
        return [];
    }
    const folder = manifest.path.includes('/') ? manifest.path.slice(0, manifest.path.lastIndexOf('/')) : '';
    const names = [...SCRIPT_NAMES.filter((name) => typeof scripts[name] === 'string'), ...Object.keys(scripts).filter((name) => /^test:/u.test(name) && typeof scripts[name] === 'string').sort()];
    return names.map((name) => ({
        manifest: manifest.path,
        name,
        command: `${folder ? `cd ${folder} && ` : ''}${runner} ${name === 'test' && runner === 'npm' ? 'test' : `run ${name}`}  # ${String(scripts[name])}`,
    }));
}

function makeTargets(manifest: BriefManifest): ProjectBrief['commands'] {
    const targets = new Set<string>();
    for (const line of manifest.text.split(/\r?\n/u)) {
        const match = /^([A-Za-z][\w-]*)\s*:(?!=)/u.exec(line);
        if (match?.[1] && /^(all|build|test|tests|check|lint|dev|run)$/u.test(match[1])) {
            targets.add(match[1]);
        }
    }
    return [...targets].map((target) => ({ manifest: manifest.path, name: target, command: `make ${target}` }));
}

/** The build, test and lint commands a manifest declares (package.json scripts) or implies (Cargo, Go, Python, Make). */
export function manifestCommands(manifest: BriefManifest, rootEntries: readonly string[] = []): ProjectBrief['commands'] {
    const name = manifest.path.slice(manifest.path.lastIndexOf('/') + 1);
    const fixed = (commands: readonly [string, string][]): ProjectBrief['commands'] => commands.map(([label, command]) => ({ manifest: manifest.path, name: label, command }));
    switch (name) {
        case 'package.json':
            return packageScripts(manifest, packageManagerOf(rootEntries));
        case 'Cargo.toml':
            return fixed([['build', 'cargo build'], ['test', 'cargo test']]);
        case 'go.mod':
            return fixed([['build', 'go build ./...'], ['test', 'go test ./...']]);
        case 'pyproject.toml':
            return manifest.text.includes('pytest') ? fixed([['test', 'pytest']]) : [];
        case 'Makefile':
            return makeTargets(manifest);
        default:
            return [];
    }
}

/** The brief, from the analysis data and the manifests. */
export function buildProjectBrief(input: ProjectBriefInput): ProjectBrief {
    const records = input.records ?? [];
    return {
        projectName: input.projectName,
        analysed: input.records !== null,
        fileCount: records.length,
        languages: languagesOf(records),
        hotspots: hotspotsOf(records),
        central: centralOf(input.graph),
        testFolders: testFoldersOf(input.records, input.rootEntries),
        commands: input.manifests.flatMap((manifest) => manifestCommands(manifest, input.rootEntries)).slice(0, LIMITS.commands),
    };
}

/** The brief as Markdown, the part of the message the person is most likely to edit. */
export function projectBriefText(brief: ProjectBrief): string {
    const lines: string[] = [`## Code-XR brief: ${brief.projectName}`, ''];
    if (!brief.analysed) {
        lines.push('No Code-XR analysis is open for this project, so there are no measurements below: read the code to find its structure.', '');
    } else {
        lines.push(`Measured by Code-XR's static analysis: ${brief.fileCount} files.`, '');
        lines.push('Languages (files):', brief.languages.length ? brief.languages.map((entry) => `${entry.language} ${entry.files}`).join(', ') : 'none measured', '');
        lines.push('Complexity hotspots (highest cyclomatic complexity of a function in the file):');
        lines.push(...(brief.hotspots.length ? brief.hotspots.map((entry) => `- ${entry.path}: max complexity ${entry.maxComplexity}${entry.codeLines !== null ? `, ${entry.codeLines} lines of code` : ''}`) : ['- none above 0']), '');
        lines.push('Most depended-on modules (project files that import them):');
        lines.push(...(brief.central.length ? brief.central.map((entry) => `- ${entry.path}: used by ${entry.dependents}`) : ['- the dependency graph is not ready yet']), '');
    }
    lines.push('Test folders:');
    lines.push(...(brief.testFolders.length ? brief.testFolders.map((entry) => `- ${entry.path}/${entry.files !== null ? ` (${entry.files} measured files)` : ''}`) : ['- none found by name']), '');
    lines.push('Build and test commands (from the package manifests):');
    lines.push(...(brief.commands.length ? brief.commands.map((entry) => `- ${entry.command} (${entry.manifest})`) : ['- none found']));
    return lines.join('\n');
}

export interface InstructionsDraftOptions {
    readonly file: InstructionsFileName;
    /** The file exists: the agent improves it instead of writing it from scratch. */
    readonly exists: boolean;
    /** Whether AGENTS.md exists (a new CLAUDE.md then imports it). */
    readonly agentsExists?: boolean;
    /** The brief's text (`projectBriefText`), possibly edited. */
    readonly brief: string;
}

/** The first message of the drafting chat: what to write, how, and the brief. */
export function instructionsDraftPrompt(options: InstructionsDraftOptions): string {
    const { file } = options;
    const reader = file === 'CLAUDE.md' ? 'Claude Code reads it at the start of every session' : 'every coding agent (Codex, Gemini CLI, Claude Code through an import and most others) reads it at the start of a session';
    const task = options.exists
        ? `Improve ${file} at the root of this project: ${reader}. Read it first, keep what is still right, fix what the project contradicts, remove what is stale, and add what is missing.`
        : `Write ${file} at the root of this project: ${reader}.`;
    const claudeNote = file === 'CLAUDE.md' && options.agentsExists
        ? ['AGENTS.md already exists: start CLAUDE.md with a line `@AGENTS.md` (it imports that file) and add only what is specific to Claude Code.']
        : [];
    return [
        task,
        '',
        'Ground it in the project as it is: open the files the brief below points at before writing about them, check the commands in the manifests, and never invent commands, folders or conventions.',
        'Keep it short, concrete and imperative (under about 150 lines, since it is loaded into every session): what the project is, how to install, build, test and lint it, where things live, the conventions to follow, and what to be careful with (the hotspots and the most depended-on modules).',
        ...claudeNote,
        `Write the file with your edit tools, so it shows up in the review of changes; do not paste it in the chat. Then summarise what you wrote in a few lines.`,
        '',
        options.brief.trim(),
        '',
    ].join('\n');
}
