# MeshTrail Server

The optional base station for [MeshTrail](https://github.com/Limited-Underground/Trail), off-grid messaging and
location sharing over LoRa radio. It runs on a small Linux computer at home, at a camp or in a command post, and
shows on one map where everyone was last heard. It needs no internet once it is installed.

Phones and radios never depend on it: with the server switched off, everything in the field works as before.

> **Not a safety service.** This is software under development. A position can be old, a message can be lost, and a
> radio can be out of reach. Do not rely on it as the only way to call for help or to find someone.

## What it does

- **Map for everyone on the Wi-Fi:** an offline map with the last positions of the groups you choose to show, in any browser,
  without signing in. The Gateway's firmware must say which group a position is for.
- **Admin screen:** groups and invites, messages to a group or to one person, who was heard when and how well,
  what needs attention, settings and backups.
- **Need assistance:** a call for assistance stays on every screen until an admin clears it. Ready-made answers go out with one press.
- **Quick messages and "Ready check":** one press sends a message, and before a group heads out you see who is ready.
- **Quick demo:** shows with made-up people what to do when somebody calls. It sends nothing.
- **Who is out:** sign people out with a place and a time to be back, with or without a radio. When the time passes, the
  server says so and shows what to do next.
- **Family:** a big "3 home, 2 out" for a screen in the kitchen. People with a radio come home on it by themselves. It shows
  without signing in only after you say so.
- **Search and rescue (a trial, not checked by a rescue team yet):** sign in who arrives, send out teams, and see how long ago
  anybody had contact with each. A missed call sounds an alarm. The check-in list, the teams and the log can be printed.
- **Honest about age:** when the radio link is down or a place is old, the screens say so.

## How it fits together

```text
Phones and radios in the field
        |  LoRa
Gateway: a radio with the MeshTrail gateway firmware
        |  Wi-Fi
Server: Debian, Docker, ASP.NET Core, PostgreSQL, Caddy
        |  your own network
Browsers: the map, the admin screen, a screen on the wall
```

The gateway firmware is part of [MeshTrail](https://github.com/Limited-Underground/Trail). This repository has only
the server's side of the link. More in [Architecture](docs/ARCHITECTURE.md).

## State

It runs on one Debian 13 server with two gateway radios. These are known gaps:

- The admin screen can be encrypted, once you [set up each phone and computer](deploy/app/README.md#the-encrypted-admin-screen)
  that manages the server. Signing in without encryption still works until you switch it off; until then, anyone on the
  same Wi-Fi who listens in can read an admin code typed that way. The steps were tried on a Windows PC and an Android phone, but not yet on a real iPhone or Mac.
- The open map, and the link of a gateway without a key, use plain HTTP. Use the server only on a network you trust,
  never on the internet.
- A gateway can have its own key and an encrypted link, but no radio has been tried with it yet, and one without a
  key can still connect.
- There is one admin code and there are no separate accounts.
- Private messages to one person work with a simulated gateway only; no radio offers them yet.
- "Install firmware" on the admin screen is a trial and has not been tried on a real board
  ([more](docs/INSTALL-FIRMWARE.md)).

## Install

1. [Prepare the server](deploy/host/README.md): Debian 13, on a small PC or in a virtual machine.
2. [Install the application](deploy/app/README.md).
3. [Download an offline map](docs/MAPS.md) of your area.

## Work on it

You need Node.js 22.13 or newer, the .NET 10 SDK, and Chrome or Edge for the page tests.

```sh
npm ci
npm test
```

To look at it with a simulated gateway, see [CONTRIBUTING.md](CONTRIBUTING.md).

| Folder | What is in it |
| --- | --- |
| [`server/`](server/) | The service, its web pages (`TrailServer.Api/wwwroot`) and its tests |
| [`deploy/host/`](deploy/host/README.md) | Preparing and updating a Debian server |
| [`deploy/app/`](deploy/app/README.md) | Installing, checking and backing up the application |
| [`docs/`](docs/README.md) | Architecture, the gateway link, maps, decisions, the design |
| [`tools/`](tools/) | Page tests, a simulated gateway |

## License

[Apache License 2.0](LICENSE). Parts made by others keep their own licenses: [third-party notices](third-party/README.md).
