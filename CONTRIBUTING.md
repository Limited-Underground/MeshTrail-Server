# Contributing

Bug reports, ideas and changes are welcome.

## Before you open an issue

- Search the open issues first.
- Take out anything private: real positions, names, addresses, admin codes, radio keys, device ids.
- Report a security problem as [SECURITY.md](SECURITY.md) says, not in an issue or a pull request.

For a larger change, open an issue before you write it, so that nobody works for nothing.

## Try it on your own computer

You need Node.js 22.13 or newer and the .NET 10 SDK. The admin screen needs an admin code of 64 characters, 0-9 and
a-f, in a file. This makes one:

```sh
node -e "require('fs').writeFileSync('admin-code.txt', require('crypto').randomBytes(32).toString('hex'))"
```

Start the service in the same terminal:

```sh
export TrailServer__AdminAccess__Enabled=true
export TrailServer__AdminAccess__TokenFile="$PWD/admin-code.txt"
dotnet run --project server/TrailServer.Api --urls http://127.0.0.1:5199
```

In PowerShell, set them with `$env:TrailServer__AdminAccess__Enabled = 'true'` and
`$env:TrailServer__AdminAccess__TokenFile = "$PWD\admin-code.txt"`.

In another terminal, a simulated gateway that puts someone on the map at a made-up place:

```sh
node tools/gateway-link-client.mjs http://127.0.0.1:5199 --position "Bench A,12.30,-45.70" --hold 60
```

Open <http://127.0.0.1:5199/admin.html> and sign in with the code from the file. The open map,
<http://127.0.0.1:5199/map.html>, stays empty: this position names no group, and those show only to admins.

## Making a change

- Keep it to one subject, and add a test for what it changes.
- Use made-up names and places in tests, pictures and examples.
- Never log message texts, names, positions or invite codes.
- The open pages must not show or hint at anything meant for admins: private messages, hidden groups, where the
  server is.
- The pages are plain HTML, CSS and JavaScript, without a framework or a build step. Their look follows
  [the design](docs/design/watch/README.md).
- Run `npm test`. Say in the pull request what you tested, and where: on a PC, on a server, or with real radios.

By contributing you agree that your work is under the [Apache License 2.0](LICENSE).
