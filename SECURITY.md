# Security

## Report a problem

Please do not open a public issue. Use **Report a vulnerability** on this repository's Security tab, and say:

- which version or commit;
- what happens, and the smallest way to see it;
- what someone could do with it.

Leave out real admin codes, keys, names and positions. I look at every report, but this is a small project and I
cannot promise a time. Please give me time to fix it before you publish it.

## What to know before you use it

There is no supported release yet; only the newest version of `main` gets fixes.

The server is made for one trusted home or camp network and must not be reachable from the internet. For now:

- The open map is plain HTTP on that network. The admin screen has an encrypted address, for devices that you gave the
  server's certificate. Signing in without encryption works until you switch it off under Server > Access.
- That certificate is good only for private network addresses (10.x.x.x, 172.16 to 172.31.x.x and 192.168.x.x), never for
  sites on the internet. Whoever takes its private key from the server can still imitate a page on your home network
  to the devices you set up. The key is not in the nightly backups.
- The first download of the certificate is not encrypted. Compare it with the check code on the server's own screen,
  as the setup page says.
- Make a new gateway key on the encrypted admin screen, or at the server's own computer.
- A gateway with a key has an encrypted link that nobody else can use in its name. Without a key the link is plain, and
  any device on the network can connect as a gateway.
- A device on the network that keeps opening connections can still keep gateways out while it does so.
- Anyone on the network can open the map and see the people on it. An admin can take people off
  the map, or leave out a group.
- There is one admin code. After five wrong ones a device has to wait, longer each time, up to 15
  minutes. On the encrypted admin screen there is no wait: the server can't tell devices apart there, and nobody guesses
  one with at least 100 random bits.

Backups hold positions, messages, account data and the private key of the gateway link, but not the one of the admin screen. They stay on the server and only root can read them; encrypt
them before you copy them elsewhere.
