# Install firmware from the browser (a trial)

Server > Install firmware on the admin screen writes MeshTrail firmware to a Heltec V4.2 that is plugged into the
computer with the page open. It is a trial for test boards. The Firmware Loader app is still the normal way.

**Not tried on a real board yet.** It is tested with a pretend board (`tools/pretend-board.mjs`) and the real esptool-js.

## Open the page so that it may use USB

Browsers allow USB only on a secure page. Set up the computer the board is plugged into for the
[encrypted admin screen](../deploy/app/README.md#the-encrypted-admin-screen) and use that. Or, with SSH access to the server,
use a `localhost` address:

```
ssh -N -L 8765:127.0.0.1:80 <user>@<server>
```

Then leave that window open, and open `http://localhost:8765/admin.html#settings/firmware` in Chrome or Edge.

## Put a firmware on the server

From a finished ESP-IDF build. The tool reads `flash_args` and only reads the build folder:

```
node tools/new-firmware-folder.mjs <build folder> <new folder>/heltec-v4.2-<build> --board heltec-v4.2 --version 1.0.0-dev --build <build> --name "MeshTrail for Heltec V4.2"
```

Copy the new folder to `/var/lib/trail-server/firmware/` on the server, owned by root and readable by everyone. The
server only reads it. The page finds it by itself; no restart is needed. To take a firmware away, move its folder out.

Firmware files never go into this repository. Only put a build there that holds no Wi-Fi password or key: every admin
can download it.

## What the page does

1. The admin says what the back of the board says. V4.2 and V4.3 look the same over USB, and V4.3 has another radio
   part, so anything but the firmware's own model stops here.
2. It gets the files and checks each one's SHA-256. This finds damage; the files are not signed.
3. It connects and stops, with nothing changed, unless the chip is an ESP32-S3 with 16 MB of flash and all its
   security settings are off.
4. It asks once more, then erases the whole board. There is no update that keeps the data yet.
5. It writes the parts. The chip works out a checksum of what it stored, and each has to match.
6. It restarts the board and listens for about eight seconds. It says "started" only when the board itself reports the
   new version.

If it stops before the erase, nothing was changed and the page restarts the board; if its screen stays dark, press RST
once. If it stops after, the page says that the board is empty and how to try again. Signing out does not stop a write.

esptool-js 0.8.1 leaves two of this chip's timers on, which can restart a board during a write. The page turns them off
first, as Espressif's esptool 5.3.1 does.
