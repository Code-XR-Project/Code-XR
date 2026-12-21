import { ASSIGNABLE_AVATAR_IDS, AUTO_AVATAR_ID, COLLABORATION_AVATARS, sanitizeCollaborationName, type CollaborationProfile } from '@codexr/core/collaboration/collaborationProfile';
import { MAX_DISPLAY_NAME, type AvatarChoice, type CodeXrSettingsPatch } from '../../shared/codexr.ts';

/**
 * #400 (CI8): the core's rules for a collaboration profile, applied to a
 * change from the Settings section. Pure, so they are unit-tested.
 */

/**
 * Automatic, then the core's palette: the order of the core's AVATAR_GALLERY,
 * whose previews the renderer reads itself (#548), so the sidecar does not
 * carry them.
 */
export const AVATARS: readonly AvatarChoice[] = [
    { id: AUTO_AVATAR_ID, label: 'Automatic', color: null },
    ...COLLABORATION_AVATARS.map((avatar) => ({ id: avatar.id, label: avatar.label, color: avatar.color })),
];

/** The profile a patch makes: a name the core accepts, or an error saying why not. */
export function nextProfile(current: CollaborationProfile, patch: CodeXrSettingsPatch): CollaborationProfile {
    let { identityMode, customName, avatarId } = current;
    if (patch.displayName !== undefined) {
        const wanted = patch.displayName.trim();
        if (wanted === '') {
            identityMode = 'anonymous';
            customName = '';
        } else {
            const name = sanitizeCollaborationName(wanted);
            if (name === '') {
                throw new Error(`A display name has 2 to ${MAX_DISPLAY_NAME} characters.`);
            }
            identityMode = 'custom';
            customName = name;
        }
    }
    if (patch.avatarId !== undefined) {
        if (!ASSIGNABLE_AVATAR_IDS.has(patch.avatarId)) {
            throw new Error('Unknown avatar.');
        }
        avatarId = patch.avatarId;
    }
    return { identityMode, customName, avatarId };
}

