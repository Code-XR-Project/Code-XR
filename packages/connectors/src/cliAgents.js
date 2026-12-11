// @ts-check
/**
 * #782: Claude Code, Codex and Gemini CLI as the command-line tools a person
 * installs themselves, and how a host tells whether each one is installed and
 * signed in without a network call, without running it and without reading a
 * secret: the command is looked up on PATH, and the sign-in is inferred from
 * evidence that only exists after one (the vendor's credentials file is there,
 * or one of its key variables is set). Neither file is ever opened.
 *
 * The evidence can be wrong in both directions (an expired login still has its
 * file; a login kept in the macOS Keychain has none), so a host says "signed
 * in" only as "evidence of a sign-in", and offers the vendor's own command to
 * sign in again. No imports: the host injects the file checks and the
 * environment, so the module runs in the extension, the IDE and the tests.
 */

/** @typedef {import('./cliAgents').CliAgentSpec} CliAgentSpec */

/** @type {readonly CliAgentSpec[]} */
export const CLI_AGENTS = Object.freeze([
    {
        id: 'claude',
        name: 'Claude Code',
        vendor: 'Anthropic',
        command: 'claude',
        packageName: '@anthropic-ai/claude-code',
        installCommand: 'npm install -g @anthropic-ai/claude-code',
        // The first start asks how to sign in (Claude account or API key).
        loginCommand: 'claude',
        credentialEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'],
        credentialFiles: [{ dirEnv: 'CLAUDE_CONFIG_DIR', dir: '.claude', file: '.credentials.json' }],
        // On macOS Claude Code keeps its login in the Keychain: no file to look for.
        keychainPlatforms: ['darwin'],
    },
    {
        id: 'codex',
        name: 'Codex',
        vendor: 'OpenAI',
        command: 'codex',
        packageName: '@openai/codex',
        installCommand: 'npm install -g @openai/codex',
        loginCommand: 'codex login',
        credentialEnv: ['OPENAI_API_KEY'],
        credentialFiles: [{ dirEnv: 'CODEX_HOME', dir: '.codex', file: 'auth.json' }],
        keychainPlatforms: [],
    },
    {
        id: 'gemini',
        name: 'Gemini CLI',
        vendor: 'Google',
        command: 'gemini',
        packageName: '@google/gemini-cli',
        installCommand: 'npm install -g @google/gemini-cli',
        // The first start asks how to sign in (Google account or API key).
        loginCommand: 'gemini',
        credentialEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'],
        credentialFiles: [{ dir: '.gemini', file: 'oauth_creds.json' }],
        keychainPlatforms: [],
    },
]);

/**
 * The value of `name` in `env` (case-insensitive on Windows, as the OS is).
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} name
 * @param {string} platform
 */
export function envValue(env, name, platform) {
    if (platform !== 'win32') {
        return env[name];
    }
    const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name.toUpperCase());
    return key === undefined ? undefined : env[key];
}

/**
 * `dir` and `name` joined with the platform's separator.
 * @param {string} dir
 * @param {string} name
 * @param {string} platform
 */
export function joinPath(dir, name, platform) {
    const sep = platform === 'win32' ? '\\' : '/';
    const trimmed = dir.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '');
    return `${trimmed || (platform === 'win32' ? '' : '/')}${trimmed ? sep : ''}${name}`;
}

/**
 * Looks `name` up on PATH (with PATHEXT on Windows), as a shell would; null when it is not there.
 * @param {string} name
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} platform
 * @param {(file: string) => Promise<boolean>} isExecutable
 * @returns {Promise<string | null>}
 */
export async function findOnPath(name, env, platform, isExecutable) {
    const pathValue = envValue(env, 'PATH', platform) ?? '';
    const extensions = platform === 'win32'
        ? ['', ...(envValue(env, 'PATHEXT', platform) ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase())]
        : [''];
    for (const rawDir of pathValue.split(platform === 'win32' ? ';' : ':')) {
        const dir = rawDir.trim().replace(/^"|"$/g, '');
        if (!dir) {
            continue;
        }
        for (const ext of extensions) {
            if (platform === 'win32' && ext === '' && !/\.[A-Za-z0-9]+$/.test(name)) {
                continue;
            }
            const candidate = joinPath(dir, name + ext, platform);
            if (await isExecutable(candidate)) {
                return candidate;
            }
        }
    }
    return null;
}

/**
 * Where a spec's credentials file would be, for this environment.
 * @param {CliAgentSpec} spec
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} home
 * @param {string} platform
 */
export function credentialPaths(spec, env, home, platform) {
    return spec.credentialFiles.map((entry) => {
        const override = entry.dirEnv ? envValue(env, entry.dirEnv, platform) : undefined;
        const dir = override && override.trim() ? override.trim() : joinPath(home, entry.dir, platform);
        return joinPath(dir, entry.file, platform);
    });
}

/**
 * Whether a CLI agent is installed and shows evidence of a sign-in.
 *   availability: 'missing' (not on PATH), 'ready' (evidence of a sign-in),
 *   'needs-login' (installed, no evidence), 'available' (installed; the
 *   sign-in cannot be seen from here, e.g. the macOS Keychain).
 * @param {CliAgentSpec} spec
 * @param {import('./cliAgents').DetectOptions} options
 * @returns {Promise<import('./cliAgents').CliAgentDetection>}
 */
export async function detectCliAgent(spec, options) {
    const found = await findOnPath(spec.command, options.env, options.platform, options.isExecutable);
    if (!found) {
        return { id: spec.id, availability: 'missing', path: null, signIn: 'unknown' };
    }
    const fromEnv = spec.credentialEnv.find((name) => {
        const value = envValue(options.env, name, options.platform);
        return value !== undefined && value.trim() !== '';
    });
    if (fromEnv) {
        return { id: spec.id, availability: 'ready', path: found, signIn: 'env', evidence: fromEnv };
    }
    for (const file of credentialPaths(spec, options.env, options.home, options.platform)) {
        if (await options.exists(file)) {
            return { id: spec.id, availability: 'ready', path: found, signIn: 'file', evidence: file };
        }
    }
    if (spec.keychainPlatforms.includes(options.platform)) {
        return { id: spec.id, availability: 'available', path: found, signIn: 'unknown' };
    }
    return { id: spec.id, availability: 'needs-login', path: found, signIn: 'none' };
}

/**
 * The command the vendor documents for what the agent needs next: install it,
 * or sign in; null when nothing is needed.
 * @param {CliAgentSpec} spec
 * @param {import('./connectorStatus').AgentAvailability} availability
 * @returns {{ kind: 'install' | 'login', command: string } | null}
 */
export function nextStep(spec, availability) {
    if (availability === 'missing') {
        return { kind: 'install', command: spec.installCommand };
    }
    if (availability === 'needs-login' || availability === 'available') {
        return { kind: 'login', command: spec.loginCommand };
    }
    return null;
}
