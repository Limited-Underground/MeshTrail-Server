# 0014: The map is open on the local network

**Status:** accepted 2026-12-22.

## Decision

- Anyone on the local Wi-Fi can open the map at `http://<server>/` without signing in. They can look, not change.
- People's last positions show there. An admin can limit them to signed-in admins, or leave out a group. A position that
  names no group stays off.
- There is no map until an admin downloads one ([how](../MAPS.md)).
- The admin screen needs the admin code.

## Why

At home or in a command post, someone should be able to pick up any phone and see the map, without an app, a
certificate or a password. The map itself is public data.

## Limits

Plain HTTP: anyone on that Wi-Fi can see the map, and what passes over the network is not encrypted.
