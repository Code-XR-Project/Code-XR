import { getHost } from '../host/hostRegistry';
import { getActiveServerRegistry } from '../server/registry/activeServerRegistry';
import { domGuestTerms, folderGuestTerms, guestChatTerms, guestTerms, HOW_GUESTS_ENTER } from './sharingTerms';

/** What the person agrees to before the scene leaves their network (#1219), in the words of `/code-xr share`. */

const AI = 'your AI agent';
const CHAT = 'its chat';

async function agree(question: string, detail: readonly string[], yes: string): Promise<boolean> {
    return await getHost().notifier.confirm(question, { detail: detail.join('\n\n'), actions: [yes] }) === yes;
}

function termsOf(analysisMode: string | undefined): string[] {
    if (!analysisMode) {
        return folderGuestTerms(AI);
    }
    const terms = analysisMode === 'VisualizeDOM' ? domGuestTerms : guestTerms;
    return [...terms(AI, CHAT), `They hear what Code-XR's voice reads of ${AI}. Each can mute it.`];
}

/** Before one server is shared because the person asked. */
export function confirmSharing(serverId: string): Promise<boolean> {
    return agree('Open this scene to the internet?', [
        HOW_GUESTS_ENTER,
        ...termsOf(getActiveServerRegistry().getServer(serverId)?.metadata?.analysisMode),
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
        'A DOM visualization is an exception: its guests receive the whole HTML of the page, with its scripts, comments and hidden fields.',
        'So is a server of your own page or data: its guests can get any file of its folder and subfolders, except those whose name starts with a dot.',
    ], 'Turn it on');
}
