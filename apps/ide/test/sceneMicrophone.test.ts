import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allowMicrophonePermission } from '../src/main/analysis/sceneMicrophonePolicy.ts';

const SCENE = 'http://127.0.0.1:3000/index.html';

describe('allowMicrophonePermission (#687)', () => {
    it('grants the microphone to the scene\'s own page', () => {
        assert.equal(allowMicrophonePermission('media', { requestingUrl: 'http://127.0.0.1:3000/', mediaTypes: ['audio'] }, SCENE), true);
    });

    it('never the camera, nor audio with video, nor a request without media types', () => {
        assert.equal(allowMicrophonePermission('media', { requestingUrl: SCENE, mediaTypes: ['video'] }, SCENE), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: SCENE, mediaTypes: ['audio', 'video'] }, SCENE), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: SCENE }, SCENE), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: SCENE, mediaTypes: [] }, SCENE), false);
        for (const permission of ['geolocation', 'notifications', 'unknown', 'display-capture']) {
            assert.equal(allowMicrophonePermission(permission, { requestingUrl: SCENE, mediaTypes: ['audio'] }, SCENE), false, permission);
        }
    });

    it('only from the scene\'s own loopback server', () => {
        assert.equal(allowMicrophonePermission('media', { requestingUrl: 'http://127.0.0.1:4000/', mediaTypes: ['audio'] }, SCENE), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: 'https://example.com/', mediaTypes: ['audio'] }, 'https://example.com/'), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: SCENE, mediaTypes: ['audio'] }, null), false);
        assert.equal(allowMicrophonePermission('media', { requestingUrl: 'not a url', mediaTypes: ['audio'] }, SCENE), false);
    });
});
