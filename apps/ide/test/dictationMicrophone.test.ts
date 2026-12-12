import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allowDictationMicrophone } from '../src/main/dictation/dictationMicrophonePolicy.ts';
import { DICTATION_ARM_MS, DICTATION_IPC_CHANNELS, DICTATION_IPC_EVENTS } from '../src/shared/dictation.ts';
import { ALLOWED_IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';
import { defaultKeybindings } from '../src/shared/defaultKeybindings.ts';
import { chatPreferences } from '../src/shared/workbenchPreferences.ts';
import { SETTINGS } from '../src/shared/settings.ts';

const ORIGINS = new Set(['codexr://app', 'http://codexr.localhost']);
const AUDIO = { requestingUrl: 'codexr://app/index.html', mediaTypes: ['audio'] };

describe('allowDictationMicrophone (#951)', () => {
    it('grants audio to the workbench page right after the dictation press', () => {
        assert.equal(allowDictationMicrophone('media', AUDIO, 1000, 1500, ORIGINS), true);
        assert.equal(allowDictationMicrophone('media', { ...AUDIO, requestingUrl: 'http://codexr.localhost/index.html' }, 1000, 1000 + DICTATION_ARM_MS, ORIGINS), true);
    });

    it('never without a recent press', () => {
        assert.equal(allowDictationMicrophone('media', AUDIO, null, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('media', AUDIO, 1000, 1001 + DICTATION_ARM_MS, ORIGINS), false);
        assert.equal(allowDictationMicrophone('media', AUDIO, 2000, 1000, ORIGINS), false);
    });

    it('never the camera, another permission, or another origin', () => {
        assert.equal(allowDictationMicrophone('media', { ...AUDIO, mediaTypes: ['audio', 'video'] }, 1000, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('media', { ...AUDIO, mediaTypes: [] }, 1000, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('display-capture', AUDIO, 1000, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('geolocation', AUDIO, 1000, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('media', { ...AUDIO, requestingUrl: 'http://127.0.0.1:3000/' }, 1000, 1500, ORIGINS), false);
        assert.equal(allowDictationMicrophone('media', { ...AUDIO, requestingUrl: 'codexr-webview://ext/index.html' }, 1000, 1500, ORIGINS), false);
    });
});

describe('dictation wiring (#951)', () => {
    it('its channels are in the IPC contract and its event in the events', () => {
        for (const channel of Object.values(DICTATION_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.ok(Object.values(IPC_EVENTS).includes(DICTATION_IPC_EVENTS.dictationMessage));
    });

    it('Ctrl+Shift+Space (Cmd+Shift+Space on macOS) toggles it by default', () => {
        assert.deepEqual(defaultKeybindings('chat.dictate', 'linux'), ['CmdOrCtrl+Shift+Space']);
        assert.deepEqual(defaultKeybindings('chat.dictate', 'darwin'), ['CmdOrCtrl+Shift+Space']);
    });

    it('chat.dictationLanguage: auto, en or es, auto for anything else', () => {
        assert.equal(chatPreferences(() => undefined).dictationLanguage, 'auto');
        assert.equal(chatPreferences((key) => (key === 'chat.dictationLanguage' ? 'es' : undefined)).dictationLanguage, 'es');
        assert.equal(chatPreferences((key) => (key === 'chat.dictationLanguage' ? 'fr' : undefined)).dictationLanguage, 'auto');
        assert.ok(SETTINGS.some((setting) => setting.key === 'chat.dictationLanguage'));
    });
});
