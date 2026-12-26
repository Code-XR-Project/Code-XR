// #712 appearance, #713 chat and agents, #714 the shared XR scene and voice defaults.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettings, SETTINGS, settingDefinition, validSettingValue } from '../src/shared/settings.ts';
import { localizedSetting } from '../src/shared/i18n/settingsText.ts';
import {
    appearanceState, chatFontSizeValue, chatPreferences, composerKeyAction, DEFAULT_CHAT_PREFERENCES, interfaceFontValue, isDefaultAppearance,
    parseAppearanceCache, parseChatFontCache, preferredAgentRef, shouldPlayAgentSound, toolCardOpen, type ComposerKey,
} from '../src/shared/workbenchPreferences.ts';
import { defaultAgent } from '../src/renderer/agentFirst/sessionsModel.ts';
import { SCENE_PREFERENCES, scenePreferencesPayload } from '@codexr/user-preferences/scenePreferences.js';
import type { AgentView } from '../src/shared/agentSession.ts';

const NEW_KEYS = [
    'workbench.accentColor', 'workbench.density', 'workbench.interfaceSize', 'workbench.reduceMotion', 'workbench.interfaceFont',
    'chat.fontSize', 'chat.sendKey', 'chat.toolCalls', 'agents.defaultAgent', 'notifications.agentSound', 'notifications.onlyWhenUnfocused',
    'voice.enabled', 'voice.language',
];

describe('preference settings (#712, #713, #714)', () => {
    it('are in the schema, user only, in their categories, with Spanish text', () => {
        const categories: Record<string, string> = {};
        for (const key of NEW_KEYS) {
            const setting = settingDefinition(key);
            assert.ok(setting, key);
            assert.equal(setting.userOnly, true, `${key} is the person's, not the folder's`);
            categories[key] = setting.category;
            const es = localizedSetting(setting, 'es');
            assert.notEqual(es.title, setting.title, `${key} has a Spanish title`);
        }
        assert.deepEqual(new Set(Object.values(categories)), new Set(['Appearance', 'Chat', 'Agents', 'Notifications', 'Voice']));
    });

    it('validates each value', () => {
        assert.equal(validSettingValue('workbench.accentColor', 'teal'), 'teal');
        assert.equal(validSettingValue('workbench.accentColor', 'purple'), undefined);
        assert.equal(validSettingValue('workbench.interfaceSize', '125'), '125');
        assert.equal(validSettingValue('workbench.interfaceSize', 125), undefined);
        assert.equal(validSettingValue('chat.fontSize', 20), 20);
        assert.equal(validSettingValue('chat.fontSize', 21), undefined);
        assert.equal(validSettingValue('chat.fontSize', 12.5), undefined);
        assert.equal(validSettingValue('chat.sendKey', 'ctrlEnter'), 'ctrlEnter');
        assert.equal(validSettingValue('notifications.agentSound', 'yes'), undefined);
        assert.equal(validSettingValue('voice.language', 'fr'), undefined);
    });

    it('a folder cannot set them', () => {
        const snapshot = resolveSettings({}, { 'workbench.accentColor': 'rose', 'chat.sendKey': 'ctrlEnter', 'voice.enabled': false });
        assert.equal(snapshot.effective['workbench.accentColor'], 'blue');
        assert.equal(snapshot.effective['chat.sendKey'], 'enter');
        assert.equal(snapshot.effective['voice.enabled'], true);
    });
});

describe('appearance (#712)', () => {
    const read = (values: Record<string, unknown>) => (key: string): unknown => values[key];

    it('maps each setting to its attribute or variable', () => {
        assert.deepEqual(appearanceState(read({})), { accent: 'blue', density: 'comfortable', scale: 1, reduceMotion: false, font: null });
        assert.ok(isDefaultAppearance(appearanceState(read({}))));
        const state = appearanceState(read({
            'workbench.accentColor': 'amber', 'workbench.density': 'compact', 'workbench.interfaceSize': '125', 'workbench.reduceMotion': 'on', 'workbench.interfaceFont': ' "IBM Plex Sans", sans-serif ',
        }));
        assert.deepEqual(state, { accent: 'amber', density: 'compact', scale: 1.25, reduceMotion: true, font: '"IBM Plex Sans", sans-serif' });
        assert.ok(!isDefaultAppearance(state));
        assert.equal(appearanceState(read({ 'workbench.interfaceSize': '90' })).scale, 0.9);
        assert.equal(appearanceState(read({ 'workbench.interfaceSize': '110' })).scale, 1.1);
        // Auto and Off leave data-reduce-motion off: Auto is the OS media query the tokens already follow.
        assert.equal(appearanceState(read({ 'workbench.reduceMotion': 'auto' })).reduceMotion, false);
        assert.equal(appearanceState(read({ 'workbench.reduceMotion': 'off' })).reduceMotion, false);
    });

    it('never lets the interface font break out of its declaration', () => {
        assert.equal(interfaceFontValue(''), null);
        assert.equal(interfaceFontValue('   '), null);
        assert.equal(interfaceFontValue('Inter; color: red'), null);
        assert.equal(interfaceFontValue('a } body { x'), null);
        assert.equal(interfaceFontValue('</style>'), null);
        assert.equal(interfaceFontValue('Ubuntu, sans-serif'), 'Ubuntu, sans-serif');
        assert.equal(interfaceFontValue(42), null);
    });

    it('reads its pre-paint cache back, and ignores a broken one', () => {
        const state = appearanceState(read({ 'workbench.accentColor': 'teal', 'workbench.interfaceSize': '110', 'workbench.reduceMotion': 'on', 'workbench.interfaceFont': 'Ubuntu' }));
        assert.deepEqual(parseAppearanceCache(JSON.stringify(state)), state);
        assert.equal(parseAppearanceCache(null), null);
        assert.equal(parseAppearanceCache('{not json'), null);
        assert.deepEqual(parseAppearanceCache('{"accent":"neon","scale":7}'), appearanceState(read({})));
    });
});

describe('chat and agents (#713)', () => {
    const key = (over: Partial<ComposerKey>): ComposerKey => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...over });

    it('reads the chat settings, defaults for anything odd', () => {
        assert.deepEqual(chatPreferences(() => undefined), DEFAULT_CHAT_PREFERENCES);
        const prefs = chatPreferences((k) => ({ 'chat.fontSize': 16, 'chat.sendKey': 'ctrlEnter', 'chat.toolCalls': 'expanded', 'agents.defaultAgent': ' Codex ', 'notifications.agentSound': true, 'notifications.onlyWhenUnfocused': false, 'chat.collapseFinishedTurns': false, 'chat.dictationLanguage': 'es' })[k]);
        assert.deepEqual(prefs, { fontSize: 16, sendKey: 'ctrlEnter', toolCalls: 'expanded', collapseFinishedTurns: false, defaultAgent: 'Codex', sound: true, soundOnlyWhenUnfocused: false, dictationLanguage: 'es' });
        // #952: finished turns fold unless the setting is explicitly off.
        assert.equal(chatPreferences((k) => (k === 'chat.collapseFinishedTurns' ? 'no' : undefined)).collapseFinishedTurns, true);
        assert.equal(chatPreferences((k) => (k === 'chat.fontSize' ? 99 : undefined)).fontSize, 13);
        assert.equal(chatFontSizeValue(16), 'calc(16px * var(--ui-scale, 1))');
    });
    it('#857: the early-paint chat font cache keeps only a valid non-default size', () => {
        assert.equal(parseChatFontCache('16'), 16);
        assert.equal(parseChatFontCache(null), null);
        assert.equal(parseChatFontCache(''), null);
        assert.equal(parseChatFontCache('13'), null);
        assert.equal(parseChatFontCache('99'), null);
        assert.equal(parseChatFontCache('1'), null);
        assert.equal(parseChatFontCache('16px'), null);
        assert.equal(parseChatFontCache('-16'), null);
    });

    it('sends with Enter, or with Ctrl/Cmd+Enter, as chat.sendKey says', () => {
        assert.equal(composerKeyAction(key({}), 'enter'), 'send');
        assert.equal(composerKeyAction(key({ shiftKey: true }), 'enter'), 'newline');
        assert.equal(composerKeyAction(key({ ctrlKey: true }), 'enter'), 'send');
        assert.equal(composerKeyAction(key({}), 'ctrlEnter'), 'newline');
        assert.equal(composerKeyAction(key({ shiftKey: true }), 'ctrlEnter'), 'newline');
        assert.equal(composerKeyAction(key({ ctrlKey: true }), 'ctrlEnter'), 'send');
        assert.equal(composerKeyAction(key({ metaKey: true }), 'ctrlEnter'), 'send');
        assert.equal(composerKeyAction(key({ isComposing: true }), 'enter'), null, 'an input method composing text never sends');
        assert.equal(composerKeyAction(key({ altKey: true }), 'enter'), 'sendNow');
        assert.equal(composerKeyAction(key({ altKey: true }), 'ctrlEnter'), 'sendNow');
        assert.equal(composerKeyAction(key({ altKey: true, shiftKey: true }), 'enter'), null);
        assert.equal(composerKeyAction(key({ altKey: true, ctrlKey: true }), 'enter'), null);
        assert.equal(composerKeyAction(key({ key: 'a' }), 'enter'), null);
    });

    it('opens tool cards as chat.toolCalls says', () => {
        assert.equal(toolCardOpen('auto', true), true);
        assert.equal(toolCardOpen('auto', false), false);
        assert.equal(toolCardOpen('collapsed', true), false);
        assert.equal(toolCardOpen('expanded', false), true);
    });

    it('starts a new chat with the agent agents.defaultAgent names, when it is usable', () => {
        const agent = (over: Partial<AgentView>): AgentView => ({ ref: 'acp:x', name: 'X', kind: 'acp', description: '', availability: 'ready', ...over });
        const agents = [agent({ ref: 'acp:claude-code', name: 'Claude Code' }), agent({ ref: 'acp:codex', name: 'Codex' }), agent({ ref: 'acp:gemini', name: 'Gemini CLI', availability: 'missing' })];
        assert.equal(preferredAgentRef('codex', agents), 'acp:codex');
        assert.equal(preferredAgentRef('acp:codex', agents), 'acp:codex');
        assert.equal(preferredAgentRef('claude code', agents), 'acp:claude-code');
        assert.equal(preferredAgentRef('', agents), null);
        assert.equal(defaultAgent(agents, 'acp:claude-code', 'Codex')?.ref, 'acp:codex', 'the setting wins over the last used');
        assert.equal(defaultAgent(agents, 'acp:codex', 'gemini')?.ref, 'acp:codex', 'a missing agent is skipped: the last used');
        assert.equal(defaultAgent(agents, null, '')?.ref, 'acp:claude-code', 'empty: the first usable');
    });

    it('plays the agent sound only when asked, and by default only in the background', () => {
        const on = { sound: true, soundOnlyWhenUnfocused: true };
        assert.equal(shouldPlayAgentSound('finished', false, on), true);
        assert.equal(shouldPlayAgentSound('finished', true, on), false);
        assert.equal(shouldPlayAgentSound('approval', true, { sound: true, soundOnlyWhenUnfocused: false }), true);
        assert.equal(shouldPlayAgentSound(null, false, on), false, 'a cancelled turn or a plain event is silent');
        assert.equal(shouldPlayAgentSound('failed', false, { sound: false, soundOnlyWhenUnfocused: true }), false);
    });
});

describe('XR scene and voice defaults shared with the extension (#714)', () => {
    it('maps every shared definition into an IDE setting of the same key, type and default', () => {
        for (const definition of SCENE_PREFERENCES) {
            const setting = SETTINGS.find((candidate) => candidate.key === definition.key);
            assert.ok(setting, definition.key);
            assert.equal(setting.type, definition.type);
            assert.equal(setting.default, definition.default);
            assert.equal(setting.category, definition.category, 'the shared category (Voice, Team)');
            if (setting.type === 'enum' && definition.type === 'enum') {
                assert.deepEqual(setting.options, definition.options);
            }
        }
    });

    it('#1013: the team setting reads in Spanish and reaches the payload', () => {
        const setting = settingDefinition('team.authorNames');
        assert.ok(setting);
        assert.equal(setting.category, 'Team');
        assert.equal(setting.userOnly, true);
        assert.notEqual(localizedSetting(setting, 'es').title, setting.title);
        const { effective } = resolveSettings({ 'team.authorNames': 'anonymous' }, null);
        assert.deepEqual(scenePreferencesPayload((key) => effective[key]).team, { authorNames: 'anonymous', aiNarrator: false });
    });

    it('#1012: the AI narrator of the newcomer tour is opt-in, reads in Spanish and reaches the payload', () => {
        const setting = settingDefinition('team.aiNarrator');
        assert.ok(setting);
        assert.equal(setting.category, 'Team');
        assert.equal(setting.default, false);
        assert.notEqual(localizedSetting(setting, 'es').title, setting.title);
        const { effective } = resolveSettings({ 'team.aiNarrator': true }, null);
        assert.equal(scenePreferencesPayload((key) => effective[key]).team.aiNarrator, true);
    });

    it('builds the scene payload from the settings in force', () => {
        const { effective } = resolveSettings({ 'voice.enabled': false, 'voice.language': 'es' }, null);
        assert.deepEqual(scenePreferencesPayload((key) => effective[key]), { version: 1, voice: { enabled: false, language: 'es', readAloud: 'all' }, team: { authorNames: 'initials', aiNarrator: false }, agentFlow: { realTime: true, speed: 1, director: false, seeThrough: true, heat: false, aiFace: true, aiRobot: 'original' }, agentData: { sceneSelection: true, agentTurns: true, metrics: true } });
    });
});
