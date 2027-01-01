# Architecture

## The parts

| Part | What it does |
| --- | --- |
| Gateway | A radio with MeshTrail gateway firmware. It is a member of the groups, and passes on what it hears over a WebSocket on the local network. |
| Service (`server/TrailServer.Api`) | ASP.NET Core. Talks to the gateways, keeps positions, messages and alarms, and answers the pages. |
| Pages (`wwwroot`) | Plain HTML, CSS and JavaScript: the open map, and the admin screen. |
| PostgreSQL with PostGIS | The operator notes and other server records. |
| Caddy | The way in for browsers and the plain gateway link, on port 80. It serves the pages and passes `/api` on. |
| Secure gateway link | Port 8443, for gateways with a key. A small systemd relay passes it to the service unread; the service does the encryption itself. |
| Encrypted admin screen | Port 443. The same kind of relay passes it to the service unread, so the private key stays with the service. |
| Kiosk | Optional. A locked account that shows the map on a screen plugged into the server. |

The server never speaks LoRa itself. The gateway can stand wherever the radio reach is best.

## Rules that hold

- **Optional:** phones and radios work without the server. If it fails, the field does not notice.
- **Open pages and admin screen are separate.** The open map shows the people an admin lets it show, and that someone
  needs assistance. No open page shows messages, group names or where the server is.
- **The internet** is used only when an admin asks for a map, to download it. Everything else stays on the local network.
- **Signing in** trades the admin code for a session in a cookie. A restart of the server signs everyone out.
  Wrong codes make only the device they come from wait, so guessing cannot keep the admin out. On the
  encrypted pages nobody waits: the relay does not say which device asks, and the code is too long to guess. A session made without
  encryption is not good on the encrypted pages, nor the other way round.
- **The certificate people add to their devices is limited** to private network addresses. Devices refuse it for any
  other site; `tools/certificate-limit` asks Windows, Android, iPhone and Mac themselves. Not every
  device holds an added certificate to its own limits (Chrome 124 on Android doesn't), but all hold the ones below it to
  theirs. So it signs one other certificate with the same limits, once, and its own private key is then thrown away.
  With the key that stays on the server nobody can sign for a public site. The certificate of the pages is made
  in memory at each start, for the addresses the server has.
- **An alarm or a private message is written before it is acknowledged,** so that a gateway sends it again when it was
  not kept. Ordinary group messages and positions are written every two seconds.
- **"Delivered" needs the word of the person's own device.** Sent over the radio is not delivered.
- **Time:** without the internet nothing corrects the server's clock, so it watches for jumps and says when it may
  be wrong. When a gateway heard something and when the server received it are kept apart.

## Where things are kept

Positions, messages, private messages, alarms with their answers, quick messages, ready checks, the board of who is out, a family's household, searches and settings are files in `/var/lib/trail-server/settings`, readable
only by the service. Maps are in `/var/lib/trail-server/maps`. The database has a volume of its own,
`trail-server-postgres-data`.

Every night a backup of the files and the database goes to `/var/backups/trail-server/daily`, readable only by root.
The private key of the encrypted admin screen, is in
`/var/lib/trail-server/web`, which no backup copies.
The newest 14 stay. See [the application's guide](../deploy/app/README.md).

## The server computer

- Debian 13 without a desktop, with security updates from Debian.
- The firewall lets in only SSH and ports 80, 443 and 8443, and only from the network you name.
- The service runs in a container that listens on the computer itself only. The database is on a network of its own
  that nothing outside can reach. When the firewall restarts, Docker restarts after it, so that its rules return.
- Passwords are made on the server at install time, and never leave it.

## The database

Three roles: one starts the database, one owns the tables and changes them, and the service's own may only do what it
needs. Changes to the tables are numbered, run in order, and carry a checksum, so a changed old one is refused.
Operator notes can be added but not changed or removed.

## What is still open

Closing the plain gateway link once every gateway has a key, and separate admin accounts.
The service already has named accounts and managed records in it, switched off; the admin screen does not use them.
