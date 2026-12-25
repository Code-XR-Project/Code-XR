import { randomBytes } from 'crypto';
import type * as http from 'http';
import { getRemoteAddress, sendErrorResponse } from '../http/httpRespond';
import { renderInvitationErrorPage, sendGuestPage } from '../remote/pairingPage';

/**
 * Who was expelled from a scene, and stays out of it until it closes or an
 * administrator lets them back in (#1228): the link they have is still good for
 * everybody else, so it is the person who is told apart.
 *
 * By a cookie of their browser, and by their address for who clears it. An
 * address may be a whole office's, so it never puts out somebody who was
 * already in; and through the tunnel, where it is a house's or a company's, it
 * counts only together with the same browser.
 */
export interface Device {
    /** The cookie; '' for a program without them. */
    readonly id: string;
    readonly address: string;
    /** The browser, through the tunnel; '' on the local network, where an address is one device. */
    readonly agent: string;
    /** The Code-XR a guest came with (`joinInvitation`), which has no cookie when it asks to enter. */
    readonly installationId: string;
}

export interface ExpelledPerson {
    readonly id: string;
    readonly name: string;
}

const COOKIE = 'codexr_device';
const COOKIE_SECONDS = 30 * 24 * 3600;
const MAX_EXPELLED = 200;

const isPage = (request: http.IncomingMessage): boolean => request.method === 'GET' && String(request.headers.accept ?? '').includes('text/html');

/** What tells the device of `request` apart. */
export function deviceOf(request: http.IncomingMessage, installationId = ''): Device {
    const id = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1] ?? '';
    const throughTunnel = typeof request.headers['cf-connecting-ip'] === 'string';
    return {
        id,
        address: getRemoteAddress(request).replace(/^::ffff:/, ''),
        agent: throughTunnel ? String(request.headers['user-agent'] ?? '').slice(0, 300) : '',
        installationId,
    };
}

const isSameBrowser = (one: Device, other: Device): boolean => (!!one.id && one.id === other.id) || (!!one.installationId && one.installationId === other.installationId);

export class ExpelledPeople {
    private readonly people: (ExpelledPerson & { readonly devices: readonly Device[] })[] = [];
    /** The cookies of who has been in the scene and was not expelled. */
    private readonly welcome = new Set<string>();

    /** Somebody opens a socket of the scene: from then on their browser is known as one that was in. False when they were expelled. */
    public letIn(request: http.IncomingMessage): boolean {
        const device = deviceOf(request);
        if (this.has(device)) {
            return false;
        }
        this.admit(device);
        return true;
    }

    public admit({ id }: Device): void {
        if (id) {
            this.welcome.add(id);
        }
    }

    public expel(name: string, devices: readonly Device[]): void {
        devices.forEach(({ id }) => this.welcome.delete(id));
        // Expelled again: written down once, or letting them back in would leave the other entry (#1341).
        const known = this.people.findIndex((person) => person.devices.some((device) => devices.some((other) => isSameBrowser(device, other))));
        if (known >= 0) {
            this.people.splice(known, 1);
        }
        this.people.push({ id: randomBytes(6).toString('hex'), name, devices });
        this.people.splice(0, this.people.length - MAX_EXPELLED);
    }

    public letBackIn(personId: string): boolean {
        const at = this.people.findIndex((person) => person.id === personId);
        const [person] = at < 0 ? [] : this.people.splice(at, 1);
        person?.devices.forEach((device) => this.admit(device));
        return !!person;
    }

    public list(): ExpelledPerson[] {
        return this.people.map(({ id, name }) => ({ id, name }));
    }

    public has(device: Device): boolean {
        const known = this.welcome.has(device.id);
        return this.people.some(({ devices }) => devices.some((other) => isSameBrowser(other, device)
            || (!known && other.address === device.address && other.agent === device.agent)));
    }

    /** Answers an expelled person's request. False when it is not one's: the browser that opens a page gets its cookie then. */
    public refuse(request: http.IncomingMessage, response: http.ServerResponse): boolean {
        const device = deviceOf(request);
        if (!this.has(device)) {
            if (isPage(request) && !device.id) {
                response.setHeader('Set-Cookie', `${COOKIE}=${randomBytes(12).toString('base64url')}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_SECONDS}`);
            }
            return false;
        }
        if (isPage(request)) {
            sendGuestPage(response, 403, renderInvitationErrorPage(
                'You were removed from this session',
                'The person who shares this scene removed you, so its link does not work for you any more. If it was a mistake, ask them to let you back in.',
            ));
        } else {
            sendErrorResponse(response, 403, 'You were removed from this session.');
        }
        return true;
    }
}
