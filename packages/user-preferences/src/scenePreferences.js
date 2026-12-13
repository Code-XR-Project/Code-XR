// @ts-check
/**
 * #714: the XR scene and voice defaults both hosts offer, defined once
 * (#1013 adds how the team's authors appear, #1012 the tour's AI narrator).
 *
 * The Code-XR IDE maps each entry into its settings schema (key as written
 * here, e.g. `voice.language`); the VS Code extension contributes each as
 * `codeXR.<key>` (package.json `contributes.configuration`, checked against
 * this list by a unit test). Both hosts read their values, normalise them
 * with `scenePreferencesPayload` and hand the result to the core, which
 * writes it into every scene it generates (`#codexr-scene-preferences`);
 * the scene's voice runtime reads it when it mounts.
 *
 * Plain JavaScript with a hand-written declaration file beside it, so the
 * extension's compiler (CommonJS, rootDir `src`) and the IDE's (Vite,
 * bundler resolution) both consume it without a build step. No imports.
 */

/** The prefix the VS Code extension puts before every key. */
export const EXTENSION_SECTION = 'codeXR';

/** @type {readonly import('./scenePreferences').ScenePreferenceDefinition[]} */
export const SCENE_PREFERENCES = Object.freeze([
    {
        key: 'voice.enabled',
        category: 'Voice',
        title: 'Voice Commands',
        description: 'Show the microphone button and the typed command box in XR scenes, so you can say or type commands such as "show the dependency graph". Off hides them in the scenes generated after the change; nothing is ever recorded until you press the button or hold V.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'voice.language',
        category: 'Voice',
        title: 'Voice Language',
        description: 'The language voice commands are recognised in when a scene opens. Auto keeps the language last chosen in the scene, else the browser\'s language. The scene\'s own EN/ES switch still changes it until the page reloads.',
        type: 'enum',
        options: ['auto', 'en', 'es'],
        optionLabels: ['Auto (the scene\'s last choice, else the browser\'s language)', 'English', 'Spanish'],
        default: 'auto',
    },
    {
        key: 'voice.engine',
        category: 'Voice',
        title: 'Speech Recognition',
        description: 'What turns speech into text. Auto uses the browser\'s speech service where it works and the local engine elsewhere (the Code-XR IDE, headsets without a service). Local always transcribes on this computer, after a one-time model download you confirm; Browser always uses the browser\'s service, which may send audio to its vendor.',
        type: 'enum',
        options: ['auto', 'browser', 'local'],
        optionLabels: ['Auto', 'The browser\'s speech service', 'Local engine on this computer'],
        default: 'auto',
    },
    {
        key: 'voice.aiInterpretation',
        category: 'Voice',
        title: 'AI Interpretation Of Voice Commands',
        description: 'When a spoken or typed command is not understood, offer to ask an AI agent what it means (the scene asks before the first time). Off never sends a command to an agent.',
        type: 'enum',
        options: ['ask', 'off'],
        optionLabels: ['Ask before the first use', 'Off'],
        default: 'ask',
    },
    {
        key: 'team.authorNames',
        category: 'Team',
        title: 'Team: Author Names',
        description: 'How the people of a project appear in the Code forecast city (the Knowledge layer, the team ghosts replaying the Git history and the newcomer tour). Initials shows initials and lets the scene reveal names on request; Names shows names; Anonymous writes pseudonyms (Dev 1, Dev 2...) and no commit messages into the analysis folder, so no name reaches the scene or a collaboration guest. Emails are never shown. Applies from the next forecast.',
        type: 'enum',
        options: ['initials', 'names', 'anonymous'],
        optionLabels: ['Initials (names on request)', 'Names', 'Anonymous (pseudonyms, nothing personal is written)'],
        default: 'initials',
    },
    {
        key: 'team.aiNarrator',
        category: 'Team',
        title: 'Team: AI Narrator For The Newcomer Tour',
        description: 'Let your AI agent (Claude Code, or the editor\'s language model) reword the newcomer tour\'s narration after each forecast. It receives the tour\'s texts, file paths and numbers, never a name, an email or a commit message; a stop whose rewording states anything the script does not keep the script\'s words. Off (the default) uses the script alone.',
        type: 'boolean',
        default: false,
    },
]);

/** @type {ReadonlyMap<string, import('./scenePreferences').ScenePreferenceDefinition>} */
const BY_KEY = new Map(SCENE_PREFERENCES.map((definition) => [definition.key, definition]));

/**
 * @param {string} key
 * @returns {import('./scenePreferences').ScenePreferenceDefinition | undefined}
 */
export function scenePreferenceDefinition(key) {
    return BY_KEY.get(key);
}

/**
 * The value if it fits the definition, else undefined.
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean | string | undefined}
 */
export function validScenePreference(key, value) {
    const definition = BY_KEY.get(key);
    if (!definition) {
        return undefined;
    }
    if (definition.type === 'boolean') {
        return typeof value === 'boolean' ? value : undefined;
    }
    return typeof value === 'string' && definition.options.includes(value) ? value : undefined;
}

/**
 * The value in force: the host's value when it is valid, else the default.
 * @param {string} key
 * @param {(key: string) => unknown} read
 */
function valueOf(key, read) {
    const definition = BY_KEY.get(key);
    if (!definition) {
        throw new Error(`Unknown scene preference: ${key}`);
    }
    const value = validScenePreference(key, read(key));
    return value === undefined ? definition.default : value;
}

/**
 * What the core writes into a scene: every preference, validated, with
 * defaults for anything missing or malformed. `read` takes a key of this
 * list (without the extension's prefix).
 * @param {(key: string) => unknown} read
 * @returns {import('./scenePreferences').ScenePreferencesPayload}
 */
export function scenePreferencesPayload(read) {
    return {
        version: 1,
        voice: {
            enabled: /** @type {boolean} */ (valueOf('voice.enabled', read)),
            language: /** @type {'auto' | 'en' | 'es'} */ (valueOf('voice.language', read)),
            engine: /** @type {'auto' | 'browser' | 'local'} */ (valueOf('voice.engine', read)),
            aiInterpretation: /** @type {'ask' | 'off'} */ (valueOf('voice.aiInterpretation', read)),
        },
        team: {
            authorNames: /** @type {'initials' | 'names' | 'anonymous'} */ (valueOf('team.authorNames', read)),
            aiNarrator: /** @type {boolean} */ (valueOf('team.aiNarrator', read)),
        },
    };
}

/**
 * The extension's `contributes.configuration.properties` for these
 * preferences, as package.json must declare them.
 * @returns {Record<string, Record<string, unknown>>}
 */
export function extensionConfigurationProperties() {
    /** @type {Record<string, Record<string, unknown>>} */
    const properties = {};
    for (const definition of SCENE_PREFERENCES) {
        properties[`${EXTENSION_SECTION}.${definition.key}`] = definition.type === 'boolean'
            ? { type: 'boolean', default: definition.default, markdownDescription: definition.description }
            : { type: 'string', enum: [...definition.options], enumItemLabels: [...definition.optionLabels], default: definition.default, markdownDescription: definition.description };
    }
    return properties;
}
