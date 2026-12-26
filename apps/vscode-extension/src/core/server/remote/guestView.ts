import * as fs from 'fs';
import type * as http from 'http';
import * as os from 'os';
import { guestDataset, guestEntity, guestSources, isAgentFlowDataset } from '../../agent-flow/agentFlowGuestView';
import { withoutLocalPaths, type LocalPathReplacement } from '../../common/localPaths';
import { withoutConversation } from '../analysis/agentChatLog';
import { sendErrorResponse } from '../http/httpRespond';

/**
 * What a guest from another network gets of what this server says (#1166).
 * One place for every HTTP answer and every room message, so a new endpoint
 * or message cannot forget it:
 * - where the project is on this computer (the folders above it, a Windows
 *   user name among them) never leaves it: `C:\Users\Ana\shop\src` reads
 *   `C:\-\-\shop\src`. As many folders as before, so the city is laid out the
 *   same for everyone; a guest's own messages are read back the other way.
 *   The same for the folder a link leads to, the folders above and the home of the user, wherever a text
 *   names them: git and the file system write them in their errors (#1492);
 * - the signature of a function is code, with its default values (`connect(host="...")`): no page shows it, and
 *   guests are told they do not see the code (#1488);
 * - without the chat (`chatVisible: false`, how it starts), Agent Flow is the reduced one of
 *   agentFlowGuestView.ts;
 * - the conversation of the panel beside the shared screen (#1202) is empty
 *   until the host says otherwise (`conversationVisible`), except for the
 *   local network, which has a view of its own and always reads it.
 */

type Json = Record<string, unknown>;

interface Rewrite {
    readonly from: RegExp;
    readonly to: string;
}

interface Rewrites {
    readonly toGuest: readonly Rewrite[];
    readonly fromGuest: readonly Rewrite[];
    /** What else names a folder of this computer; not read back. */
    readonly hidden: readonly LocalPathReplacement[];
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `text` as it stands inside a JSON string. */
const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** The project folder's path without the names of the folders above it. */
export function guestRoot(root: string): string {
    const parts = root.replace(/[\\/]+$/, '').split(/([\\/])/);
    const last = parts.length - 1;
    // The drive letter stays: the scene takes it off a path by itself, and names nobody.
    return parts.map((part, index) => (index === last || index % 2 === 1 || part === '' || /^[a-z]:$/i.test(part) ? part : '-')).join('');
}

/** `/home/ana` and `/home/ana/work` for `/home/ana/work/shop`. A single name (`/home`) says nothing about anybody. */
function foldersAbove(root: string): string[] {
    const ends = Array.from(root.matchAll(/[\\/]/g), (match) => match.index).filter((index) => index > 0);
    return ends.slice(1).map((end) => root.slice(0, end));
}

/** Without the drive letter: some of what a scene gets has none (`normalizeBabiaPath`), and the rest matches as well. */
const withoutDrive = (folder: string): string => folder.replace(/[\\/]+$/, '').replace(/^[a-z]:(?=[\\/])/i, '');

const nameless = (folder: string): string => folder.replace(/[^\\/]+/g, '-');

/** The folder a link leads to; the same one when it is not there. */
function realFolder(folder: string): string {
    try {
        return fs.realpathSync.native(folder);
    } catch {
        return folder;
    }
}

function hiddenFolders(root: string, home: string): LocalPathReplacement[] {
    const to = new Map<string, string>();
    for (const folder of [root, realFolder(root)].map(withoutDrive)) {
        to.set(folder, guestRoot(folder));
        foldersAbove(folder).forEach((above) => to.set(above, nameless(above)));
    }
    // With a name at its end: the home and the temporary folder, which Windows has inside it with a short name.
    for (const folder of [home, realFolder(home), os.tmpdir()].map(withoutDrive)) {
        foldersAbove(`${folder}/`).filter((above) => !to.has(above)).forEach((above) => to.set(above, nameless(above)));
    }
    // What has nothing to hide stays as each document writes it, whatever its slashes (#1496).
    return Array.from(to).filter(([from, alias]) => from !== alias).map(([from, alias]) => ({ from, to: alias, anyCase: true })).sort((a, b) => b.from.length - a.from.length);
}

function rewrites(root: string, home: string): Rewrites {
    const clean = withoutDrive(root);
    const toGuest: Rewrite[] = [];
    const fromGuest: Rewrite[] = [];
    for (const shape of new Set([clean, clean.replace(/\\/g, '/')])) {
        const alias = guestRoot(shape);
        if (alias === shape) {
            continue;
        }
        // Whole folder names only: `/work/shop` is not the start of `/work/shop-old`.
        const whole = (text: string): RegExp => new RegExp(`${escapeRegExp(inJson(text))}(?![\\w.-])`, 'gi');
        toGuest.push({ from: whole(shape), to: inJson(alias) });
        fromGuest.push({ from: whole(alias), to: inJson(shape) });
    }
    return { toGuest, fromGuest, hidden: hiddenFolders(root, home) };
}

/** Between real quotes only: inside a string of the document they are escaped. */
const SIGNATURES = /"qualifiedName"\s*:\s*"(?:[^"\\]|\\.)*"/g;
const withoutSignatures = (text: string): string => text.replace(SIGNATURES, '"qualifiedName":""');

const apply = (text: string, list: readonly Rewrite[]): string => list.reduce((done, { from, to }) => done.replace(from, () => to), text);

/** As in the room, where only the host cancels (hostOnlyMessages.test.cjs). */
const HOST_ONLY_PATHS = new Set(['/api/historical/cancel']);

export class GuestView {
    /** Whether guests see the words of the chat in Agent Flow. */
    public chatVisible: boolean;
    /** Whether they read what is said to the chat from the scene, and its answers. */
    public conversationVisible: boolean;
    private cached: (Rewrites & { root: string }) | null = null;

    /** `getRoot`: the folder of the project, once it is known. `fromNetwork`: people of the local network, who read the chat always. Guests from another network never do until the host says so (#1219). */
    constructor(private readonly getRoot: () => string | null, fromNetwork = false, private readonly home = os.homedir()) {
        this.chatVisible = this.conversationVisible = fromNetwork;
    }

    private paths(): Rewrites {
        const root = this.getRoot();
        if (!root) {
            return { toGuest: [], fromGuest: [], hidden: [] };
        }
        if (this.cached?.root !== root) {
            this.cached = { root, ...rewrites(root, this.home) };
        }
        return this.cached;
    }

    private withoutPaths(text: string): string {
        // No path without a separator, as itself or in a URL: where people are, most of what a room says, goes by.
        if (!/[\\/%]/.test(text)) {
            return text;
        }
        const { toGuest, hidden } = this.paths();
        return withoutLocalPaths(apply(text, toGuest), hidden);
    }

    /** A room message as a guest gets it. */
    public message(payload: Json): string {
        const seen = this.conversationVisible ? payload : withoutTheConversation(payload);
        return this.withoutPaths(JSON.stringify(this.chatVisible ? seen : withoutChat(seen)));
    }

    /** The text of a guest's room message, with this computer's paths again. */
    public received(text: string): string {
        return apply(text, this.paths().fromGuest);
    }

    /** The text of an HTTP answer as a guest gets it; anything but JSON stays as it is. */
    public document(text: string, url: string): string {
        if (!/^\s*[[{]/.test(text)) {
            return text;
        }
        return this.withoutPaths(withoutSignatures(this.chatVisible ? text : withoutChatDocument(text, url)));
    }

    /** Makes every JSON body `response` ends with pass through `document`; false when the request was refused here. */
    public guard(request: http.IncomingMessage, response: http.ServerResponse): boolean {
        if (HOST_ONLY_PATHS.has(new URL(request.url ?? '/', 'http://codexr.local').pathname)) {
            sendErrorResponse(response, 403, 'Only the host can do this.');
            return false;
        }
        const end = response.end.bind(response) as (...values: unknown[]) => http.ServerResponse;
        response.end = ((...values: unknown[]) => {
            const [body, ...rest] = values;
            const first = Buffer.isBuffer(body) ? body.subarray(0, 64).toString('utf8') : typeof body === 'string' ? body : '';
            if (!/^\s*[[{]/.test(first)) {
                return end(...values);
            }
            return end(this.document(String(body), request.url ?? '/'), ...rest);
        }) as typeof response.end;
        return true;
    }
}

function withoutChatDocument(text: string, url: string): string {
    // Known by what it holds, not by its address: a file has more than one spelling.
    if (text.includes('"steps"') && text.includes('"turns"')) {
        try {
            const parsed: unknown = JSON.parse(text);
            if (isAgentFlowDataset(parsed)) {
                return JSON.stringify(guestDataset(parsed));
            }
        } catch {
            // Read while it was being written: the page asks again with the next revision.
            return '{}';
        }
    }
    return /agent-flow/i.test(safeDecode(url)) ? '{}' : text;
}

function safeDecode(url: string): string {
    try {
        return decodeURIComponent(url);
    } catch {
        return url;
    }
}

const isAgentFlowEntity = (value: unknown): value is Json => !!value && typeof value === 'object' && (value as Json)['entityKind'] === 'agent-flow';

function withoutChat(message: Json): Json {
    const payload = message['payload'];
    if (message['type'] === 'agent-flow-sources') {
        return { ...message, payload: guestSources((payload ?? {}) as Json) };
    }
    if (message['type'] === 'agent-flow-error') {
        return { ...message, payload: { message: 'The host\'s agent session is not available.' } };
    }
    if (isAgentFlowEntity(payload)) {
        return { ...message, payload: message['type'] === 'entity-removed' ? payload : guestEntity(payload) };
    }
    const entities = (payload as Json | undefined)?.['entities'];
    if (Array.isArray(entities)) {
        return { ...message, payload: { ...(payload as Json), entities: entities.map((entity) => (isAgentFlowEntity(entity) ? guestEntity(entity) : entity)) } };
    }
    return message;
}

function withoutTheConversation(message: Json): Json {
    const payload = message['payload'] as Json | undefined;
    if (!payload) {
        return message;
    }
    const entities = payload['entities'];
    return { ...message, payload: Array.isArray(entities) ? { ...payload, entities: entities.map(withoutConversation) } : withoutConversation(payload) };
}
