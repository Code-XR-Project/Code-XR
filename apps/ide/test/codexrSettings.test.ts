import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettingsPatch } from '../src/shared/codexr.ts';
import { AVATARS, nextProfile } from '../src/main/codexr/settingsRules.ts';
import { serverActions } from '../src/renderer/codexr/serversModel.ts';
import { AVATAR_GALLERY, avatarPreview, isAvatarPreviewUri, nextAvatarIndex } from '@codexr/core/collaboration/avatarGallery';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

const ANONYMOUS = { identityMode: 'anonymous', customName: '', avatarId: 'auto' } as const;

describe('Code-XR settings payload (#400)', () => {
    it('accepts each known field with the right type', () => {
        assert.deepEqual(parseSettingsPatch({ displayName: 'Ada', avatarId: 'avatar-2', defaultPort: 3100, crossNetwork: false }),
            { displayName: 'Ada', avatarId: 'avatar-2', defaultPort: 3100, crossNetwork: false });
        assert.deepEqual(parseSettingsPatch({}), {});
    });

    it('refuses unknown fields, wrong types and ports out of range', () => {
        assert.throws(() => parseSettingsPatch(null), /Expected a settings change/);
        assert.throws(() => parseSettingsPatch([]), /Expected a settings change/);
        assert.throws(() => parseSettingsPatch({ mode: 'HTTPS' }), /Unknown setting: mode/);
        assert.throws(() => parseSettingsPatch({ defaultPort: 80 }), /1024 to 65535/);
        assert.throws(() => parseSettingsPatch({ defaultPort: 70000 }), /1024 to 65535/);
        assert.throws(() => parseSettingsPatch({ defaultPort: 3000.5 }), /whole number/);
        assert.throws(() => parseSettingsPatch({ defaultPort: '3000' }), /whole number/);
        assert.throws(() => parseSettingsPatch({ crossNetwork: 'yes' }), /on or off/);
        assert.throws(() => parseSettingsPatch({ displayName: 42 }), /must be text/);
        assert.throws(() => parseSettingsPatch({ displayName: 'x'.repeat(201) }), /must be text/);
        assert.throws(() => parseSettingsPatch({ avatarId: '<b>' }), /Unknown avatar/);
    });
});

describe('Code-XR profile rules (#400)', () => {
    it('offers Automatic and the core palette', () => {
        assert.equal(AVATARS[0]?.id, 'auto');
        assert.equal(AVATARS[0]?.color, null);
        assert.equal(AVATARS.length, 7);
        assert.ok(AVATARS.slice(1).every((avatar) => /^#[0-9a-f]{6}$/i.test(avatar.color ?? '')));
    });

    it('has a model preview and a name in both languages for every avatar (#548)', () => {
        const previews = new Set<string>();
        for (const avatar of AVATARS) {
            const preview = avatarPreview(avatar.id);
            assert.ok(isAvatarPreviewUri(preview), `${avatar.id} has no WebP preview`);
            previews.add(preview);
            if (avatar.color !== null) {
                const key = `codexr.settings.avatar.${avatar.id}`;
                assert.ok(Object.hasOwn(en, key) && Object.hasOwn(es, key), `${key} is missing from a catalogue`);
            }
        }
        assert.equal(previews.size, AVATARS.length, 'two avatars share a preview');
        assert.deepEqual(AVATARS.map((avatar) => avatar.id), AVATAR_GALLERY.map((card) => card.id), 'the Settings list and the core gallery disagree');
    });

    it('moves the gallery focus with the arrow keys, wrapping (#548)', () => {
        assert.equal(nextAvatarIndex(0, 'ArrowRight', 7), 1);
        assert.equal(nextAvatarIndex(6, 'ArrowDown', 7), 0);
        assert.equal(nextAvatarIndex(0, 'ArrowLeft', 7), 6);
        assert.equal(nextAvatarIndex(3, 'Home', 7), 0);
        assert.equal(nextAvatarIndex(3, 'End', 7), 6);
        assert.equal(nextAvatarIndex(3, 'a', 7), -1);
    });

    it('sets a custom name as the core cleans it', () => {
        assert.deepEqual(nextProfile(ANONYMOUS, { displayName: '  Ada   Lovelace ' }), { identityMode: 'custom', customName: 'Ada Lovelace', avatarId: 'auto' });
    });

    it('goes back to anonymous on an empty name', () => {
        assert.deepEqual(nextProfile({ identityMode: 'custom', customName: 'Ada', avatarId: 'avatar-1' }, { displayName: '   ' }), { identityMode: 'anonymous', customName: '', avatarId: 'avatar-1' });
    });

    it('refuses a name the core would not keep', () => {
        assert.throws(() => nextProfile(ANONYMOUS, { displayName: 'A' }), /2 to 32 characters/);
        assert.throws(() => nextProfile(ANONYMOUS, { displayName: 'x'.repeat(33) }), /2 to 32 characters/);
    });

    it('takes only the core avatars', () => {
        assert.equal(nextProfile(ANONYMOUS, { avatarId: 'avatar-6' }).avatarId, 'avatar-6');
        assert.throws(() => nextProfile(ANONYMOUS, { avatarId: 'avatar-99' }), /Unknown avatar/);
    });

    it('leaves the profile alone for other fields', () => {
        assert.deepEqual(nextProfile(ANONYMOUS, { defaultPort: 3001 }), ANONYMOUS);
    });
});

describe('sharing switch in the Servers section (#400)', () => {
    it('offers no share while cross-network connections are off, but still a stop', () => {
        const base = {
            id: 's', name: 'ide', kind: null, port: 3000, protocol: 'http' as const, localUrl: 'http://localhost:3000', lanUrl: null,
            startedAt: 0, participants: [],
        };
        const ids = (shared: boolean, allowed: boolean): string[] => serverActions({ ...base, share: { status: shared ? 'shared' : 'stopped', pendingRequests: 0 } }, allowed).map((item) => item.action);
        assert.ok(!ids(false, false).includes('share'));
        assert.ok(ids(false, true).includes('share'));
        assert.ok(ids(true, false).includes('stop-sharing'));
    });
});
