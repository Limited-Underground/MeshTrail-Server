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

It ends with `TRAIL_SERVER_APP_RESULT=PASS`. Anything else means that it stopped, and it says where.

Then open `http://<server>/` for the map and `http://<server>/admin.html` for the admin screen. Read the admin code on
the server with:

```sh
sudo cat /etc/trail-server/secrets/admin-token
```

Next, [download an offline map](../../docs/MAPS.md).

There is also a trial of [installing firmware on a board from the browser](../../docs/INSTALL-FIRMWARE.md).

## Backups

Every night at 03:30, or soon after the next start, `trail-server-daily-backup.timer` makes a backup without stopping
the server. Each folder in `/var/backups/trail-server/daily` holds the database (`database.dump`), the settings with the
positions, messages, alarms and the board of who is out (`settings.tar.gz`), and `SHA256SUMS`. The newest 14 stay.

- They hold where people and the server are, and the private key of the secure Gateway link. Only root can read them; encrypt them before you copy them elsewhere.
- They are on the server's own disk, so they are gone when that disk is.
- A location you clear in the settings stays in them for up to 14 nights.
- Putting one back also brings back Gateway keys that you withdrew after that night. Withdraw them once more.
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
