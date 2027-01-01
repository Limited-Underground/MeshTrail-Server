# Install the application

First [prepare the server](../host/README.md). Then, from the repository's folder on the server:

```sh
sudo ./deploy/app/install-app.sh
```

The same command updates an installed server. It:

1. makes the passwords and the admin code, if there are none yet, in `/etc/trail-server/secrets`;
2. fetches the database image and builds the service before it stops anything;
3. starts the database, brings its tables up to date, and starts the service;
4. puts the web pages in `/var/www/trail-server`;
5. switches the daily backup on and makes the first one;
6. checks the result with `verify-app.sh`.

The server needs the internet for this, also to go back to an earlier version. Without it the installer stops at step 2,
and the version that is running keeps running.

Before you go back from 1.4.0 to an earlier version, wait until no private message says "Sending...". The earlier version
sends strictly in the order written, so for a message that was just going out it could show the wrong result.

It ends with `TRAIL_SERVER_APP_RESULT=PASS`. Anything else means that it stopped, and it says where.

Then open `http://<server>/` for the map and `http://<server>/admin.html` for the admin screen. Read the admin code on
the server with:

```sh
sudo cat /etc/trail-server/secrets/admin-token
```

That one has 64 characters. For a shorter one, or when somebody else may know the code, make a new one:

```sh
sudo trail-server-new-admin-code
```

Then go to the screen connected to the server and press Enter there. It shows 20 characters in four groups, and it shows
them nowhere else: not in a file, a log or your SSH window. The old code stops working and everybody is signed out. Write
the new one down, sign in with it on your devices, then type `ok` there and press Enter. If the power fails while the code is being made,
run the command again. The server keeps only a value worked out from the new code, so it can't show
it again; if you lose it, make another. A version from before 1.3.0 does not know codes of 20 characters: after going back
to one, sign in with the 64 characters in the file above.

The 64-character value in the `admin-token` file also works for signing in, so keep that file as private as the code
itself.

Next, [download an offline map](../../docs/MAPS.md).

There is also a trial of [installing firmware on a board from the browser](../../docs/INSTALL-FIRMWARE.md).

## The encrypted admin screen

The admin screen is also at `https://<the server's IP address>/admin.html`. A name instead of the address does not work
there: the certificate is good only for addresses, so the browser would always warn. A browser warns about it until the device has the server's
certificate. On each phone or computer that manages the server, open `http://<server>/setup.html` and follow its steps.
It takes a few minutes, once. Nobody needs it to look at the map.

The setup page asks you to compare a check code. It is on the screen connected to the server for 30 minutes after a
download, and on the encrypted admin screen of a device that is already set up, under Server > Access. Without a screen, sign in to the server with SSH:

```sh
sudo openssl x509 -in /var/lib/trail-server/web/web-authority.pem -noout -fingerprint -sha256   # phones and Mac
sudo openssl x509 -in /var/lib/trail-server/web/web-authority.pem -noout -fingerprint -sha1     # Windows
```

Once every device is set up, switch off "Sign-in without encryption" under Server > Access.

- `/var/lib/trail-server/web/web-authority.pem` holds the certificate, the one below it that signs for the pages, and the private key of that one. Only the service and root can read it, and it is **not**
  in the backups. On a new disk or a new server a new one is made, and each device is set up again.
- If the file is damaged, the server does not replace it: the encrypted pages stop, and signing in without encryption
  works again. To make a new one, move the file away and restart the service. Then remove the old certificate from each
  device and set it up again.
- If the encrypted pages stop answering while the other sign-in is off, get back in from a computer with SSH access:
  run `ssh -N -L 8765:127.0.0.1:80 <administrator>@<server>`, leave it open, and open `http://localhost:8765/admin.html`.
- On Linux, Chrome keeps added certificates under its own Settings > Privacy and security > Security > Manage
  certificates. Compare the SHA-256 fingerprint with the check code before you import the file. Not tried yet.
- When the server gets another address, it makes a certificate for that address by itself, within a minute. The devices
  need nothing new.

## Backups

Every night at 03:30, or soon after the next start, `trail-server-daily-backup.timer` makes a backup without stopping
the server. Each folder in `/var/backups/trail-server/daily` holds the database (`database.dump`), the settings with the
positions, messages, alarms and the board of who is out (`settings.tar.gz`), and `SHA256SUMS`. The newest 14 stay.

- They hold where people and the server are, and the private key of the secure Gateway link. The key of the encrypted admin screen is not in them. Only root can read them; encrypt them before you copy them elsewhere.
- They are on the server's own disk, so they are gone when that disk is.
- A location you clear in the settings stays in them for up to 14 nights.
- Putting one back also brings back Gateway keys that you withdrew after that night. Withdraw them once more.
- It also brings back whether signing in without encryption was on that night. Look at Server > Access afterwards.
- Maps are not in them. Download them again on the admin screen.

To put the settings, positions and messages of one night back:

```sh
cd deploy/app
sudo docker compose stop trail-server-api
sudo tar -xzf /var/backups/trail-server/daily/<night>/settings.tar.gz -C /var/lib/trail-server/settings
sudo docker compose start trail-server-api
```

The tests restore `database.dump` into an empty database. Putting it over the live one has not been tried.

### Keep a copy of the server's key somewhere else

`server-certificate.pem` in the settings holds the server's certificate and its private key. The Gateways on the secure
link trust only that one. If it is lost, every one of them needs new firmware. It is in every nightly backup, but those
are on the same disk, so keep one copy off the server. It never changes, so once is enough.

From your own computer, with a USB stick in place of `<folder>`:

```sh
ssh -t <administrator>@<server> "sudo install -m 0600 -o <administrator> /var/lib/trail-server/settings/server-certificate.pem ./server-certificate.pem"
scp <administrator>@<server>:server-certificate.pem <folder>
ssh <administrator>@<server> rm server-certificate.pem
```

Keep it like a house key: whoever has it can pose as your server to your Gateways. Never mail it or put it in a
repository. To put it back:

```sh
scp <folder>/server-certificate.pem <administrator>@<server>:
ssh -t <administrator>@<server>
sudo install -m 0600 -o 1654 -g 1654 server-certificate.pem /var/lib/trail-server/settings/server-certificate.pem
rm server-certificate.pem
cd <the release's folder>/deploy/app && sudo docker compose restart trail-server-api
```

### Before a change to the database

```sh
sudo ./deploy/app/backup-database.sh
sudo ./deploy/app/verify-backup-restore.sh /var/backups/trail-server/<bundle>/database.dump
```

The first stops the service for a moment and writes the database to a folder only root can read. The second restores
that file into a throwaway container without a network, compares it, and removes the container. It ends with
`TRAIL_SERVER_RESTORE_RESULT=PASS` and never touches the live database.

## Checks

```sh
sudo ./deploy/app/verify-app.sh           # the application, the database and the pages
sudo ./deploy/app/verify-persistence.sh   # the same, after making the containers new
```

`verify-persistence.sh` stops and starts everything. Never use `docker compose down -v`: that deletes the database.

After a restart of the firewall both must still pass:

```sh
sudo systemctl restart nftables
sudo ./deploy/app/verify-app.sh
sudo ./deploy/host/verify-host.sh
```
