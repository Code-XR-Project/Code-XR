import { qrTerminalText } from '@codexr/core/xr/headsetQr';
import type { ShareStatus } from '../runtime/sceneShare';
import type { LauncherActions, LauncherAnswer } from './launcherCommand';

/**
 * `/code-xr share` (#1166): the scene for people on other networks. What it
 * asks says all a guest sees and can do, because opening it to the internet
 * is the person's decision and nobody else's. The core holds the guest to
 * that text (core/server/remote/guestView.ts): change both or neither.
 */

/** What can follow `share`, for help and Tab. */
export const SHARE_WORDS: readonly (readonly [name: string, does: string, takes?: string])[] = [
    ['on', 'share the scene (asks first)'],
    ['off', 'close the link; the scene stays open here'],
    ['chat', 'let guests read this chat in Agent Flow too (asks first)'],
    ['kick', 'put a guest out', '<name>'],
];

export const SHARE_USAGE = 'How to use it: /code-xr share, /code-xr share on, /code-xr share off, /code-xr share chat, /code-xr share kick <name>.';

type ShareActions = Pick<LauncherActions, 'status' | 'shareDownload' | 'share' | 'shareChat' | 'removeGuest' | 'stopSharing'>;

const people = (names: readonly string[]): string => (names.length ? names.join(', ') : 'nobody yet');

export function shareLine(share: ShareStatus): string {
    return `Shared on the internet: ${share.url} (inside: ${people(share.guests)}${share.waiting.length ? `; waiting: ${people(share.waiting.map((guest) => guest.name))}` : ''})`;
}

function describeShare(share: ShareStatus): string {
    return [
        share.advice ? 'The scene is shared. Its link does not open for now:' : 'The scene is shared. Send this link to whoever you want in it:',
        share.url,
        // Before the QR code: a phone that opens the link too early is told for a while that it does not exist.
        share.advice ? `WARNING: ${share.advice}` : 'The link is active: it opens from this computer. Another network can need a minute more.',
        qrTerminalText(share.url),
        'Whoever opens it writes a name and waits. You get a code for them here and in your scene: give it to them only if you know who it is.',
        `Inside: ${people(share.guests)}.`,
        ...share.waiting.map(({ name, code }) => (code ? `Waiting: ${name}, code ${code}` : `Waiting: ${name}, who failed too many codes and has to open the link again.`)),
        share.chat ? 'Guests can read this chat in Agent Flow.' : 'Guests hear what Code-XR\'s voice reads of Claude, but cannot read this chat. /code-xr share chat lets them.',
        '/code-xr share shows this again. /code-xr share kick <name> puts somebody out. /code-xr share off closes the link.',
    ].join('\n');
}

async function open(runtime: ShareActions, agreed: boolean): Promise<LauncherAnswer> {
    const { scene, servedHere, share } = await runtime.status();
    if (!scene || !servedHere) {
        return { text: 'No Code-XR scene is open from this chat. Open it with /code-xr first.' };
    }
    if (share) {
        return { text: describeShare(share), shared: true };
    }
    if (agreed) {
        return { text: describeShare(await runtime.share()), shared: true };
    }
    const download = await runtime.shareDownload();
    const terms = [
        'Open this scene to the internet? Cloudflare gives it a temporary public link. To enter, each person needs the link and a code that only you see.',
        'They see: this project\'s name, its files and functions with their paths and measurements, its dependencies, its Git history (commit messages and authors), which files Claude reads and changes, and any screen you share in the scene.',
        'They do not see: the code, the text of this chat, the commands Claude runs, or where the project is on this computer.',
        'They can move around, change which analysis everybody sees and start comparisons, and share their own screen. They cannot talk to Claude, or open or change a file.',
        'They hear Claude: when you talk to it from the scene, what Code-XR\'s voice reads (Claude\'s messages while it works and its answers, never your words) sounds for them too. Each can mute it. To have nothing read: /code-xr config readAloud off.',
        ...(download ? [`It first downloads cloudflared ${download.version}, Cloudflare's tunnel program (${download.size}, once, from its GitHub, checked by its SHA-256).`] : []),
        'It ends with /code-xr share off, /code-xr stop, or this chat.',
    ].join('\n');
    return { text: terms, confirm: { question: terms, yes: download ? 'Download and share' : 'Share it', destructive: true, typed: '/code-xr share on confirm', busy: 'Code-XR: asking Cloudflare for a link' } };
}

async function openChat(runtime: ShareActions, agreed: boolean): Promise<LauncherAnswer> {
    const { share } = await runtime.status();
    if (!share) {
        return { text: 'The scene is not shared. /code-xr share on does it, without this chat; then /code-xr share chat adds it.' };
    }
    if (share.chat) {
        return { text: 'Guests can already read this chat in Agent Flow. To take it back: /code-xr share off, then /code-xr share on.' };
    }
    if (!agreed) {
        const terms = [
            'Let the guests read this chat in Agent Flow?',
            'They will see your prompts, the commands Claude runs, the titles of its steps and sub-agents, and the names of your MCP servers: those of this chat so far, and what comes next.',
            'They still cannot write or talk to Claude. To take it back, close the link with /code-xr share off.',
        ].join('\n');
        return { text: terms, confirm: { question: terms, yes: 'Let them read it', destructive: true, typed: '/code-xr share chat confirm' } };
    }
    runtime.shareChat();
    return { text: 'Guests can read this chat in Agent Flow, from its next step on or as soon as they reload the page.', shared: true };
}

/** Runs `/code-xr share <rest>`; null when `rest` is not something it takes. */
export async function runShare(runtime: ShareActions, rest: string, confirmed: boolean): Promise<LauncherAnswer | null> {
    const [word = '', ...more] = rest.split(/\s+/);
    const typed = more.join(' ');
    const agreed = confirmed || typed.toLowerCase() === 'confirm';
    switch (word.toLowerCase()) {
        case '':
            return open(runtime, confirmed);
        case 'on':
            return typed && !agreed ? null : open(runtime, agreed);
        case 'confirm':
            return typed ? null : open(runtime, true);
        case 'chat':
            return typed && !agreed ? null : openChat(runtime, agreed);
        case 'off':
        case 'stop':
            return typed ? null : { text: await runtime.stopSharing() ? 'The link is closed and everybody who came through it is out. The scene stays open here.' : 'The scene was not shared.' };
        case 'kick': {
            if (!(await runtime.status()).share) {
                return { text: 'The scene is not shared.' };
            }
            const result = runtime.removeGuest(typed);
            return {
                text: 'removed' in result
                    ? `${result.removed.join(', ')} is out. To come back they need a new code from you.`
                    : `${typed ? `No single guest is called "${typed}".` : 'Who? /code-xr share kick <name>.'} Inside: ${people(result.candidates)}.`,
            };
        }
        default:
            return null;
    }
}
