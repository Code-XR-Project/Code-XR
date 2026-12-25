/**
 * The address analysis servers listen on: every interface until the host says
 * loopback at start-up, as all of them do. Then nothing on the LAN reaches an
 * unauthenticated scene (COLLAB-IDE-2): the VS Code extension and `/code-xr`
 * open it to the network through a link with a key (lanLinks.ts,
 * networkListener.ts), and the Code-XR IDE only through the tunnel, which
 * cloudflared opens from this machine.
 */
let bindHost = '0.0.0.0';

export function setServerBindHost(host: '0.0.0.0' | '127.0.0.1'): void {
    bindHost = host;
}

export function getServerBindHost(): string {
    return bindHost;
}
