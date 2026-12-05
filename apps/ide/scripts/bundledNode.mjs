// The Node runtime the Tauri installers ship (R12 #490, docs/ide/tauri-migration.md
// section 15): the official nodejs.org build of one pinned version, per OS and
// architecture, checked against a pinned SHA-256 before anything is extracted.
//
//   node scripts/bundledNode.mjs [--platform=linux --arch=x64]   fetch (or reuse) it, print its path
//
// The sidecar, the extension host, the TypeScript server, the MCP server and the
// agents all run on this Node in an installed IDE, exactly as they ran on
// Electron's own Node (ELECTRON_RUN_AS_NODE). CODEXR_NODE still overrides it
// (development, CI).
//
// Integrity: SHASUMS256.txt of the release is downloaded and must hash to
// SHASUMS_SHA256 below (pinned when the version was), and the archive must hash
// to its line in that file. Nothing from the network is trusted on its own.
//
// Only the `node` executable and its LICENSE are kept: npm, npx, corepack, the C
// headers, the man page and the docs are not (the IDE finds npm on PATH, as on
// Electron, which never shipped one). On Linux the binary's debug symbols are
// stripped (127 -> 109 MB for 24.23.0; the dynamic symbols native addons link against stay); the macOS and Windows binaries are signed
// by the Node.js project and left byte for byte as published.
//
// Cache: CODEXR_NODE_CACHE, else ~/.cache/codexr-ide/node. Archives and extracted
// binaries are kept there per version, so a rebuild downloads nothing.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Node.js release shipped (the Node 24 line Electron 45 also embeds; .nvmrc is 24). */
export const NODE_VERSION = '24.23.0';
/** SHA-256 of https://nodejs.org/dist/v24.23.0/SHASUMS256.txt, taken when the version was pinned. */
export const SHASUMS_SHA256 = 'bdaee3deee3888f38919f4cea42986c9a23310fd2c76382f7361ab79854f41b4';
const DIST = `https://nodejs.org/dist/v${NODE_VERSION}`;

/** The archive per `${platform}-${arch}` (Node's names) and the executable inside it. */
const ARCHIVES = {
    'linux-x64': { file: `node-v${NODE_VERSION}-linux-x64.tar.xz`, binary: 'bin/node' },
    'linux-arm64': { file: `node-v${NODE_VERSION}-linux-arm64.tar.xz`, binary: 'bin/node' },
    'darwin-arm64': { file: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`, binary: 'bin/node' },
    'darwin-x64': { file: `node-v${NODE_VERSION}-darwin-x64.tar.gz`, binary: 'bin/node' },
    'win32-x64': { file: `node-v${NODE_VERSION}-win-x64.zip`, binary: 'node.exe' },
    'win32-arm64': { file: `node-v${NODE_VERSION}-win-arm64.zip`, binary: 'node.exe' },
};

export function nodeArchive(platform = process.platform, arch = process.arch) {
    const entry = ARCHIVES[`${platform}-${arch}`];
    if (!entry) {
        throw new Error(`No bundled Node for ${platform}-${arch}: one of ${Object.keys(ARCHIVES).join(', ')}.`);
    }
    const folder = entry.file.replace(/\.(tar\.xz|tar\.gz|zip)$/, '');
    return { ...entry, folder, member: `${folder}/${entry.binary}`, license: `${folder}/LICENSE`, executable: platform === 'win32' ? 'node.exe' : 'node' };
}

/** The archive's line in SHASUMS256.txt, or null. */
export function expectedSha256(shasums, file) {
    for (const line of shasums.split(/\r?\n/)) {
        const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
        if (match && match[2] === file) {
            return match[1];
        }
    }
    return null;
}

export function sha256(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function cacheDir() {
    return process.env.CODEXR_NODE_CACHE || path.join(os.homedir(), '.cache', 'codexr-ide', 'node');
}

async function download(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`GET ${url}: HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
}

/** The SHASUMS file, checked against the pinned hash (cached once checked). */
async function shasums(dir) {
    const file = path.join(dir, `SHASUMS256-v${NODE_VERSION}.txt`);
    const buffer = fs.existsSync(file) ? fs.readFileSync(file) : await download(`${DIST}/SHASUMS256.txt`);
    if (sha256(buffer) !== SHASUMS_SHA256) {
        fs.rmSync(file, { force: true });
        throw new Error(`SHASUMS256.txt of Node ${NODE_VERSION} does not match the pinned SHA-256: refusing it.`);
    }
    fs.writeFileSync(file, buffer);
    return buffer.toString('utf8');
}

/** bsdtar on Windows (it reads zip; Git Bash's GNU tar, first on PATH there, does not). */
function tarCommand(platform) {
    if (platform === 'win32' && process.platform === 'win32') {
        return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    }
    return 'tar';
}

function run(command, args) {
    const result = spawnSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(' ')} failed (${result.error?.message ?? result.status})`);
    }
}

/**
 * Fetches (or reuses) the pinned Node for `platform`/`arch` and returns the
 * folder holding `node` (or `node.exe`) and `LICENSE`, ready to be copied.
 */
export async function ensureBundledNode({ platform = process.platform, arch = process.arch, log = console.log } = {}) {
    const archive = nodeArchive(platform, arch);
    const dir = cacheDir();
    const ready = path.join(dir, `v${NODE_VERSION}-${platform}-${arch}`);
    const stamp = path.join(ready, '.complete');
    if (fs.existsSync(stamp)) {
        return ready;
    }
    fs.mkdirSync(dir, { recursive: true });
    const expected = expectedSha256(await shasums(dir), archive.file);
    if (!expected) {
        throw new Error(`${archive.file} is not listed in SHASUMS256.txt of Node ${NODE_VERSION}.`);
    }
    const archivePath = path.join(dir, archive.file);
    let bytes = fs.existsSync(archivePath) ? fs.readFileSync(archivePath) : null;
    if (!bytes || sha256(bytes) !== expected) {
        log(`[code-xr-ide] Downloading ${DIST}/${archive.file}`);
        bytes = await download(`${DIST}/${archive.file}`);
        const actual = sha256(bytes);
        if (actual !== expected) {
            throw new Error(`${archive.file}: SHA-256 ${actual}, expected ${expected} (SHASUMS256.txt): refusing it.`);
        }
        fs.writeFileSync(archivePath, bytes);
    }
    // Extracted next to the result, then moved: a half-extracted folder is never taken as ready.
    const scratch = fs.mkdtempSync(path.join(dir, 'extract-'));
    try {
        const flags = archive.file.endsWith('.tar.xz') ? '-xJf' : archive.file.endsWith('.tar.gz') ? '-xzf' : '-xf';
        run(tarCommand(platform), [flags, archivePath, '-C', scratch, archive.member, archive.license]);
        fs.rmSync(ready, { recursive: true, force: true });
        fs.mkdirSync(ready, { recursive: true });
        const target = path.join(ready, archive.executable);
        fs.copyFileSync(path.join(scratch, archive.member), target);
        fs.copyFileSync(path.join(scratch, archive.license), path.join(ready, 'LICENSE'));
        if (platform !== 'win32') {
            fs.chmodSync(target, 0o755);
        }
        if (platform === 'linux' && process.platform === 'linux') {
            // Symbol tables and debug info (.dynsym stays: native addons link against it); the Node project's macOS and Windows signatures are not touched (they are not built here).
            const strip = spawnSync('strip', ['--strip-all', target], { stdio: 'inherit' });
            if (strip.status !== 0) {
                log('[code-xr-ide] strip is not available: the bundled Node keeps its debug symbols.');
            }
        }
        fs.writeFileSync(stamp, `${NODE_VERSION} ${archive.file} ${expected}\n`);
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
    }
    return ready;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const options = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
    try {
        const dir = await ensureBundledNode({ platform: options.platform, arch: options.arch });
        console.log(path.join(dir, nodeArchive(options.platform, options.arch).executable));
    } catch (error) {
        console.error(`[code-xr-ide] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
