// @ts-check
/**
 * Experiment mode: sessions as JSON files in a folder of the host's own
 * user data (never in the project being studied, so they are never
 * committed by mistake), one file per session, written atomically (a
 * temporary file renamed over the old one). The host passes its file API
 * (Node's fs/promises in both hosts today), so this module imports nothing.
 */

/** @typedef {import('./fileStorage').FileApi} FileApi */
/** @typedef {import('./session').SessionState} SessionState */

const SAFE_ID = /^[A-Za-z0-9._-]{1,160}$/;

/**
 * @param {{ dir: string; fs: FileApi; join(...parts: string[]): string }} options
 * @returns {import('./controller').ExperimentStorage}
 */
export function createFileStorage(options) {
    const { dir, fs, join } = options;
    /** @param {string} id */
    const fileOf = (id) => {
        if (!SAFE_ID.test(id)) {
            throw new Error(`Invalid session id: ${id}`);
        }
        return join(dir, `${id}.session.json`);
    };
    return {
        async list() {
            let names;
            try {
                names = await fs.readdir(dir);
            } catch {
                return [];
            }
            /** @type {SessionState[]} */
            const sessions = [];
            for (const name of names.filter((n) => n.endsWith('.session.json')).sort()) {
                try {
                    const parsed = JSON.parse(await fs.readFile(join(dir, name), 'utf8'));
                    if (parsed && parsed.format === 'codexr-experiment-session') {
                        sessions.push(parsed);
                    }
                } catch {
                    // A damaged file is skipped, never deleted: the researcher can still recover it by hand.
                }
            }
            return sessions;
        },
        async save(state) {
            await fs.mkdir(dir, { recursive: true });
            const file = fileOf(state.id);
            const temporary = `${file}.tmp`;
            await fs.writeFile(temporary, `${JSON.stringify(state)}\n`, 'utf8');
            await fs.rename(temporary, file);
        },
        async remove(id) {
            await fs.rm(fileOf(id), { force: true });
            await fs.rm(`${fileOf(id)}.tmp`, { force: true });
        },
    };
}

/**
 * Writes an export bundle into a new folder `codexr-experiment-<date>` inside `parent`; returns its path.
 * @param {string} parent
 * @param {import('./export').ExportBundle} bundle
 * @param {{ fs: FileApi; join(...parts: string[]): string; now?: number }} options
 */
export async function writeExportBundle(parent, bundle, options) {
    const stamp = new Date(options.now ?? Date.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const folder = options.join(parent, `codexr-experiment-${stamp}`);
    await options.fs.mkdir(folder, { recursive: true });
    for (const [name, content] of Object.entries(bundle)) {
        await options.fs.writeFile(options.join(folder, name), content, 'utf8');
    }
    return folder;
}
