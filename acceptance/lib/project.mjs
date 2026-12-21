// The project an acceptance scenario works on: a fresh demo lab, analysed by
// the real Python backend exactly as a host does (classic XR data.json, the
// functions mode for the floors), with helpers to change it on disk the way an
// agent would and re-run the analysis.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoLab } from '../fixtures/createDemoLab.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND_MAIN = path.join(REPO_ROOT, 'backend', 'src', 'main.py');

export function pythonCommand() {
    if (process.env.CODEXR_ACCEPTANCE_PYTHON) { return process.env.CODEXR_ACCEPTANCE_PYTHON; }
    for (const candidate of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
        if (spawnSync(candidate, ['--version'], { stdio: 'ignore' }).status === 0) { return candidate; }
    }
    throw new Error('No Python found (set CODEXR_ACCEPTANCE_PYTHON).');
}

/** Runs backend/src/main.py and returns the JSON between its markers. */
export function runBackend(args) {
    const result = spawnSync(pythonCommand(), [BACKEND_MAIN, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const match = /=== JSON_START ===\s*([\s\S]*?)\s*=== JSON_END ===/.exec(result.stdout || '');
    if (result.status !== 0 || !match) {
        throw new Error(`backend ${args.join(' ')} failed (exit ${result.status}): ${(result.stderr || '').split('\n').slice(-5).join('\n')}`);
    }
    return JSON.parse(match[1]);
}

export class DemoProject {
    /** @param {string} base a scratch folder for this scenario */
    constructor(base) {
        this.base = base;
        this.root = path.join(base, 'codexr-demo-lab');
        this.staticRoot = path.join(base, 'static');
        this.head = createDemoLab(this.root, { force: true });
        fs.mkdirSync(this.staticRoot, { recursive: true });
    }

    abs(rel) { return path.join(this.root, ...rel.split('/')); }

    read(rel) { return fs.readFileSync(this.abs(rel), 'utf8'); }

    /** The classic XR analysis (what the scene's city is built from), written as data.json. */
    analyse() {
        const records = runBackend(['--mode', 'xr', '--type', 'directory', '--target', this.root, '--deep']);
        fs.writeFileSync(path.join(this.staticRoot, 'data.json'), JSON.stringify(records));
        return records;
    }

    /** The backend's functions mode, as the hosts' floor provider calls it. */
    functions(paths) {
        if (paths === null) {
            return runBackend(['--mode', 'functions', '--type', 'directory', '--target', this.root, '--deep', '--project-root', this.root]);
        }
        const out = [];
        for (const rel of paths) {
            const file = this.abs(rel);
            if (!fs.existsSync(file)) { out.push({ path: rel, functions: [] }); continue; }
            out.push(...runBackend(['--mode', 'functions', '--type', 'file', '--target', file, '--project-root', this.root]));
        }
        return out;
    }

    write(rel, text) {
        fs.mkdirSync(path.dirname(this.abs(rel)), { recursive: true });
        fs.writeFileSync(this.abs(rel), text, 'utf8');
    }

    edit(rel, oldText, newText) {
        const text = this.read(rel);
        if (!text.includes(oldText)) { throw new Error(`edit: ${rel} does not contain the old text`); }
        this.write(rel, text.replace(oldText, newText));
    }

    git(...args) {
        return execFileSync('git', args, { cwd: this.root, encoding: 'utf8' }).trim();
    }

    /** `grep -rn <pattern> <dir>` run for real, as the agent's shell would. */
    grep(pattern, dir) {
        const result = spawnSync('grep', ['-rn', pattern, dir], { cwd: this.root, encoding: 'utf8' });
        return result.stdout.replace(/\n$/, '');
    }

    /** Files under the root whose text contains `needle` (the Grep tool's files_with_matches). */
    filesContaining(needle) {
        const out = [];
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (entry.name === '.git') { continue; }
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) { walk(full); } else if (fs.readFileSync(full, 'utf8').includes(needle)) { out.push(full); }
            }
        };
        walk(this.root);
        return out.sort();
    }
}

export function scratchDir(name) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `codexr-acceptance-${name}-`));
}
