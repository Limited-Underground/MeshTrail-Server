# Guide for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) first; its rules hold for you too.

- **Simplest thing that works on the local network.** No extra layers, checks or ceremony without a real risk behind
  them. Hardening is a step of its own ([decision 0015](docs/decisions/0015-development-first.md)).
- **The server is optional.** Phones, radios and direct LoRa never depend on it.
- **The gateway is MeshTrail firmware.** This repository has only the server's side of the link
  ([contract](docs/contracts/gateway-link-dev.md)). Do not change the messages on one side alone.
- **People are known by their MeshTrail member id,** never by a MAC, Bluetooth or USB address.
- **Deploy checks protect data:** back up before an update, and check that the application answers.
- **No secrets, keys, passwords, real names or real places** in the repository, tests, pictures or logs.
- **A security problem is never described in public before it is fixed:** not in an issue, a pull request, a commit or a
  branch. It goes into a private security advisory on GitHub, and so does the fix until it is released.
- **Pictures of a new screen stay on your own computer** until the maintainer has approved them.
- **Say plainly what was tested where** (PC, server, real radios), and what was not.
- Do not push to `main`, install on a server or touch a radio unless the person you work for asked for it.
