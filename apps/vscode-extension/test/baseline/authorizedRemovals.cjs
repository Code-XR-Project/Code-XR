'use strict';

/**
 * The ONLY entries of the feature baseline that are allowed to disappear.
 *
 * Source: the maintainer decisions of 2026-09-18 (.claude/docs/v1.2.1/ROADMAP.md
 * section B) and the authorized-removals register of
 * docs/cleanup/feature-baseline.md (section 0.3). Each removal lands with a
 * CHANGELOG line. Anything not listed here that vanishes from the extension is
 * a lost feature, and featureBaseline.test.cjs fails on it.
 *
 * Keys are the snapshot sections of featureSurface.cjs; values are entries as
 * they appear in that section. To authorize a new removal, add it here in the
 * same commit that removes it, with the reason, and get the maintainer's ok.
 */

// R1: registered commands nothing can invoke (W2-45..W2-49).
const UNREACHABLE_COMMANDS = [
    'codeXR.analysis.setAnalysisFileModeXR',
    'codeXR.analysis.setAnalysisFileModeHivePanel',
    'codeXR.analysis.setViewThemeDark',
    'codeXR.analysis.setViewThemeLight',
    'codeXR.analysis.enableAutoAnalysis',
    'codeXR.analysis.disableAutoAnalysis',
    'codeXR.analysis.setAutoAnalysisDelayRealTime',
    'codeXR.analysis.setAutoAnalysisDelay1s',
    'codeXR.analysis.setAutoAnalysisDelay3s',
    'codeXR.analysis.setAutoAnalysisDelay5s',
    'codeXR.analysis.setAutoAnalysisDelay10s',
    'codeXR.analysis.refreshFilesByLanguage',
    'codeXR.analysis.openFileFromLanguageGroup',
    'codeXR.analysis.cleanAnalysis',
    'codeXR.visualizeData.debugState',
    'codexr.debug.themeConfiguration',
    'codexr.debug.themeWorkflow',
];

const AUTHORIZED_REMOVALS = {
    registeredCommands: [
        ...UNREACHABLE_COMMANDS,
        // R2: the Hello World scaffold (W2-50).
        'CodeXR.helloWorld',
    ],
    contributedCommands: [
        // R2
        'CodeXR.helloWorld | Hello World',
    ],
    templateFiles: [
        // R5: the abandoned visual-style feature (ROADMAP B.4, W2-55).
        'components/common/codexrVisualStyleRuntime.js',
        // R6: unreferenced live-reload client (W2-53).
        'xr/html/htmlLiveReload.js',
        // #1159 (Adrián, 22 Dec 2026: the scene's voice talks to the open AI chat, not to a local model of ours):
        // the spoken scene commands and their local interpreter are gone.
        'components/codexr/voice/codexrVoiceRuntime/executor.js',
        'components/codexr/voice/codexrVoiceRuntime/grammar.js',
        'components/codexr/voice/codexrVoiceRuntime/interpreter.js',
        'components/codexr/voice/codexrVoiceRuntime/nameMatcher.js',
        // #1567 (Adrián, 30 Dec 2026: every analysis draws the city of Agent Flow): not gone, moved to
        // the shared components/codexr/city/codexrCityRuntime/ under the same names.
        'components/codexr/agent-flow/agentFlowRuntime/cityFacades.js',
        'components/codexr/agent-flow/agentFlowRuntime/cityRooftops.js',
        'components/codexr/agent-flow/agentFlowRuntime/textBatch.js',
    ],
    pythonCli: [
        // R7: the unread --output flag and the 'project' --type alias (W2-62).
        'flag:--output',
        'type:project',
    ],
    npmScripts: [
        // R9: the empty integration-test lane (ROADMAP B.4, W2-68).
        'test:integration',
    ],
    settings: [
        // #985 (Adrián, 12 Dec 2026: connecting chats must be simple): chat sync is on by default now.
        // The settings stay; only their default changed from false to true.
        'codeXR.agents.chatSync.claude | boolean | false',
        'codeXR.agents.chatSync.codex | boolean | false',
        // #1159: no AI interprets voice commands any more; what is said goes to the person's own chat.
        'codeXR.voice.aiInterpretation | string | "ask"',
        // #1168 (Adrián, 22 Dec 2026): one local speech engine in every browser leaves nothing to choose.
        'codeXR.voice.engine | string | "auto"',
    ],
    menus: [
        // #1119 (Adrián, 21 Dec 2026: only Agent Flow stays): Ask This File is paused, not removed.
        // The two editor entries stay; their `when` gained `!codeXR.paused.buildingTalk`.
        'editor/context | codeXR.editor.askFile | codexr@95 | codeXR.analysis.sceneRunning && resourceScheme == file && !codeXR.pythonEnv.uiLocked',
        'editor/title/context | codeXR.editor.askFile | codexr@2 | codeXR.analysis.sceneRunning && resourceScheme == file && !codeXR.pythonEnv.uiLocked',
    ],
};

module.exports = { AUTHORIZED_REMOVALS, UNREACHABLE_COMMANDS };
