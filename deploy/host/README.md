# Prepare the server

This sets up a small Debian computer or virtual machine: a firewall, Docker, the web front, and a browser that shows the
map on a screen plugged into it. [The application](../app/README.md) comes after it.

It is made for Debian 13 on a normal PC (`amd64`), with 2 processors, 4 GB of memory and 40 GB of disk.

## Get Debian

| Item | Value |
| --- | --- |
| Distribution | Debian GNU/Linux 13.6.0 (`trixie`) |
| Architecture | `amd64` |
| Image | `debian-13.6.0-amd64-netinst.iso` |
| SHA-256 | `65273beed27b2df543b68b65630ba525cfbad8df2b12035732b2dff87d6664e7` |
| Download | <https://cdimage.debian.org/cdimage/archive/13.6.0/amd64/iso-cd/> |

Download `SHA256SUMS` and `SHA256SUMS.sign` from the same folder, check Debian's signature, and compare the hash of the
image. On Windows:

```powershell
(Get-FileHash .\debian-13.6.0-amd64-netinst.iso -Algorithm SHA256).Hash
```

Do not go on if it differs.

## In a virtual machine (Hyper-V)

On your own computer there is nothing to do here. With Hyper-V on Windows 11 Pro you need an external virtual switch;
making one can interrupt the network for a moment, so the script does not do that for you.

The virtual machine gets:

- Generation 2;
- UEFI Secure Boot template `MicrosoftUEFICertificateAuthority`;
- 2 virtual CPUs;
- dynamic memory: 2 GiB minimum, 4 GiB startup, 8 GiB maximum;
- dynamically expanding 40 GiB VHDX;
- one LAN-connected virtual network adapter;
- automatic checkpoints disabled.

See first what the script would make:

```powershell
.\deploy\host\New-TrailServerHyperVVm.ps1 `
  -IsoPath C:\Path\debian-13.6.0-amd64-netinst.iso `
  -SwitchName "Your external switch" `
  -VmRoot C:\Path\TrailServerVM `
  -WhatIf
```

Run it again without `-WhatIf` when that looks right.

## Install Debian

Use the normal, non-graphical installer:

1. host name `trail-server`, no domain;
2. leave the root password empty, and make an administrator, for example `serveradmin`;
3. guided partitioning, the whole disk, all files in one partition;
4. the default Debian mirror, with security updates;
5. in the list of software, only "SSH server" and "standard system utilities", and no desktop;
6. GRUB on the first disk; restart without the image.

## Set it up

Get this repository onto the server, copy the example profile and fill in your administrator and your network:

```bash
cp deploy/host/profile.env.example deploy/host/profile.env
editor deploy/host/profile.env
sudo ./deploy/host/install-host.sh deploy/host/profile.env
sudo reboot
```

Do this at the server's own screen, not over SSH, until you know that the firewall lets you in. In your router, reserve
the server's address, so that it stays the same.

After the restart, check it:

```bash
sudo ./deploy/host/verify-host.sh
```

It ends with `HOST_PROFILE_RESULT=PASS`. From another computer on your network, `http://<server>/` and SSH must
answer. Ports 443, for the encrypted admin screen, and 8443, for the secure link of the Gateways, answer once the application is installed. Other ports must not.

## The screen on the server

LightDM starts Openbox, which starts the launcher. The launcher waits for the
Caddy page over loopback, then starts Chromium. The kiosk page checks the API
independently. If its first check fails, the page retries up to five times at
five-second intervals, with a five-second timeout per request. The manual check
remains available between attempts and after retries end. The launcher opens
`http://127.0.0.1/#kiosk`. The exact `#kiosk` fragment enables checks every
15 seconds after a successful response or the end of startup retries,
regardless of the host, path or query string. A visible page updates a short
title counter on an animation frame after each check, including a displayed
API outage. Ordinary console tabs keep the manual refresh behavior.

The launcher records its page wait, Chromium start attempt and exit status
changes in the journal under `trail-server-kiosk`. Use those timestamps with
the LightDM and Caddy journals to trace a blank screen after boot.

The launcher also guards against the known ways a kiosk browser stays off
after boot:

- Only one launcher runs per session. A second copy logs
  `Another kiosk launcher is running` and exits.
- Before the first Chromium start, and again after three quick exits in a row,
  it removes a stale Chromium profile lock (`SingletonLock`, `SingletonSocket`,
  `SingletonCookie`) left by an unclean shutdown. It does this only while no
  Chromium of the kiosk user is running, and logs each removal.
- A Chromium run shorter than ten seconds counts as a quick exit. After three
  in a row the retry delay grows from 2 to 10 seconds, after ten to 30
  seconds. The journal notes the 3rd, 10th and every 50th quick exit.
- Each launcher allows three Chromium restarts per rolling ten minutes,
  measured with Linux uptime. Browser exits and stale pages share this limit.
  The first launch does not count. At the limit, the launcher logs the delay and
  keeps a live window open while it continues sampling. If Chromium has
  exited, the launcher waits until the oldest restart leaves the window
  before trying again.
- A page wait longer than 30 seconds is logged, then every five minutes.
- Every 30 seconds the launcher uses `xprop` from `x11-utils` to read the active
  X11 window title and process ID. Three consecutive stale or missing counters
  on its own Chromium window trigger a restart only when Caddy can serve the
  updated page. Chromium gets five seconds to exit gracefully. This can lose
  unsaved edits on a stalled page. An API outage alone leaves the page open.
  If the display cannot be queried, the launcher keeps waiting. Once its
  Chromium window has been active, another active window also just keeps it
  waiting. If its Chromium window has never been active, six samples in a row
  (three minutes) without it trigger the same Caddy-gated restart, because a
  browser that never shows its window leaves the kiosk blank. This signal
  cannot verify physical screen output.

`deploy/host/test-kiosk-launcher.mjs` runs the real launcher against stub
commands to check each of these.

### When the screen stays blank

Before you restart anything, collect what happened. Press Ctrl+Alt+F2, sign in as the administrator and run:

```bash
trail-server-kiosk-capture
```

It reads service, session, process, loopback HTTP, journal, disk and package
state, and writes one private file named on its `Saved` line. Journal and
display-log lines keep only times and fixed event categories. If the file is
under `/dev/shm`, copy it before rebooting.

## Update an installed host

On a server you can also update by getting the new version of this repository and running `install-app.sh` again. This
way does more: it makes one package on a Windows computer, takes a checked backup and keeps the version before it.

The version is in one place, `version` in `server/TrailServer.Api/wwwroot/version.json`. Raise it with every change that
goes to `main`: the last part for a fix, the middle for something new that still works with the app, the boards and the
Gateways, the first when one of those must be updated too. `status` beside
it is `dev`, `test`, `demo` or `release`, and gives the label: `1.0.0-dev`, `1.0.0-test`, `1.0.0-demo`, or none for a
release. The Server page shows both with the first 8 characters of the commit, which git writes into the file when the
package is made.

```powershell
pwsh tools\New-HostUpdatePackage.ps1 -Commit origin/main -OutputRoot <build folder> -HostAddress <server address> -HostUser <administrator>
```

It writes `host-update-<commit>\` with the release archive (always Unix line
endings, whatever `core.autocrlf` says), `update-release.sh`, `COMMIT`,
`SHA256SUMS` and `run-update.ps1`. Running `run-update.ps1` copies it to the server and starts `update-release.sh`
there, which:

1. checks the package checksums;
2. finds the running release from the API container's Compose directory;
3. unpacks the new release, refuses Windows line endings, and checks that the
   new installer accepts the live host profile and Caddyfile (read only);
4. takes a verified database backup with the **running** release's
   `backup-database.sh`, whose verifier matches the live app;
5. saves, then replaces, the kiosk launcher, capture tool and host page;
6. runs the new `install-app.sh` (which verifies itself);
7. opens port 443 for the encrypted admin screen and 8443 for the secure link of the Gateways, on the local network only,
   if they are not open yet;
8. runs `verify-host.sh`, prints undo commands and reboots only if everything passed.

Any failure stops the script before the next step. An unpacked folder left by a stopped attempt is moved to a hidden
`.unused-main-<commit>-<time>` folder, not deleted.
