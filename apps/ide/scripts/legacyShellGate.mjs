// R13 (#491): the IDE runs on Tauri 2 and a Node sidecar; Electron was removed. This gate
// fails on any mention of Electron (case-insensitive, in a file's path or its content) in
// the IDE's files, the CI configuration or the root package.json, so it cannot come back
// through a dependency, a script, a code path or a comment.
//
//   node scripts/legacyShellGate.mjs    (part of `npm test` in apps/ide, so of the CI gate)
//
// The allowlist is short on purpose; each entry says why it may name Electron. Anything else
// that needs the word is a decision for docs/ (ADRs, the migration plan), not for the code.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCANNED = ['apps/ide', '.github', 'package.json'];
const PATTERN = /electron/i;

/** Path (a file, or a folder ending in /) -> why it may name Electron. */
export const ALLOWED = new Map([
    ['apps/ide/scripts/legacyShellGate.mjs', 'this gate'],
    // R10 (#488): people's profiles from the earlier builds are read once and moved over.
    // These read the old on-disk formats; they do not depend on Electron.
    ['apps/ide/src-tauri/src/migration.rs', 'profile migration (R10): reads the old profile formats'],
    ['apps/ide/src/sidecar/profileMigration.ts', 'profile migration (R10): re-seals the old secrets'],
    ['apps/ide/test/profileMigration.test.ts', 'profile migration (R10): its tests'],
    ['apps/ide/test/fixtures/electron-profile/', 'profile migration (R10): a profile as the earlier builds wrote it'],
    // R14 (#492): the before/after benchmark runs the last Electron build from a pinned commit.
    ['apps/ide/scripts/benchCompare.mjs', 'benchmark: the historical baseline, from a pinned checkout'],
    ['.github/workflows/ide-bench.yml', 'benchmark: builds the historical baseline at a pinned commit'],
]);

function isAllowed(file) {
    for (const entry of ALLOWED.keys()) {
        if (entry.endsWith('/') ? file.startsWith(entry) : file === entry) {
            return true;
        }
    }
    return false;
}

function trackedFiles() {
    const out = execFileSync('git', ['ls-files', '-z', '--', ...SCANNED], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
}

/** `file: line: text` for each mention outside the allowlist. */
export function findMentions(files, read = (file) => fs.readFileSync(path.join(REPO_ROOT, file))) {
    const found = [];
    for (const file of files) {
        if (isAllowed(file)) {
            continue;
        }
        if (PATTERN.test(file)) {
            found.push(`${file}: the path names Electron`);
        }
        let bytes;
        try {
            bytes = read(file);
        } catch {
            continue; // deleted in the working tree
        }
        if (bytes.includes(0)) {
            continue; // binary
        }
        bytes.toString('utf8').split(/\r?\n/).forEach((line, index) => {
            if (PATTERN.test(line)) {
                found.push(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`);
            }
        });
    }
    return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const files = trackedFiles();
    const stale = [...ALLOWED.keys()].filter((entry) => !files.some((file) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry)));
    const found = findMentions(files);
    if (stale.length > 0) {
        console.error(`[legacy-shell] allowlist entries that match no tracked file (remove them):\n  ${stale.join('\n  ')}`);
    }
    if (found.length > 0) {
        console.error(`[legacy-shell] Electron is gone from the IDE (R13 #491), but ${found.length} mention(s) are back:\n  ${found.join('\n  ')}\nSee ALLOWED in apps/ide/scripts/legacyShellGate.mjs for the only places that may name it.`);
    }
    if (stale.length > 0 || found.length > 0) {
        process.exit(1);
    }
    console.log(`[legacy-shell] OK: ${files.length} files of ${SCANNED.join(', ')} checked; Electron appears only in the ${ALLOWED.size} allowlisted places.`);
}
