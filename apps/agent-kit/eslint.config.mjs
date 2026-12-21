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
    // vendor/ and test/vendor/ are third-party bundles (ext-apps, MIT), kept byte-identical.
    { ignores: ['dist/**', 'node_modules/**', 'vendor/**', 'test/vendor/**', 'spike/**'] },
    {
        files: ['**/*.ts'],
        plugins: { '@typescript-eslint': typescriptEslint },
        languageOptions: { parser: tsParser, ecmaVersion: 2023, sourceType: 'module', globals: globals.node },
        rules: {
            ...COMMON_RULES,
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            '@typescript-eslint/consistent-type-imports': 'error',
        },
    },
    {
        // The city view runs inside the host's sandboxed iframe: browser only, no network.
        files: ['src/view/**/*.mjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: globals.browser },
        rules: { ...COMMON_RULES, 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
    },
    {
        files: ['**/*.cjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } },
        rules: { ...COMMON_RULES, 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
    },
    {
        files: ['eslint.config.mjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
    },
];
