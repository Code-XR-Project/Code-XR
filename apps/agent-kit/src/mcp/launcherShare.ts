import { qrTerminalText } from '@codexr/core/xr/headsetQr';
import type { HeadsetAccess } from '../runtime/kitRuntime';
import type { ShareStatus } from '../runtime/sceneShare';
import type { LauncherActions, LauncherAnswer } from './launcherCommand';

/**
 * `/code-xr share`: who else can open the scene (#1194). By default the local
 * network (#1181); `off`, only this computer; `internet on`, people on other
 * networks too (#1166), until `internet off` leaves the local network as it
 * was. What the internet asks says all a guest sees and can do, because
 * opening it is the person's decision and nobody else's. The core holds the
 * guest to that text (core/server/remote/guestView.ts): change both or neither.
 */

/** What can follow `share`, for help and Tab. */
export interface ShareWord {
    readonly name: string;
    readonly does: string;
    readonly takes?: string;
    readonly words?: readonly ShareWord[];
}

export const SHARE_WORDS: readonly ShareWord[] = [
    { name: 'on', does: 'open the scene to your local network' },
    { name: 'off', does: 'only this computer: closes the local network and the internet' },
    {
        name: 'internet', does: 'let people on other networks in', takes: '[on|off]',
        words: [{ name: 'on', does: 'a link and a code for each person (asks first)' }, { name: 'off', does: 'close that link; your local network stays as it is' }],
    },
    { name: 'copy', does: 'copy the link to the clipboard', takes: '[code]', words: [{ name: 'code', does: 'copy the code of the last person who asked to enter' }] },
    {
        name: 'chat', does: 'let guests from the internet read this chat too', takes: '[on|off]',
        words: [{ name: 'on', does: 'they read it in Agent Flow and beside the shared screen (asks first)' }, { name: 'off', does: 'they do not read it any more' }],
    },
    { name: 'kick', does: 'put a guest from the internet out', takes: '<name>' },
];

export const SHARE_USAGE = 'How to use it: /code-xr share, /code-xr share on, /code-xr share off, /code-xr share internet on, /code-xr share internet off, /code-xr share copy, /code-xr share copy code, /code-xr share chat on, /code-xr share chat off, /code-xr share kick <name>.';

type ShareActions = Pick<LauncherActions, 'status' | 'currentSettings' | 'applySettings' | 'openForHeadset' | 'shareDownload' | 'share' | 'shareChat' | 'removeGuest' | 'stopSharing'>;

const people = (names: readonly string[]): string => (names.length ? names.join(', ') : 'nobody yet');

export function shareLine(share: ShareStatus): string {
    return `Shared on the internet: ${share.url} (inside: ${people(share.guests)}${share.waiting.length ? `; waiting: ${people(share.waiting.map((guest) => guest.name))}` : ''})`;
}

function describeInternet(share: ShareStatus): string {
    return [
        share.advice ? 'The scene is shared on the internet. Its link does not open for now:' : 'The scene is shared on the internet. Send this link to whoever you want in it:',
        share.url,
        // Before the QR code: a phone that opens the link too early is told for a while that it does not exist.
        share.advice ? `WARNING: ${share.advice}` : 'The link is active: it opens from this computer. Another network can need a minute more.',
        qrTerminalText(share.url),
        'Whoever opens it writes a name and waits. You get a code for them here, above the prompt: give it to them only if you know who it is.',
        `Inside: ${people(share.guests)}.`,
        ...share.waiting.map(({ name, code }) => (code ? `Waiting: ${name}, code ${code}` : `Waiting: ${name}, who failed too many codes: give them another one from the People panel of the scene.`)),
        share.chat ? 'Guests can read this chat. /code-xr share chat off takes it back.' : 'Guests hear what Code-XR\'s voice reads of Claude, but cannot read this chat. /code-xr share chat on lets them.',
        '/code-xr share shows this again. /code-xr share copy copies the link. /code-xr share kick <name> puts somebody out. /code-xr share internet off closes the link and leaves your local network as it was. /code-xr share off closes both.',
    ].join('\n');
}

const NOT_ON_INTERNET = 'The scene is not shared on the internet.';

/** What the person has to know about the certificate. */
function certificateLines({ certificate, problem, named }: HeadsetAccess): string[] {
    if (certificate === 'none') {
        return ['Warning: without a certificate a VR headset shows the scene in its browser, but cannot enter VR, and anybody on this network could read what is sent. For VR: /code-xr config certificate code-xr, then /code-xr share.'];
    }
    if (certificate === 'own') {
        return [named.length
            ? `Your certificate is not for this address, so the browser warns. If its name leads to this computer, use: ${named.join(', ')}`
            : 'It uses your certificate. A device that does not trust who signed it warns the first time.'];
    }
    return [
        ...(problem ? [`Your own certificate cannot be used (${problem}), so this is the one Code-XR makes. Put it right with /code-xr config certificateFile and certificateKey, then /code-xr share.`] : []),
        'The first time the browser warns about the certificate, which this computer made: choose Advanced, then Proceed.',
    ];
}

/** The link for the local network (#1181). */
export function describeHeadset(access: HeadsetAccess): string {
    return [
        `A headset, a phone or another computer on this network opens it with:`,
        access.url,
        qrTerminalText(access.url),
        ...(access.others.length ? [`If it does not load, try: ${access.others.map((other) => `${other.url} (${other.name})`).join(', ')}`] : []),
        ...certificateLines(access),
        'If this computer\'s firewall asks, allow it on private networks.',
        'Only who has this link gets in. They see the project\'s files and measurements, its Git history and this chat in Agent Flow (your prompts, the commands Claude runs), and can move things in the scene. They cannot talk to Claude, or open or change a file.',
        '/code-xr share shows this again. /code-xr share copy copies the link. /code-xr share off closes it, and it stays closed until /code-xr share on. For people on other networks: /code-xr share internet on.',
    ].join('\n');
}

/** Who else can open the scene, with the link to send; the internet's when it is on, the local network's otherwise. */
export async function describeSharing(runtime: ShareActions): Promise<string> {
    const { share } = await runtime.status();
    const local = runtime.currentSettings()['network'] === false
        ? null
        // The scene is open either way: a computer on no network, or a port it cannot take, is only said.
        : await runtime.openForHeadset().catch((error: unknown) => `Not open to the network: ${error instanceof Error ? error.message : String(error)}`);
    if (share) {
        const also = local === null ? 'Your local network cannot open it: /code-xr share on opens it there too.' : typeof local === 'string' ? local : `Your local network opens it too, without a code:\n${local.url}`;
        return `${describeInternet(share)}\n${also}`;
    }
    if (local === null) {
        return 'Only this computer can open it. /code-xr share on opens it to your local network, /code-xr share internet on to other networks.';
    }
    return typeof local === 'string' ? local : describeHeadset(local);
}

/** The link people get in with now, for the clipboard; it changes nothing. */
async function copy(runtime: ShareActions): Promise<LauncherAnswer> {
    const { scene, servedHere, share, headset } = await runtime.status();
    const url = scene && servedHere ? share?.url ?? headset?.url : undefined;
    return url
        ? { text: `Copy it from here, both lines if it takes two:\n${url}`, copy: { value: url, done: `Copied:\n${url}` } }
        : { text: 'There is no link to copy: only this computer can open the scene, or none is open. See /code-xr share.' };
}

/** The code of the last person who asked to enter (#1199). */
async function copyCode(runtime: ShareActions): Promise<LauncherAnswer> {
    const { share } = await runtime.status();
    const last = share?.waiting.filter((guest) => guest.code).at(-1);
    return last?.code
        ? { text: `The code of ${last.name}: ${last.code}`, copy: { value: last.code, done: `Copied the code of ${last.name}: ${last.code}` } }
        : { text: 'There is no code to copy: nobody waits to enter.' };
}

/** Turns the local network on or off for good; the answer stores it in Claude Code. */
async function setNetwork(runtime: ShareActions, network: boolean): Promise<Pick<LauncherAnswer, 'set'>> {
    const settings = runtime.currentSettings();
    if (settings['network'] === network) {
        return {};
    }
    await runtime.applySettings({ ...settings, network });
    return { set: { network } };
}

async function show(runtime: ShareActions, stored: Pick<LauncherAnswer, 'set'> = {}): Promise<LauncherAnswer> {
    const { scene, servedHere, share } = await runtime.status();
    if (!scene || !servedHere) {
        return { text: `No Code-XR scene is open from this chat. /code-xr opens it${runtime.currentSettings()['network'] === false ? ', only on this computer' : ', on your local network too'}.`, ...stored };
    }
    return { text: await describeSharing(runtime), ...stored, ...(share ? { shared: true } : {}) };
}

/** Nobody but this computer, however they came in: what closes the internet too can never leave it open by mistake. */
async function off(runtime: ShareActions): Promise<LauncherAnswer> {
    const { headset } = await runtime.status();
    const wasOnInternet = await runtime.stopSharing();
    const stored = await setNetwork(runtime, false);
    const from = [...(headset ? ['your local network'] : []), ...(wasOnInternet ? ['the internet'] : [])];
    if (!from.length && !stored.set) {
        return { text: 'It was already off: only this computer can open the scene. /code-xr share on turns it on.' };
    }
    return {
        text: `Only this computer can open the scene.${from.length ? ` Who came in from ${from.join(' or ')} is out.` : ''} It stays so, in later scenes too, until /code-xr share on.`,
        ...stored,
    };
}

async function openInternet(runtime: ShareActions, agreed: boolean): Promise<LauncherAnswer> {
    const { scene, servedHere, share } = await runtime.status();
    if (!scene || !servedHere) {
        return { text: 'No Code-XR scene is open from this chat. Open it with /code-xr first.' };
    }
    if (share) {
        return show(runtime);
    }
    if (agreed) {
        await runtime.share();
        return show(runtime);
    }
    const download = await runtime.shareDownload();
    const terms = [
        'Open this scene to the internet? Cloudflare gives it a temporary public link. To enter, each person needs the link and a code that only you see.',
        'They see: this project\'s name, its files and functions with their paths and measurements, its dependencies, its Git history (commit messages and authors), which files Claude reads and changes, and any screen you share in the scene.',
        'They do not see: the code, the text of this chat, the commands Claude runs, or where the project is on this computer.',
        'They can move around, change which analysis everybody sees and start comparisons, and share their own screen. They cannot talk to Claude, or open or change a file.',
        'They hear Claude: when you talk to it from the scene, what Code-XR\'s voice reads (Claude\'s messages while it works and its answers, never your words) sounds for them too. Each can mute it. To have nothing read: /code-xr config readAloud off.',
        ...(download ? [`It first downloads cloudflared ${download.version}, Cloudflare's tunnel program (${download.size}, once, from its GitHub, checked by its SHA-256).`] : []),
        'It ends with /code-xr share internet off, /code-xr stop, or this chat.',
    ].join('\n');
    return { text: terms, confirm: { question: terms, yes: download ? 'Download and share' : 'Share it', destructive: true, typed: '/code-xr share internet on confirm', busy: 'Code-XR: asking Cloudflare for a link' } };
}

async function openChat(runtime: ShareActions, agreed: boolean): Promise<LauncherAnswer> {
    const { share } = await runtime.status();
    if (!share) {
        return { text: `${NOT_ON_INTERNET} /code-xr share internet on does it, without this chat; then /code-xr share chat on adds it. On your local network they already see it.` };
    }
    if (share.chat) {
        return { text: 'Guests can already read this chat. /code-xr share chat off takes it back.' };
    }
    if (!agreed) {
        const terms = [
            'Let the guests read this chat in Agent Flow?',
            'They will see your prompts, the commands Claude runs, the titles of its steps and sub-agents, and the names of your MCP servers: those of this chat so far, and what comes next.',
            'They still cannot write or talk to Claude. /code-xr share chat off takes it back: what they have read by then, they have read.',
        ].join('\n');
        return { text: terms, confirm: { question: terms, yes: 'Let them read it', destructive: true, typed: '/code-xr share chat on confirm' } };
    }
    runtime.shareChat(true);
    return { text: 'Guests can read the conversation beside the shared screen now, and this chat in Agent Flow from its next step on or as soon as they reload the page. /code-xr share chat off takes it back.', shared: true };
}

async function closeChat(runtime: ShareActions): Promise<LauncherAnswer> {
    const { share } = await runtime.status();
    if (!share) {
        return { text: `${NOT_ON_INTERNET} On your local network they see this chat until /code-xr share off.` };
    }
    if (!share.chat) {
        return { text: 'Guests could not read this chat. /code-xr share chat on lets them.', shared: true };
    }
    runtime.shareChat(false);
    return { text: 'Guests cannot read this chat any more: the conversation beside the shared screen is gone for them, and nothing new of it reaches them in Agent Flow. What they already read there stays on their page until they reload it. Your local network still sees it.', shared: true };
}

async function closeInternet(runtime: ShareActions): Promise<LauncherAnswer> {
    const closed = await runtime.stopSharing();
    const now = await show(runtime);
    return { ...now, text: `${closed ? 'The internet link is closed and everybody who came through it is out.' : NOT_ON_INTERNET}\n${now.text}` };
}

/** Runs `/code-xr share <rest>`; null when `rest` is not something it takes. */
export async function runShare(runtime: ShareActions, rest: string, confirmed: boolean): Promise<LauncherAnswer | null> {
    const [word = '', ...more] = rest.split(/\s+/);
    const typed = more.join(' ');
    switch (word.toLowerCase()) {
        case '':
            return show(runtime);
        case 'on':
            return typed ? null : show(runtime, await setNetwork(runtime, true));
        case 'off':
            return typed ? null : off(runtime);
        case 'internet':
            switch (typed.toLowerCase()) {
                case '':
                case 'on':
                    return openInternet(runtime, confirmed);
                case 'on confirm':
                    return openInternet(runtime, true);
                case 'off':
                    return closeInternet(runtime);
                default:
                    return null;
            }
        case 'copy':
            return !typed ? copy(runtime) : typed.toLowerCase() === 'code' ? copyCode(runtime) : null;
        case 'chat':
            switch (typed.toLowerCase()) {
                case '':
                case 'on':
                    return openChat(runtime, confirmed);
                case 'on confirm':
                    return openChat(runtime, true);
                case 'off':
                    return closeChat(runtime);
                default:
                    return null;
            }
        case 'kick': {
            if (!(await runtime.status()).share) {
                return { text: NOT_ON_INTERNET };
            }
            const result = runtime.removeGuest(typed);
            return {
                text: 'removed' in result
                    ? `${result.removed.join(', ')} is out, and the link does not work for them any more. The People panel of the scene can let them back in.`
                    : `${typed ? `No single guest is called "${typed}".` : 'Who? /code-xr share kick <name>.'} Inside: ${people(result.candidates)}.`,
            };
        }
        default:
            return null;
    }
}
