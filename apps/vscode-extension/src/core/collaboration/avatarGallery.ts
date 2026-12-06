import { AUTO_AVATAR_ID, COLLABORATION_AVATARS } from './collaborationProfile';
import { AVATAR_PREVIEWS } from './avatarPreviews';

/**
 * The avatar pickers of both hosts (the Code-XR IDE's Settings section and
 * the VS Code extension's "Choose Avatar" panel) show the same cards: the
 * scene's avatar model tinted in each palette colour, plus "Automatic" as a
 * silhouette. Pure, so both hosts and their tests share it; labels stay
 * English here and each host translates them by id.
 */
export interface AvatarCard {
    readonly id: string;
    readonly label: string;
    /** The palette colour; null for automatic. */
    readonly color: string | null;
    /** A data:image/webp URI rendered from the scene's avatar model. */
    readonly preview: string;
}

export const AUTO_AVATAR_LABEL = 'Automatic';

export const AVATAR_GALLERY: readonly AvatarCard[] = [
    { id: AUTO_AVATAR_ID, label: AUTO_AVATAR_LABEL, color: null, preview: avatarPreview(AUTO_AVATAR_ID) },
    ...COLLABORATION_AVATARS.map((avatar) => ({
        id: avatar.id,
        label: avatar.label,
        color: avatar.color,
        preview: avatarPreview(avatar.id),
    })),
];

/** The preview of an avatar id; the automatic silhouette for an id without one. */
export function avatarPreview(avatarId: string): string {
    return AVATAR_PREVIEWS[avatarId] ?? AVATAR_PREVIEWS[AUTO_AVATAR_ID] ?? '';
}

/** True for the previews a page may put in an <img src>: our own WebP data URIs. */
export function isAvatarPreviewUri(value: unknown): value is string {
    return typeof value === 'string' && /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(value);
}

/**
 * The card a roving-focus picker moves to on an arrow key, wrapping at both
 * ends; Home and End jump to the first and last card. -1 for any other key.
 */
export function nextAvatarIndex(current: number, key: string, count: number): number {
    if (count <= 0) {
        return -1;
    }
    switch (key) {
        case 'ArrowRight':
        case 'ArrowDown':
            return (current + 1 + count) % count;
        case 'ArrowLeft':
        case 'ArrowUp':
            return (current - 1 + count) % count;
        case 'Home':
            return 0;
        case 'End':
            return count - 1;
        default:
            return -1;
    }
}
