/** #714: declarations of scenePreferences.js (see the module comment there). */

export type ScenePreferenceCategory = 'Voice' | 'Team' | 'Agent Flow' | 'AI Data';

interface DefinitionBase<T> {
    /** Host-neutral key; the extension prefixes it with `codeXR.`. */
    readonly key: string;
    readonly category: ScenePreferenceCategory;
    readonly title: string;
    readonly description: string;
    readonly default: T;
}

export type ScenePreferenceDefinition =
    | (DefinitionBase<boolean> & { readonly type: 'boolean' })
    | (DefinitionBase<string> & { readonly type: 'enum'; readonly options: readonly string[]; readonly optionLabels: readonly string[] });

export interface ScenePreferencesPayload {
    readonly version: 1;
    readonly voice: {
        readonly enabled: boolean;
        readonly language: 'auto' | 'en' | 'es';
        /** #1168: everything the chat writes, only its final answer, or nothing. */
        readonly readAloud: 'all' | 'answer' | 'off';
    };
    /** #1013: how authors appear in the forecast city (team ghosts, Knowledge layer, newcomer tour). */
    readonly team: {
        readonly authorNames: 'initials' | 'names' | 'anonymous';
        /** #1012: the newcomer tour's AI narrator (opt-in). */
        readonly aiNarrator: boolean;
    };
    /** #1154: how Agent Flow starts. */
    readonly agentFlow: {
        readonly realTime: boolean;
        readonly speed: number;
        readonly director: boolean;
        readonly seeThrough: boolean;
        readonly heat: boolean;
        /** #1168: the video call with the AI and the color of its robot. */
        readonly aiFace: boolean;
        readonly aiRobot: string;
    };
    /** #1215: what the person's AI chat may ask Code-XR for. */
    readonly agentData: {
        readonly sceneSelection: boolean;
        readonly agentTurns: boolean;
        readonly metrics: boolean;
    };
}

export declare const EXTENSION_SECTION: 'codeXR';
export declare const SCENE_PREFERENCES: readonly ScenePreferenceDefinition[];
export declare function scenePreferenceDefinition(key: string): ScenePreferenceDefinition | undefined;
export declare function validScenePreference(key: string, value: unknown): boolean | string | undefined;
export declare function scenePreferencesPayload(read: (key: string) => unknown): ScenePreferencesPayload;
export declare function extensionConfigurationProperties(): Record<string, Record<string, unknown>>;
