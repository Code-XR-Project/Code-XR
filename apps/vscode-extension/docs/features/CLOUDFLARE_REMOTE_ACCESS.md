# CodeXR remote access with Cloudflare Quick Tunnel

## Summary

CodeXR uses **Cloudflare Quick Tunnel** to temporarily share an analysis with
people on a different network. The feature avoids configuring the router,
opening inbound ports or owning a public IP.

Remote access should be treated as a temporary collaboration and testing
feature. Quick Tunnel offers no production guarantees.

## How a connection flows

```text
Guest browser
        |
        | HTTPS and WebSocket
        v
Cloudflare (*.trycloudflare.com)
        |
        | outbound tunnel created by cloudflared
        v
Local CodeXR server
        |
        v
XR analysis and collaboration room
```

`cloudflared` opens outbound connections from the host machine to Cloudflare.
The router never needs to accept new connections from the Internet and CodeXR
does not directly publish the origin IP.

Stopping the share, closing the server or deactivating CodeXR terminates
`cloudflared`, the random URL ceases to exist, and CodeXR revokes remote
invitations, sessions and credentials.

## When the link works (#1174, #1179)

`cloudflared` prints the address in about 5 s, but Cloudflare opens it later. Measured on
22 December 2026 from one computer in Spain, with cloudflared 2026.5.2 and an empty page:
129 and 139 s in two of seven tunnels, more than 150 s in the other five. Until then the name
is not in DNS, and Cloudflare's edge answers 530 even by IP address. QUIC or HTTP/2, and
asking for the name early or late, made no visible difference.

The address is read from what `cloudflared` prints and, if that was missed, asked to its
local metrics server (`quickTunnelAddress.ts`). A tunnel that connects without an address
is replaced once by another.

The link is given at once, with the warning not to open it yet: a name looked up too early
is answered "does not exist", and the system, the router or the provider repeats that for a
while (60 s measured at 1.1.1.1 and a Spanish provider). `publicLinkCheck.ts` then follows
it while the tunnel lives. It asks the zone's own name servers (never this computer's
resolver) and, once they have the name, opens the link from here.

| What happens | What the person is told |
|---|---|
| It opens | It works: send it |
| The name does not exist yet, or answers 5xx | Not to open or send it yet (said with the link) |
| This computer's DNS does not find it | It may work on other networks; try mobile data |
| The name is found, nothing answers | A firewall, a VPN or the provider may block it (in Spain, some block Cloudflare addresses during football matches); port 7844 |
| It opened and stopped, three checks in a row | It may come back by itself; if not, share again for a new link |

## What a guest does not get (#1166)

Whatever application shares (the extension, the IDE or `/code-xr share internet on`):

- Where the project is on the host's computer. The folders above it read `-` in
  every answer and message to a guest from another network, and a guest's own
  messages are read back the other way (`core/server/remote/guestView.ts`).
- The host role by default. A guest from another network never becomes host
  because the host left or arrived later; the host can still hand it over.

`/code-xr share internet on` also leaves the words of the chat out of Agent Flow until the
person agrees to `/code-xr share chat on`, and again after `/code-xr share chat off`
([agent-kit README](../../../agent-kit/README.md#sharing-across-networks-1166)).
The extension and the IDE show Agent Flow whole to their guests.

## Why it is free

Cloudflare presents Quick Tunnels as a way to try Cloudflare Tunnel without
creating an account, moving DNS or owning a domain. It offers them to make
evaluating Tunnel easy before setting up production services.

Free does not mean guaranteed capacity or availability. Cloudflare also uses
these tunnels to test changes before rolling them out to its production
products.

## Official limits

As of June 2026, Cloudflare documents these restrictions:

- a maximum of **200 concurrent in-flight requests per tunnel**;
- requests over the limit receive HTTP `429`;
- Server-Sent Events (SSE) are not supported;
- the `*.trycloudflare.com` subdomain is random and temporary;
- the URL only works while the process keeps running;
- there is no SLA or availability guarantee;
- the service is expressly aimed at development, demos and testing.

WebSocket does work, and since 1.3.0 every realtime channel of a Code-XR
server is a WebSocket: the collaboration room (`/codexr-room`: presence, mode
switches, shared comparisons) and the live channel (`/codexr-live`: live reload
of scenes and DOM pages, LivePanel updates). Live reload therefore works
through Quick Tunnel too, behind the same paired-session check as the room.
Code-XR no longer uses SSE (epic #341).

## Security: Cloudflare versus CodeXR

Cloudflare provides the public HTTPS transport and the tunnel down to the
local server. It does not decide who may enter a CodeXR session.

CodeXR adds its own authorization:

- invitation link with a cryptographic token (valid for as long as the share
  is active; revoked the moment sharing stops);
- pending request visible to the host;
- temporary six-digit code;
- expiry and attempt limits on the code;
- expelling a guest from the scene, who cannot enter again with the link (`docs/collaboration/people-panel.md`);
- single-use browser token;
- `HttpOnly` and `Secure` session cookie;
- authorization of HTTP, WebSocket and signaling;
- revocation when the tunnel stops.

Remote traffic crosses Cloudflare's infrastructure. Keep that in mind before
sharing sensitive code, metrics or screens.

## What happens with hundreds of users

Every installation that shares a server starts its own Quick Tunnel. A hundred
hosts therefore do not consume a single shared 200-request quota: each tunnel
has its own limit.

That does not turn Quick Tunnel into guaranteed infrastructure:

- Cloudflare publishes no global capacity commitment for this use;
- it can change, limit or interrupt the service without an SLA;
- a session with many resources or clients can hit its individual limit;
- CodeXR does not control the availability of `trycloudflare.com`;
- starting up and propagating a new URL can introduce delay.

The public release must present the feature as **best effort**. A tunnel
failure must not affect the local analysis or cause data loss.

## Screen sharing through the tunnel

Screen sharing cannot travel browser-to-browser when the two ends sit on
different networks: without a TURN server, WebRTC pairing does not cross a
symmetric NAT or CGNAT. CodeXR uses no third-party services for this, so
**remote guests' video and audio are relayed by the extension's own server**
over the `/codexr-broadcast` WebSocket, which already goes through the tunnel.

The transport is decided per viewer, from their own request:

| Viewer | Transport | Reason |
|---|---|---|
| Same network | Direct WebRTC | Lower latency, does not consume the host's uplink |
| Through the tunnel | Server relay | The only route guaranteed to reach them |

Encoding: VP8 + Opus via WebCodecs where available (Chrome, Edge, the Quest
browser); elsewhere, JPEG images at ~8 fps **without audio**, and the screen
says so in its status.

### One broadcast, many subscribers

The sharing browser **encodes once and uploads a single copy** to the server,
no matter how many viewers there are: the second and later ones merely request
a keyframe to hook on. What does multiply is distribution: every remote viewer
has their own connection through the tunnel, so **N copies leave through the
host's uplink**. Without an external media server that multiplication is
inherent, and CodeXR uses no third parties or credentials.

That is why there is no viewer cap but a **quality that follows the audience**
— the same encoder is reconfigured, never duplicated:

| Remote viewers | Video | Approx. host upload |
|---|---|---|
| 1-2 | 1.5 Mbps, 1280 px | 1.5-3 Mbps |
| 3-6 | 800 kbps, 960 px | 2.4-4.8 Mbps |
| 7-14 | 500 kbps, 768 px | 3.5-7 Mbps |
| 15+ | 350 kbps, 640 px, ~12 fps | 5 Mbps and rising |

A realistic order of magnitude: on home fibre (≈10 Mbps up) the lower tiers
fit around **15-25 viewers**; on ADSL, a handful. The host sees on their
screen how many viewers there are and roughly what upload they are costing, so
inviting more people is an informed decision.

**Per-viewer degradation, without extra encoding**: video is encoded in three
temporal layers (WebCodecs `scalabilityMode`). If someone's connection
saturates, the server first drops their top layer — they see fewer fps — and
only if still stuck withholds their remaining delta frames. Keyframes, audio
and configuration are never dropped, so that viewer recovers on their own and
**nobody else notices**. Where the browser does not support layers, the stream
remains valid, simply single-layer.

## Recommended evolution

For stable or institutional scenarios two paths are contemplated:

1. **Cloudflare Named Tunnels**: an account, a stable hostname and manageable
   configuration, with the option of integrating Cloudflare Access.
2. **A CodeXR-owned relay**: project-controlled infrastructure for
   invitations, observability, usage policies and availability.

TURN will also require dedicated infrastructure or credentials if guaranteed
WebRTC screen relay across restrictive NATs is ever desired.

## Official sources

- [Cloudflare Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
- [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/)
- [Wrangler Tunnel](https://developers.cloudflare.com/workers/wrangler/commands/tunnel/)
