# Gateway link, development version (dev-0 and dev-1)

How a Trail gateway build talks to the server during development ([decision 0015](../decisions/0015-development-first.md)). There are two ways in: the plain link, for the boards in use today, and [the secure link](#the-secure-link).

## Connection

- The plain link: WebSocket to `ws://<server>/api/gateway/link` (port 80, through Caddy). The secure link: `wss://<server>:8443/api/gateway/link`. Text frames, one JSON object each, at most 8 KB.
- The plain link has no sign-in, TLS or keys. The LAN firewall is its boundary. It closes before the Server V1 release.
- The Gateway sends `hello` first. Anything else first closes the link.
- `/api/health` reports `radio.status: "connected"` (reason `gateway-link`) while a Gateway is on the link.
- Reconnect after any drop (suggested: 5 s, then back off to 60 s). WebSocket pings run every 20 s.
- Send `ping` whenever nothing else was sent for 30 s. The server closes a link that is silent for 90 s, so a Gateway that lost power does not stay "connected". WebSocket-level pings and pongs do not count.

## The secure link

Approved on 2026-12-26; why it is made this way is in [the design](gateway-link-security-proposal.md). The server side is built and tested on a PC with a simulated Gateway. No board has tried it yet. The rules in the first two parts are the ones both sides were built from.

### On the wire

- A separate TLS port on the server, for `/api/gateway/link` only. Proposed: 8443. TLS 1.2 or newer, certificate key ECDSA P-256.
- The board checks that the certificate is the one in its settings. It does not check the host name (the address may change) or the dates (it has no clock). It then sends no server name (SNI), so this port must not need one.
- The certificate is self-signed. If it has key usage fields, they include `digitalSignature` and `serverAuth`.
- `hello` gains `key`: 64 lowercase hex characters.
- The server takes the Gateway's name from the key, not from `hello`, so one Gateway cannot use another's name.
- Example (made up, never use this key): `{"type":"hello","gateway":"Barn","protocol":"dev-1","boot":"0a1b2c3d","positionGroups":true,"key":"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"}`. The server keeps the SHA-256 of the 32 bytes, for this key `630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd`.
- Wrong, missing or withdrawn key: `{"type":"error","id":null,"code":"key_refused"}`, then the server closes the link. The board then waits 60 s before each new try (new board code: today it retries from 5 s).
- The same key on a second link: the new link replaces the old one, which the server closes.
- The board never sends `key` without TLS, and never falls back to the plain link when it has a certificate in its settings. Such a board takes no commands at all over the plain port.
- The board decides for itself whether the link is secure: certificate checked and `welcome` received. Only then does it run `join.approve`. It does not rely on a field from the server.

### Settings

Two new lines in the board's settings file, which already sits outside the checkout because of the Wi-Fi password:

```
server_cert=<path of a file with one or two certificates: current, and next>
gateway_key=<64 hex characters>
```

Two certificates let the server change its own without cutting off every board. The build refuses a file that contains a private key.

The admin screen gets "Add a Gateway": it shows the key once, with the certificate to download. "Withdraw" stops a key at once and closes that Gateway's open link. The key is a secret: never in a repository, record or log. The certificate is not.

The key is also readable in the image file, so gateway images stay private, as they already do for the Wi-Fi password. Someone holding the board can read it from its flash. That is the same risk as the board's identity key today; the answer is to withdraw it.

The server's private key must be in its backups, and a copy kept off the server: if it is lost, every board needs a new certificate.

Later: server address, certificate and key stored on the board and changeable without a new image. Then a changed server address needs no new image either, and one image then serves every Gateway.

### What this server does

- The messages, ids, acks and commands on the secure link are the ones in the rest of this document. Every other address on port 8443 answers 404. A connection there has 20 seconds from its start until its `hello` with the right key; then it is closed.
- `gateway` in `hello` is still required there and must be valid, but its value is not used: the name comes from the key.
- Once a Gateway has connected with its key, the plain port refuses its name with `not_allowed`. That stays so after its key is withdrawn. To put a board back on an image without a key under the same name, choose "Remove from the list" on the Gateways page first: that forgets the key and that it moved. Gateways without a key go on as before.
- The new link of a Gateway replaces every other link it has, also a plain one.
- The key is made on the Gateways page and shown once. `gateway-keys.json` keeps its SHA-256, never the key. A Gateway has one key: the old one has to be withdrawn before a new one is made.
- The certificate and its private key are made at the first start, in `server-certificate.pem`, readable only by the service. When that file is missing or damaged while a Gateway holds a key, the server does not make another: the secure port stays closed and the admin page says to put the backup back. A new certificate would cut off every board.
- Changing to a "next" certificate is not built. The boards can already hold two.
- On the server, `trail-server-gateway-tls.socket` passes port 8443 on to the service. The service itself ends the TLS, and knows from the connection, never from a header, that a link is secure.

## Gateway to server

| `type` | Fields | Notes |
|---|---|---|
| `hello` | `gateway` (name, 1–32 bytes), `firmware` (optional, kept to its first 64 bytes) | A gateway that takes commands adds `protocol: "dev-1"` and `boot`. One that names the group of each position adds `positionGroups: true`. Answered by `welcome` with `server` and `protocol`. |
| `ping` | none | Answered by `pong`. Needed at least every 90 s of silence; send every 30 s. |
| `position` | `id`, `member`, `name`, `lat`, `lon`, `heardAt` (optional, ISO 8601 UTC) or `heardAgo` (optional, seconds), `battery` (optional, 0–100), `group` (only with `positionGroups`, decimal group id) | Latest position per member and group. See [Positions per group](#positions-per-group). |
| `position_gone` | `id`, `group`, `member`, `heardAgo` or `heardAt` | The member stopped sharing in that group. |
| `group_text` | `id`, `group` (decimal group id), `member`, `name`, `text` (1–90 bytes UTF-8) | A group text the Gateway heard. |
| `heard` | `id`, `node`, `rssi`, `snr` (optional), `heardAt` (optional), `member` and `name` (optional) | A device the Gateway heard, for the network view. Send it for any frame, including relay-only frames from groups the server cannot read. |

- Leave out an optional field that has no value; `null` is an error.
- `heardAt`: when the Gateway heard it. Send it on a resend, so the server does not show an old message as new. Leave it out if the Gateway has no clock. A time later than the server's own is treated as now. A message older than what the server already has does not replace it.
- `heardAgo`, on `position` only: seconds since the position was heard, for a Gateway without a clock. Send it with every repeat. Send `heardAt` or `heardAgo`, not both.
- A `position` with neither has no known time. The board repeats a position every minute until it is 12.5 minutes old, so a repeat means the person was heard within that time: it shows as "in the last 13 min", never as "just now". A changed place without a time may be just as old: the board can switch to another group's position. How long someone has been in one place is kept separately (`sinceUtc`; `sinceKnown` is true only for a change that came with a time, within 3 minutes of the position before it; otherwise the page says "at least").
- A second `hello` on the same plain link renames the Gateway. On the secure link the name stays the one of the key.
- The server can refuse a `hello` with the error `not_allowed` and close the link: an admin switched that Gateway off, new ones have to be allowed first, or it has moved to the secure link and this is the plain one. Try again as after any lost link, at most once a minute is enough. The server can also close a link at any time ("Reconnect" on the admin screen); a Gateway then connects again and resends what was not acknowledged.
- Signal fields, on `heard` and optionally on `position` and `group_text` (then `node` and `rssi` are both needed; `rssi` or `snr` without `node` is `invalid_node`):
  - `node`: the Trail frame's source node id, 8 lowercase hex characters (32 bits, not `00000000`). The server shows it as the device's radio id. It must not be a MAC, BLE or USB address.
  - `rssi`: received signal strength, a whole number of dBm from -200 to 0.
  - `snr`: signal-to-noise ratio in dB, -40 to 40, kept to a quarter dB.

- `id`: the Gateway's message id, 1–64 characters, unique per message. The server answers `ack` with the same `id`. A repeated `id` on the same link is acknowledged again and not applied twice, so resend anything not acknowledged.
- `group_text` ids are remembered for the whole server, not per link: a text resent after a reconnect, or heard by a second Gateway, is acknowledged and stored once. Keep the id stable (the Trail gateway makes it from the group, the sender and the sender's message number). The same `id` with a different group, member or text counts as a new text. The server remembers the last 4096 texts, until it restarts. A resent `position` or `heard` on a new link is applied again.
- `member`: the Trail member id, 64 lowercase hex characters (32 bytes, key-derived). Never a MAC, BLE or USB address.
- `name`: the member's display name, 1–32 bytes.
- Errors come back as `{"type":"error","id":...,"code":...}` and the link stays open. Codes: `invalid_json`, `id_required`, `unknown_type`, `invalid_member`, `invalid_position`, `invalid_time`, `invalid_battery`, `invalid_group`, `invalid_text`, `invalid_node`, `invalid_signal`. A message with an error changes nothing. `invalid_json` also covers a repeated key and a broken `\u` escape, and its `id` is null: do not resend that message.

## Positions per group

The server side is built and tested on a PC, and the Trail gateway firmware has it since December 2026. A position counts only for the group it was shared in.

**A Gateway that names the group** says `positionGroups: true` in `hello`. Then every `position` has a `group`:

- Someone sharing in two groups arrives as two `position` messages, one per group, each with its own `id`, place and age. The server keeps one position per member and group; one never replaces the other.
- `group` is the same decimal text as in `group_text` and the group commands, without leading zeros. Missing or anything else is `invalid_group`.
- `heardAgo` (or `heardAt`) is required; without it the answer is `invalid_time`. It counts from when the Gateway heard the position over the radio, not from the GPS fix, so that positions and stops can be put in order.
- Work `heardAgo` out at each send, because a message can wait through a long outage. The same `id` with another `heardAgo` is the same message and is acknowledged.

**A Gateway without `positionGroups`**

- One position per member, on the admin map only: without a group nobody can say that it may show on the open map. The server does not guess the group, ignores a `group` field, and answers `position_gone` with `unknown_type`.
- When the same Gateway (by name) first says `positionGroups`, the server drops the positions it sent without a group. The Gateway sends the current ones again.

**How a position goes away**

| What happened | What the Gateway sends | What the server does |
|---|---|---|
| The member stopped sharing in a group (the radio's stop message) | `position_gone` | Removes that member's position for that group |
| The member left or was removed | `member.left`, as now | The same |
| The group ended, or the Gateway left it | `group.ended`, or the group is missing from `group.list` or not active there | Removes every position of that group from this Gateway |
| The message above was missed | Nothing | After a complete `group.roster`, removes positions of members who are not in it |
| The member is out of range or switched off | Nothing | Keeps the last place, with its age, greyed out as today |

- `position_gone` has `heardAgo` (or `heardAt`): when the Gateway heard the stop. The server removes the position only if it was heard no later than that, so a repeated old stop does not remove a newer position.
- Never send `position_gone` because a position got old or the board dropped it at its age limit. That is "not heard", not "stopped sharing".
- `position_gone` is acknowledged and resent like any message. It takes the place of a `position` for the same member and group still waiting to be sent, and a newer `position` takes the place of a waiting `position_gone`.
- After every `welcome`, send `position_gone` again for each member and group whose last word was a stop. One for a position the server does not have is acknowledged and changes nothing.
- The server ignores a `position` heard before the stop it already has, for example from a second Gateway.
- Known limit: the stop can be missed over the radio, like any message. The last place then stays, greyed out with its age, as for someone out of range.
- Known limit: when the board restarts between the stop and its acknowledgement, the stop is lost. The last place then stays, greyed out with its age, until the member shares again, leaves, or 30 days pass.
- Order of updates: the server first. An older server ignores `positionGroups` and answers `position_gone` with `unknown_type`; the board drops a message answered with an error.

Examples (made up):

```
{"type":"hello","gateway":"Barn","firmware":"x","protocol":"dev-1","boot":"0a1b2c3d","positionGroups":true}
{"type":"position","id":"p-0a1b2c3d-1","member":"<64 hex>","name":"Ana","lat":10.0100,"lon":20.0100,"group":"4611686018427387905","heardAgo":35}
{"type":"position_gone","id":"p-0a1b2c3d-2","member":"<64 hex>","group":"4611686018427387905","heardAgo":2}
```

**On the map**

- The signed-in admin gets every position with its group. The read-only map gets one position per person, the newest from the groups that may show there, and nothing that says there are other groups.
- "Show on the read-only map" is kept per group in the server settings: on for the groups a Gateway has the first time the server reads them, off for every later one. "Who sees people's positions" still comes first.
- A server release from before this setting drops it when it saves its settings. After going back to such a release and forward again, or when the settings file is gone, every group is off until an admin switches it on. The file `settings.json.groups-read` beside the settings marks that the first reading was done.

## Server to Gateway

Group commands and events are **dev-1**. Their contract is in the Trail repository, `docs/firmware/GATEWAY_LINK_COMMANDS.md` ([Trail PR #652](https://github.com/Limited-Underground/Trail/pull/652)); it is not copied here. This server's side:

- `welcome` says `protocol: "dev-1"` only to a `hello` that said `dev-1` and gave a valid `boot`. Every other gateway gets `dev-0` and works as before, without commands. An `event` on a dev-0 link is `unknown_type`.
- After each dev-1 `welcome` and each `event`, the server reads `group.list` and every `group.roster`. An open admin screen also has them read again every 15 seconds.
- One command runs at a time per gateway. Without a result it is sent again with the same `id` after 10 s or on a new link. If `boot` changed in between, a command that changes something is never sent again: it is reported as `uncertain`. The server gives up after 35 s.
- Commands come only from the signed-in admin screen, `/admin.html` (`/api/admin/v1/gateway/...`: session cookie plus the header `X-MeshTrail-Admin: 1`). Sign in with the server's admin token. The public API cannot run them.
- `group.roster` may give `rssi` and `snr` for a member: the last message the board received directly from them. With them comes `signalAgo`, seconds since that message. Without it the reading shows "age not known".
- The admin screen's settings (`PUT /api/admin/v1/settings`) hold the server's own location. It is stored in `/var/lib/trail-server/settings`, sent only to a signed-in admin, and never logged or shown on the read-only pages. `positionsAdminsOnly` limits people's positions to admins: `/api/live/v1/positions` then answers `positionsHidden: true` and nobody, and the map inside the admin screen reads `/api/admin/v1/positions`.
- Invite codes are passed to the signed-in screen and are not kept or logged.

## Private texts

Between a signed-in admin and one member of a group this server runs. The gateway commands are the "Direct messages" part of Trail `docs/firmware/GATEWAY_LINK_COMMANDS.md` (Trail PR #719); `DirectOverLink.cs` is the only file that knows them. `welcome` carries `directMessages: true`. A gateway offers them in its `hello`, and only on a link where it has checked this server's certificate. This server takes them only on the secure link: an offer on the plain one is ignored, and the admin screen then shows no "Message" button for its people. `TrailServer:GatewayLink:DirectMessages=false` switches them off here. Tested with the fake gateway only. This server's side:

- One chat per person: the member id is the same in all groups, so someone in two groups has one chat. An answer goes to the group they last wrote from.
- A text the admin sends is written down first, then handed to the gateway, in order (a call for assistance and the answers to one go first). "Delivered" needs the gateway's word that the person's device stored it. When an answer is lost, the board's last number tells whether it has the text; if that cannot be told, the text is "not known" and is not sent again.
- A received text is acknowledged only after it is written. One that comes again (same gateway, group, member and id) is kept once.
- Kept in `/var/lib/trail-server/settings/direct-messages.json`, which the daily backup includes: 200 texts per person, 64 people.
- Page: the Messages page lists private chats under the groups' chats, with unread marks. "Message" shows on a person only while a gateway that can do it runs one of their groups. When nothing can be sent, the chat stays readable and the page says why.
- API, signed-in admins only: `GET /api/admin/v1/direct`, and `POST` to `/chat`, `/read` and `/send` below it. The person is in the body, never in the address. Nothing of it is logged, on the read-only pages, in their API or in the open message count.

## What must not be missed

Nothing new comes over the link; the server draws it from what is there.

- **Needs assistance.** The phones send the exact text "Need assistance" (quick status). Such a text in a group or a private chat raises an alarm (capitals, and a dot or exclamation mark at the end, do not matter). The same person again counts up on the same alarm; after someone had it, it is a new one. A text that comes again counts once.
- The alarm is written before the text is acknowledged, in `/var/lib/trail-server/settings/alarms.json`, which the daily backup includes. If it cannot be written the alarm still shows, and a group text gets no answer, so that the board sends it again (a board drops a text that is answered with an error); a private one gets `not_saved`. When the file is found damaged, the admin screen says for a week that calls may have been lost. A damaged file is not written over before it is set aside. An open one is never dropped; one that someone had is kept 30 days, 200 at most. Each record names its activity; until there are several that is `general`.
- The signed-in admin screen shows who, group, when and last place on every page, in the tab's title and with a sound, until an admin presses "Clear" (`POST /api/admin/v1/alarms/confirm`); the sound stops with the first answer from this server. A browser may block sound until someone clicks on the page; the bar then has "Turn on sound".
- **Answers.** One press sends a ready-made answer as an ordinary text, to the group or to that person alone (`POST /api/admin/v1/alarms/answer`): "On my way", "Help is on the way", "I got your message", "Where are you?". It counts when the Gateway took it, not before. The first two turn the bar green. When nothing can be sent, "I've got this" says that somebody takes care of it. When they ask again, the call is red and sounds again. "Clear" works on this server only; no phone is told.
- What waits on the server goes out in this order: "Need assistance", then these answers and "I'm OK", then the rest. What the board already has keeps the board's order.
- What members write ("I'm OK", "On my way") is shown beside the call and never calms or ends it: a text from before the call can arrive after it, and an ordinary text does not say which call it answers.
- The open pages get `help`: `coming`, `taken` or nothing, for calls in a group only. They never get who answered, or the words.
- **"Ready check"** is an ordinary text too: "Ready check: are you ready to go? If so, answer: I'm ready". Who writes "I'm ready" in that group afterwards is counted. In the first 20 seconds after a Gateway connects, a text may have waited on it from before the question; it is then shown as not certain.
- Whoever needs assistance is on top of every list of people, and in red, however it is sorted. On the map their mark is large, red and pulsing, above the others and always with the name. The map goes there once when they are not in view, and the admin screen shows them also when their group is not chosen there.
- The open pages and their API get `assistance: true`, and not who. The open map marks the person (`assistance: true` in `people`) only when it shows them anyway and they asked in a group that it shows. They get nothing for one that came only as a private text, because nothing of private texts may show there.
- **No radio.** When no Gateway is connected for 20 seconds (60 after a start of the server), every page says since when. It also says when one of several is gone that gave somebody's place in the last day; only the admin screen names it. Meanwhile nobody reached only through it is "not heard", and for 10 minutes after it comes back from more than 2 minutes away or first connects after a start of the server. The server decides that: `hears` for a Gateway in the admin state and for a person in the positions.
- **The clock.** Without the internet nothing corrects the server's clock. The server notices when its clock jumps by a minute or more while it runs, and when it is behind something it saved before it started. The admin screen compares it with the clock of the device it is open on. The admin screen says "behind" only on the server's own screen, because on another device the comparison says more; after a second start with a wrong clock it may no longer notice. Each shows under "Needs attention". The server cannot tell which clock is right.

## Who is out

A board for signed-in admins (`Trips.cs`, `board.js`): who went where, when they are due back, with or without a radio. Nothing new comes over the link.

- A line is one person or a party, with a place, a time to be back (or none) and an optional interval for checking in. Every line belongs to an activity; today there is one, `general`.
- The server watches the times. At the time a line is due (amber), 15 minutes later late (red, on top, with the steps of what to do, a bar on every admin page and a sound until somebody presses "I've got this"). A missed check-in works the same way, on its own. This goes on without any Gateway, and a time that passed while the server was off counts when it starts.
- The exact texts "Out" and "Back" in a group or a private chat change the board (capitals, and a dot or exclamation mark at the end, do not matter). "Out" signs the sender out with the usual time; when they are out already it says they were heard from. "Back" closes the line of one person; of a party it only asks. "Out" on a line whose time to be back has passed asks "Out again?" and sounds the alarm again, because the new time out has no time yet. Any other text from someone who is out counts as heard from, but not "Need assistance".
- Such an "Out" or "Back" is written before the text is acknowledged, like an alarm. If it cannot be written, a group text gets no answer and a private one gets `not_saved`.
- A text has no time of its own, and it can be old: a member's radio keeps a group text for up to a day until it gets through, and a Gateway keeps texts while the link is away. So "Back" only asks when the same person had a line in the last 24 hours that somebody closed on the screen, and for a line opened on the screen also when they had any line in that time or when the text may have waited in the Gateway since before it. For 20 seconds after `hello` a text counts as said at the time of that Gateway's last message before the link went away (unknown after a server start, so then not at all). A text that was late on the radio alone still counts as said now: as heard from, and a "Back" of someone without another line closes a line opened since. That needs the text's age from the board, which does not send it yet.
- A radio that was more than 300 m from the server and comes within 150 m only suggests "Looks back". It may be in a car without its owner. It needs the server's location.
- Kept in `/var/lib/trail-server/settings/trips.json`, which the daily backup includes: closed lines for 30 days (7 for a family), open ones until someone closes them.
- API, signed-in admins only: the board is in the admin state, `GET /api/admin/v1/trips` gives all that is kept, and `POST` to `/out`, `/back`, `/undo`, `/heard`, `/not-back`, `/time`, `/taken` and `/setup` below it changes it. The open pages and their API get nothing of it, and nothing is logged.

## A family: home and out

What the server is used for is a choice under Server, "What it's for" (`Household.cs`, `home.js`, `wall.js`): "Who is out" (`general`, the start), "Family", or "Search and rescue". Nothing new comes over the link. Choosing never deletes a group, a message or an open line, and says first what will be different.

- The household is a list of up to 24 people, with or without a radio. Somebody is out when they are on the board of who is out, or when their radio is heard outside the home area. They are home again when their line is closed, when somebody marks it, or by themselves when their radio left the area and is heard inside it. Of several on one line each comes home alone; the line goes on for the others. A "Back" that may be about an earlier time out, also one the radio closed, is only asked about, as on the board. When the board is lost, whoever was out stays out until somebody says otherwise.
- The home area is a spot and a distance (50 m to 5 km), saved on its own and separate from the server's location. Away is 100 m past the edge, so that nobody goes in and out there. Radios send a place every few minutes, so it is always a little late, and a radio may be in a car without its person; the screen says so. With a home area the board does not ask "Looks back" from the server's location.
- The evening time is kept with the time zone of the admin's browser. For 8 hours from then the first page names who is not in, without a sound. No evening time unless the admin chooses one.
- For a family nobody is reported as not heard after 30 minutes; it shows in grey. Until an admin chose to show who is home, the open map goes on as before, so that it does not tell what the server is used for. Late works as on the board. Finished lines are kept 7 days, and there is no printing. No trail of positions is kept.
- The fridge line is one line of up to 80 characters. A visitor has a last day; after it the server reminds the admin and removes nobody by itself.
- `GET /api/live/v1/home` is open on the LAN and answers `{"shown": false}` until an admin chose to show who is home. Then `/map.html`, and the server's own screen, show names, who is out, where and until when, the evening line and the fridge line, with the map as the small part. Never the home area, anyone else on the board, or a call for assistance that came as a private text. A damaged or missing file, and any change to another use, close it. Closing counts at once, also when it cannot be saved; the admin is told that a restart could open it again.
- Kept in `/var/lib/trail-server/settings/household.json`, which the daily backup includes. API, signed-in admins only: it is in the admin state, and `POST` to `/api/admin/v1/home/` `setup`, `add`, `until`, `remove`, `in`, `area`, `evening`, `fridge` and `open` changes it. Nothing is logged.

## The Gateways page

What an admin can do with a Gateway (`GatewayBook.cs`, `gateways.js`). All of it is on the server; the board needs nothing new.

- The server keeps a list of up to 32 Gateways, by the name they give in `hello`, also over a restart: the admin's own name and note for each, whether it may use the link, and its last 30 events (connected, link lost, the board restarted, switched off or on, reconnect). A restart of the board is told by a new `boot`.
- Reconnect closes the link. Switch off closes it and refuses the next `hello` until somebody switches it on. Removing takes one that is not connected off the list; if it comes back it is a new one. Its groups stay on the board, and messages and places stay on the server.
- New Gateways connect by themselves, unless the admin chose "Ask me first". Then a new one gets `not_allowed` and waits on the page for an answer. Known ones are not asked about.
- On the plain link this keeps order, not security: a Gateway is known only by its name, so another device on the network can give the same one. On [the secure link](#the-secure-link) the key says who it is.
- "Add a Gateway" makes a key for it, "Withdraw its key" stops the key and closes that link. The page says for each Gateway whether its link is secure.
- Restarting the board, its Wi-Fi or server address and its firmware are not possible from here: the link has no command for them. The page shows them as planned.
- Kept in `/var/lib/trail-server/settings/gateways.json`, which the daily backup includes. The admin's names and notes go only to a signed-in admin and are not logged; no open page names a Gateway. A damaged file is set aside and reported; a Gateway that was switched off may then connect again. API, signed-in admins only: the list is in the admin state, and `POST` to `/api/admin/v1/gateway/` `name`, `allow`, `reconnect`, `remove` and `ask-first` changes it.

## Search and rescue: a trial

A small version (`Searches.cs`, `search.js`), marked as a trial until a real rescue team has checked it. Nothing new comes over the link, and the team's own safety procedures come first.

- A search has a name and is an activity of its own (`search-1`, `search-2`). One runs at a time, and the use of the server cannot change while it runs. People sign in with a name, a unit, a phone number and, if they have one, their MeshTrail radio. Teams are made of people who are signed in; nobody is in two teams that are out.
- Every team has a team lead: the first to call. The bar of a missed call names them with their phone number, or adds somebody in the team who left one, and the bar of somebody who needs assistance names the lead of the team they are out with, or, when they lead it, somebody else in it who left a number. This is a role on the server only: it gives no rights in a radio group and nobody's radio is told. A new lead has a line in the log.
- The clock of a team starts when it goes out and starts again with every contact: a call that somebody logs, a text from one of its radios, or a place one of them sent. The screen always says which, because a place or a text shows that a radio works, not that the team is well. The longest silence is on top.
- A call is due 5 minutes before it is missed (amber). It is missed after 30 minutes, or 15 to 60 as the admin chooses (red, a bar on every admin page and a sound until somebody presses "I've got this"). Without a contact it sounds again after every further interval. The words say whom to call, never "lost". This goes on without any Gateway. When the server's clock is set back, the times of the teams go back with it: how long a team is silent stays as it was, and a place known before that does not count again, also after a restart. When it is set forward the silence looks longer, and a call can be missed too early. A longer time between calls takes effect at once, also for a team that has missed one; the screen says so.
- A text counts as said now, except in the 20 seconds after `hello` (see "Who is out"). One that was late on the radio alone starts the clock too: its radio was in range when it got through, but the words can be old. Of somebody who joined a team that is out, only what their radio sent after that counts.
- "Out" and "Back" from someone who is signed in count as contact and stay off the board of who is out, unless they had an open line there. Only the screen marks a team back, with a count and a note of what they covered. "Not back" goes on with the old clock.
- A change of a team names the version it was made from (`version`), and is refused with `changed` when somebody else changed the team since. `/send` sends out a team as it is on the server. Something sent again after a lost answer counts once; with other content it is refused with `sent_before`.
- A search ends only when everyone is signed out, or with a written reason. Then nothing sounds. It can be opened again, and is kept until somebody deletes it; the nightly backups keep it up to 14 days longer.
- The log has who came and went, teams and who was in them, calls, texts from those signed in, every missed call and lines somebody wrote. Of a private text it says only that there was one, also when it asks for assistance; the alarm itself is on the admin screen. From 4500 lines on no more texts are written in it, and the screen says so. The check-in list, the teams and the log can be printed; they are not the official forms.
- Setting it up shows people's places only after signing in, unless the admin chooses otherwise. Nobody is reported as not heard one by one: the teams' clocks do that.
- Not in it yet: search areas, clues on the map, and a trail of positions.
- Kept in `/var/lib/trail-server/settings/searches.json`, which the daily backup includes, with names and phone numbers. API, signed-in admins only: the search that runs is in the admin state with its newest 80 lines, `GET /api/admin/v1/search/<id>` gives a whole one, and `POST` to `/start`, `/calls`, `/in`, `/left`, `/again`, `/team`, `/send`, `/called`, `/back`, `/not-back`, `/taken`, `/note`, `/end`, `/reopen`, `/delete` and `/lost-taken` below it changes it. When the file was damaged, a bar and a sound say so until somebody has it: teams may be out with nothing watching them. The open pages and their API get nothing of it, and nothing goes to the server's own log.

## What the server does with it

- Keeps the last position of up to 256 people and the last 200 group texts (and the ids of the last 4096, to drop repeats), with the texts sent from the admin screen and the group events, in `/var/lib/trail-server/settings/live-state.json`. A restart or an update keeps them. Texts and events are written there before they are acknowledged; the rest within 2 seconds. When the disk cannot be written they are still acknowledged, and the admin screen warns. A position nobody has sent for 30 days is forgotten.
- Shows positions of the groups that may show there on the read-only map for anyone on the LAN: `GET /api/live/v1/positions`. Group messages show only on the signed-in admin screen.
- Devices heard: remembers every Gateway seen since it started (up to 32, connected or not, with firmware, last message and message count) and up to 512 devices heard (latest signal, last heard, how many times, which Gateway). Shown on the Gateways page, signed-in admins only (`GET /api/admin/v1/network`), because it names people. A server restart forgets them.

## Testing without a board

`node tools/gateway-link-client.mjs http://<server> --position "Bench A,12.30,-45.70,-74,8.5" --heard "deadbeef,-113,-9" --text "Bench A,hello" --hold 30` stands in for a Gateway. A position's optional fourth and fifth values are RSSI and SNR; `--heard` takes a node id (or a name, turned into a stable test id), RSSI, optional SNR and optional name. Test use only.

`node tools/fake-gateway.mjs http://<server> --group "Family,optional" --member Ana --join-after 20` stands in for a dev-1 gateway that runs groups. It has no radio or keys, and its invite codes do not work on a phone.
