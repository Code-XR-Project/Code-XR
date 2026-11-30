/** #177: what the trust view shows and offers, apart from the DOM (unit-tested in Node). */
import type { WorkspaceTrustInfo } from '../shared/api.ts';
import { t } from '../shared/i18n/i18n.ts';

/** CI13 (#405): read in the display language. */
export function restrictedSummary(): string {
    return t('trust.summary');
}

export type TrustChoice = 'folder' | 'parent' | 'restrict';

export interface TrustPickItem {
    readonly id: TrustChoice;
    readonly label: string;
    readonly description?: string;
}

export function lastSegment(folder: string): string {
    return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

/** The choices "Manage Workspace Trust" offers for the folder as it stands. */
export function trustChoices(info: WorkspaceTrustInfo): TrustPickItem[] {
    if (!info.folder) {
        return [];
    }
    const items: TrustPickItem[] = [];
    if (info.state !== 'trusted' || info.trustedThrough !== info.folder) {
        items.push({ id: 'folder', label: t('trust.pick.folder'), description: info.folder });
    }
    if (info.parent && info.trustedThrough !== info.parent) {
        items.push({ id: 'parent', label: t('trust.pick.parent', { name: lastSegment(info.parent) }), description: info.parent });
    }
    if (info.state !== 'restricted') {
        items.push({ id: 'restrict', label: t('trust.pick.restrict'), description: t('trust.pick.restrictDetail') });
    }
    return items;
}

export function trustTooltip(info: WorkspaceTrustInfo): string {
    if (info.state === 'trusted') {
        return info.trustedThrough && info.trustedThrough !== info.folder ? t('trust.trustedThrough', { path: info.trustedThrough }) : t('trust.trusted');
    }
    return t('trust.tooltip', { state: info.state === 'unknown' ? t('trust.notTrustedYet') : t('trust.restrictedMode'), summary: restrictedSummary() });
}
