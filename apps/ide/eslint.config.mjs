import typescriptEslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import globals from 'globals';

const COMMON_RULES = {
    curly: 'error',
    eqeqeq: 'error',
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
    'no-throw-literal': 'error',
    semi: 'error',
};

export default [
    { ignores: ['out/**', 'node_modules/**', '.core-types/**'] },
    {
        files: ['**/*.ts'],
        plugins: { '@typescript-eslint': typescriptEslint },
        languageOptions: { parser: tsParser, ecmaVersion: 2023, sourceType: 'module' },
        rules: {
            ...COMMON_RULES,
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            '@typescript-eslint/consistent-type-imports': 'error',
        },
    },
    {
        // The renderer is a sandboxed web page: no Node, ever. Its only way
        // out is window.codexr (src/bridge).
        files: ['src/renderer/**/*.ts'],
        languageOptions: { globals: globals.browser },
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [
                    { group: ['node:*'], message: 'The renderer cannot use Node. Add a member to CodeXRApi instead.' },
                    { group: ['../main/*', '../sidecar/*', '../bridge/*'], message: 'The renderer may only import src/shared.' },
                    // core/metrics, core/xr, core/agent-prompts, core/agent-review, core/agent-board, core/agent-connections, core/agent-transcript, core/automations, core/voice (three dictation modules) and the single modules core/collaboration/avatarGallery and core/agent-context/building-talk/questionIntent are the exceptions: pure logic shared with the extension (#173/#178, #19, #514, #521, #530, #538, #548, #1005).
                    { group: ['@codexr/core/*', '!@codexr/core/metrics', '!@codexr/core/xr', '!@codexr/core/agent-prompts', '!@codexr/core/agent-review', '!@codexr/core/agent-board', '!@codexr/core/agent-connections', '!@codexr/core/agent-transcript', '!@codexr/core/automations', '!@codexr/core/collaboration', '@codexr/core/collaboration/*', '!@codexr/core/collaboration/avatarGallery', '!@codexr/core/agent-context', '@codexr/core/agent-context/*', '!@codexr/core/agent-context/building-talk', '@codexr/core/agent-context/building-talk/*', '!@codexr/core/agent-context/building-talk/questionIntent', '!@codexr/core/voice', '@codexr/core/voice/*', '!@codexr/core/voice/dictationSession', '!@codexr/core/voice/dictationCapture', '!@codexr/core/voice/dictationText', '@codexr/logging/*'], message: 'The core runs in the main process only (#15), except the pure core/metrics, core/xr, core/agent-prompts, core/agent-review, core/agent-board, core/agent-connections, core/agent-transcript, core/automations, core/collaboration/avatarGallery, core/agent-context/building-talk/questionIntent and core/voice/dictationSession, dictationCapture and dictationText. Add a member to CodeXRApi instead.' },
                ],
            }],
            'no-restricted-properties': ['error',
                { property: 'innerHTML', message: 'Build DOM nodes; never parse strings into markup.' },
                { property: 'outerHTML', message: 'Build DOM nodes; never parse strings into markup.' },
            ],
        },
    },
    {
        // The shared contract is imported by all three processes.
        files: ['src/shared/**/*.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ group: ['node:*', '../*'], message: 'src/shared must stay dependency-free.' }] }],
        },
    },
    {
        // #481: the bridge runs in the page before its scripts: a browser script, src/shared and its API builder only.
        files: ['src/bridge/**/*.ts'],
        languageOptions: { globals: globals.browser },
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ group: ['node:*', '../main/*', '../sidecar/*', '../renderer/*', '@codexr/core/*', '@codexr/logging/*'], message: 'The bridge runs in the page: it may only use src/shared and src/bridge.' }] }],
        },
    },
    {
        // #483: the scene view's bridge runs in an analysis page: src/shared only.
        files: ['src/sceneBridge/**/*.ts'],
        languageOptions: { globals: globals.browser },
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ group: ['node:*', '../main/*', '../sidecar/*', '../bridge/*', '../renderer/*', '@codexr/core/*', '@codexr/logging/*'], message: 'The scene bridge runs in an analysis page: it may only use src/shared.' }] }],
        },
    },
    {
        // #949: the local preview's element picker runs in the previewed page: src/shared and the core's picker only.
        files: ['src/previewPicker/**/*.ts'],
        languageOptions: { globals: globals.browser },
        rules: {
            'no-restricted-imports': ['error', { patterns: [{ group: ['node:*', '../main/*', '../sidecar/*', '../bridge/*', '../renderer/*', '../sceneBridge/*', '@codexr/logging/*'], message: 'The preview picker runs in a previewed page: it may only use src/shared and the core\'s agent-prompts/pagePicker.' }] }],
        },
    },
    {
        files: ['src/main/**/*.ts', 'src/sidecar/**/*.ts', 'test/**/*.ts'],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['scripts/**/*.mjs', 'eslint.config.mjs'],
        languageOptions: { globals: globals.node, ecmaVersion: 2023, sourceType: 'module' },
        rules: COMMON_RULES,
    },
];
