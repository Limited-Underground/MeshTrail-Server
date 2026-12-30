# 0016: The source is open under Apache 2.0

**Status:** accepted 2026-12-27.

## Decision

- MeshTrail Server is free and open source under the [Apache License 2.0](../../LICENSE), like MeshTrail.
- The public repository starts from one clean copy. The earlier private repository stays private, as the record of how
  it was made, and its history is not rewritten.
- Nothing is published before these gaps are closed: a gateway link without key or encryption, no limit on wrong
  sign-ins, and open pages that show more than they should. All are closed since version 1.0.0-dev.
- The web pages may still be plain HTTP when the source opens, if the README says so clearly. HTTPS is required before
  the first real use.
- Making the repository public, and each first release, needs the maintainer's word for that version.

## Why

Anyone who trusts the server with where their family is should be able to see what it does with it.

## Replaces

0012, which kept the source private and published only progress. Versions published under Apache 2.0 before that, up to
18 September 2026, keep that license.
