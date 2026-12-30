# 0015: Development first, harden before release

**Status:** accepted 2026-12-22.

## Why

The first version was written to strict production rules from the start: signed envelopes and enrolment for the gateway,
certificates, key storage with rollback protection, and deploy checks that stopped on small differences. None of it had
run with a real radio, and it made every step slow.

## Decision

- While the server is in development, use the simplest thing that works on the local network.
- The gateway link is JSON over a WebSocket on port 80 ([contract](../contracts/gateway-link-dev.md)).
- Deploy checks stay where they protect data: a backup before an update, and that the application answers.
- Hardening is one step of its own before the first release: a key and encryption for the gateway, encrypted pages,
  accounts.

## What still holds

The server stays optional. The gateway is a MeshTrail firmware build. No secrets in the repository. People are known by
their MeshTrail member id, not by hardware addresses.
