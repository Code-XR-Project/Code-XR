import type { ServerSettings } from '../../../core/server/serverSettingsManager';

/** How each server setting reads in Server Configuration and in its menus. */

export const HTTP_MODES = {
    http: 'HTTP',
    generated: 'HTTPS (generated local certificates)',
    custom: 'HTTPS (custom certificates)',
} as const;

export function describeHttpMode({ mode, https }: Pick<ServerSettings, 'mode' | 'https'>): string {
    if (mode === 'HTTP') {
        return HTTP_MODES.http;
    }
    if (https.certSource === 'default') {
        return HTTP_MODES.generated;
    }
    return `${HTTP_MODES.custom} ${https.certPath && https.keyPath ? `[Cert: ${https.certPath}, Key: ${https.keyPath}]` : '[Paths not configured]'}`;
}

export function describeOpenMode(openMode: ServerSettings['launch']['openMode']): string {
    return openMode === 'browser' ? 'Browser' : 'Lateral Panel';
}
