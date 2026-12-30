# 0017: Maps are managed on the admin screen

**Status:** accepted 2026-12-28.

## Decision

- An admin downloads, updates, chooses and removes maps under Server > Map. The server does the downloading.
- Streets and trails come from the daily Protomaps build of OpenStreetMap: only the parts of the file that hold the area.
- Satellite pictures come from the U.S. Geological Survey. They are in the public domain and may be stored; they cover
  the United States only.
- The style, fonts and icons are part of the release (`server/TrailServer.Api/map-parts`), not of a map.
- Nothing is fetched without the admin asking for it.

## Why

A map needed a second computer, two tools and a script on the server. Few people would do that, and nobody would do it
again for newer trails.

## Not used

Other satellite sources either do not allow storing the pictures, or are free only for non-commercial use.

## Replaces

The map package tool and `install-map.sh`. A map that was installed with them is taken over at the first start.
