// @ts-check
/**
 * #714: the XR scene and voice defaults both hosts offer, defined once
 * (#1013 adds how the team's authors appear, #1012 the tour's AI narrator,
 * #1215 which Code-XR data the person's AI chat may ask for).
 *
 * The Code-XR IDE maps each entry into its settings schema (key as written
 * here, e.g. `voice.language`); the VS Code extension contributes each as
 * `codeXR.<key>` (package.json `contributes.configuration`, checked against
 * this list by a unit test); the Claude Code plugin offers the Agent Flow
 * ones as rows of `/config` (#1154, apps/agent-kit/src/settings). Every host
 * reads its values, normalises them with `scenePreferencesPayload` and hands
 * the result to the core, which writes it into every scene it generates
 * (`#codexr-scene-preferences`); the scene's runtimes read it when they mount.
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
        title: 'Talk to your AI chat',
        description: 'Talk to the AI chat you have open (a Claude Code session with the Code-XR plugin, or a chat of the Code-XR IDE) from XR scenes: the microphone button and the typed box send what you say to that chat, and its answer comes back to the scene. They only appear while such a chat is open for the project. Off hides them; nothing is ever recorded until you press the button or hold V.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'voice.language',
        category: 'Voice',
        title: 'Voice language',
        description: 'The language voice is recognised in when a scene opens. Auto keeps the language last chosen in the scene, else the browser\'s language. The scene\'s own EN/ES switch still changes it until the page reloads.',
        type: 'enum',
        options: ['auto', 'en', 'es'],
        optionLabels: ['Auto (the scene\'s last choice, else the browser\'s language)', 'English', 'Spanish'],
        default: 'auto',
    },
    {
        key: 'voice.readAloud',
        category: 'Voice',
        title: 'Read answers aloud',
        description: 'What Code-XR\'s own voice reads: everything the chat writes, also while it works; only its final answer; or nothing. It is shown in the scene either way, and the scene\'s speaker button still turns the reading on and off.',
        type: 'enum',
        options: ['all', 'answer', 'off'],
        optionLabels: ['Everything', 'Only the final answer', 'Nothing'],
        default: 'all',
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
    // #1154: how Agent Flow starts. Its panel still changes each of them in the open scene.
    {
        key: 'agentFlow.realTime',
        category: 'Agent Flow',
        title: 'Agent Flow: Real Time',
        description: 'Agent Flow replays each step with the pause the agent really took. Off plays every step at the same pace.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'agentFlow.speed',
        category: 'Agent Flow',
        title: 'Agent Flow: Speed',
        description: 'How fast Agent Flow replays when it opens. 1x is the normal speed.',
        type: 'enum',
        options: ['0.5', '1', '2', '4'],
        optionLabels: ['0.5x', '1x', '2x', '4x'],
        default: '1',
    },
    {
        key: 'agentFlow.director',
        category: 'Agent Flow',
        title: 'Agent Flow: Director Camera',
        description: 'Open Agent Flow with the Director on: the camera follows the agents by itself. On desktop screens only, never in a headset.',
        type: 'boolean',
        default: false,
    },
    {
        key: 'agentFlow.seeThrough',
        category: 'Agent Flow',
        title: 'Agent Flow: See-Through Neighbors',
        description: 'The buildings around the one an agent works on turn transparent, so they do not hide it.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'agentFlow.heat',
        category: 'Agent Flow',
        title: 'Agent Flow: Heat',
        description: 'Open Agent Flow with the heat on: the files the agents read and search the most are colored.',
        type: 'boolean',
        default: false,
    },
    {
        key: 'agentFlow.aiFace',
        category: 'Agent Flow',
        title: 'Agent Flow: Video Call With The AI',
        description: 'While nobody shares a screen, the virtual screen shows the AI\'s face, which moves as it speaks, listens and works. Off, the screen keeps its usual panel.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'agentFlow.aiRobot',
        category: 'Agent Flow',
        title: 'Agent Flow: AI Robot',
        description: 'The color of the AI\'s robot in the video call. Original keeps the robot\'s own colors, which no participant has.',
        type: 'enum',
        options: ['original', 'azure', 'amber', 'emerald', 'violet', 'rose', 'slate'],
        optionLabels: ['Original', 'Azure', 'Amber', 'Emerald', 'Violet', 'Rose', 'Slate'],
        default: 'original',
    },
    {
        key: 'agentData.sceneSelection',
        category: 'AI Data',
        title: 'AI Data: What You Selected in the Scene',
        description: 'Your AI chat may ask Code-XR which building, function or record you last clicked in the scene, so "this one" means the same to both of you. It only asks when your question needs it. Off, the scene keeps your clicks to itself.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'agentData.agentTurns',
        category: 'AI Data',
        title: 'AI Data: What Each Turn of the Chat Changed',
        description: 'Your AI chat may ask Code-XR which files each of its turns created, edited or deleted, with the lines and functions, and whether its tests passed (from Agent Flow). It is a starting point: the AI still reads the code. Off, it is not offered.',
        type: 'boolean',
        default: true,
    },
    {
        key: 'agentData.metrics',
        category: 'AI Data',
        title: 'AI Data: Metrics and Hot Spots',
        description: 'Your AI chat may ask Code-XR for the complexity hot spots of the project and the metrics of a file or folder (lines, functions, complexity), the same numbers the city is built from. Off, it is not offered.',
        type: 'boolean',
        default: true,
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
            readAloud: /** @type {'all' | 'answer' | 'off'} */ (valueOf('voice.readAloud', read)),
        },
        team: {
            authorNames: /** @type {'initials' | 'names' | 'anonymous'} */ (valueOf('team.authorNames', read)),
            aiNarrator: /** @type {boolean} */ (valueOf('team.aiNarrator', read)),
        },
        agentFlow: {
            realTime: /** @type {boolean} */ (valueOf('agentFlow.realTime', read)),
            speed: Number(valueOf('agentFlow.speed', read)),
            director: /** @type {boolean} */ (valueOf('agentFlow.director', read)),
            seeThrough: /** @type {boolean} */ (valueOf('agentFlow.seeThrough', read)),
            heat: /** @type {boolean} */ (valueOf('agentFlow.heat', read)),
            aiFace: /** @type {boolean} */ (valueOf('agentFlow.aiFace', read)),
            aiRobot: /** @type {string} */ (valueOf('agentFlow.aiRobot', read)),
        },
        agentData: {
            sceneSelection: /** @type {boolean} */ (valueOf('agentData.sceneSelection', read)),
            agentTurns: /** @type {boolean} */ (valueOf('agentData.agentTurns', read)),
            metrics: /** @type {boolean} */ (valueOf('agentData.metrics', read)),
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
