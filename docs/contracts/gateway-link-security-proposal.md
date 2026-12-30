# A secure Gateway link

**Status: approved on 2026-12-26. The server side is built and tested on a PC with a simulated Gateway; no board has tried it yet.** This is the design and its reasons. The rules both sides follow are in [the contract](gateway-link-dev.md#the-secure-link). Nothing here is switched on for boards in use without the maintainer's OK.

## The problem

The link is plain WebSocket with no sign-in. Anyone on the Wi-Fi can:

1. pose as a Gateway and send false positions and messages;
2. pose as the server and run a Gateway's groups (invite, remove, end);
3. read or change what passes: positions, messages and live invite codes.

This already affects every group command. `join.approve` also waits for it: the Trail contract (`docs/firmware/GATEWAY_LINK_COMMANDS.md`) has the board answer `unsupported` until the link is authenticated.

## Recommendation: TLS with the server's own certificate, and one key per Gateway

- **The board knows the server** by its certificate. The server makes its own long-lived certificate once. The board gets a copy in its settings and trusts only that one: no public authority, no internet.
- **The server knows the board** by a random 32-byte key, sent in `hello` inside TLS. The server keeps only its SHA-256.
- The JSON messages, ids, acks and commands stay as they are.

| Other way | Why not first |
|---|---|
| The key alone over the plain link | Anyone listening can copy it. Does not solve 2 or 3. |
| No TLS: both sides prove a shared key (HMAC), then sign and number every message | Solves 1 and 2, but invite codes and positions stay readable, and it is a home-made protocol to get right. Kept only in case the bench shows that TLS does not fit. |

## On the wire, and the settings

Moved, unchanged, to [the contract](gateway-link-dev.md#the-secure-link).

## Moving over

1. The server gets the TLS port and keys. The plain port keeps working, so dev-0 and dev-1 boards are not affected.
2. A board gets an image with the certificate and key, and is tried at a bench.
3. When every Gateway in use has moved, the server refuses Gateways on the plain port. Required before release.

Not covered here: the admin page itself is still plain HTTP. Its sign-in can be overheard on the Wi-Fi, so it needs its own fix before Approve is offered.

## What the firmware session answered (2026-12-26)

- **Heltec V4:** fits in flash (TLS added about 70 KB in a small test build; the image is about 1.7 MB in a 4.9 MB slot). RAM very likely: the lowest internal free memory at the bench without TLS was 41 KB with 1 to 3 groups, against a limit of 16 KB, and TLS buffers (about 20 KB) can go in PSRAM. The gateway image has not been built with TLS.
- **ThinkNode G3:** yes by build figures; no running figure yet.
- **One certificate, no name or date check:** possible in ESP-IDF 6.0.2, read in its source, not run.
- **G-1 (server ownership):** nothing in the way. The certificate says which server may command the board, the key says which board it is.
- **Effort:** a rough one to two hours of its session time for the board side, then one bench.

## Order of work

1. This design is approved. Done 2026-12-26.
2. The contract text and test values are fixed; both sides are then built in parallel, each tested against a PC stand-in.
3. A bench measures the lowest free internal RAM during a handshake with four groups, and the handshake time.
4. `join.approve` and the release step follow.

## Still open

- How a board moves to a new server when the old one is lost.
- A paired phone can still administer the board over Bluetooth.
