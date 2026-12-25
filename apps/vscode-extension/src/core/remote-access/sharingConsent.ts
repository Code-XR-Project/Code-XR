import { getHost } from '../host/hostRegistry';
import { getActiveServerRegistry } from '../server/registry/activeServerRegistry';
import { domGuestTerms, guestChatTerms, guestTerms, HOW_GUESTS_ENTER } from './sharingTerms';

/** What the person agrees to before the scene leaves their network (#1219), in the words of `/code-xr share`. */

const AI = 'your AI agent';
const CHAT = 'its chat';

async function agree(question: string, detail: readonly string[], yes: string): Promise<boolean> {
    return await getHost().notifier.confirm(question, { detail: detail.join('\n\n'), actions: [yes] }) === yes;
}

/** Before one server is shared because the person asked. */
export function confirmSharing(serverId: string): Promise<boolean> {
    const isDom = getActiveServerRegistry().getServer(serverId)?.metadata?.analysisMode === 'VisualizeDOM';
    return agree('Open this scene to the internet?', [
        HOW_GUESTS_ENTER,
        ...(isDom ? domGuestTerms : guestTerms)(AI, CHAT),
        `They hear what Code-XR's voice reads of ${AI}. Each can mute it.`,
    ], 'Share it');
}

export function confirmGuestsReadChat(): Promise<boolean> {
    return agree('Let the guests read your AI chat in Agent Flow?', [
        guestChatTerms(AI, CHAT),
        `They still cannot write or talk to ${AI}. You can take it back: what they have read by then, they have read.`,
    ], 'Let them read it');
}

/** Before every server that starts is shared by itself. */
export function confirmSharingEverything(): Promise<boolean> {
    return agree('Open an internet link with every analysis?', [
        'Every server you start is shared by itself until you turn this off.',
        HOW_GUESTS_ENTER,
        ...guestTerms(AI, CHAT),
        'A DOM visualization is the exception: its guests receive the whole HTML of the page, with its scripts, comments and hidden fields.',
    ], 'Turn it on');
}
