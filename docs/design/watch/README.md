# Watch: how it is built

`HANDOFF.md` and the concept beside it are the reference for the look (2026-12-27). Open `watch.html`; its links to other designs lead nowhere, because those are not used.

The design is followed as closely as possible, so there is only the dark version.

Where the server differs from the concept:

- The server's place, and distance or direction from it, show only after signing in.
- Messages never show without signing in, also not on the wall view.
- Someone is faded on the map after 15 minutes and reported as not heard after 30.
- An invite lasts 3 minutes and has no short code. A message holds 80 bytes. A group's name and location rule cannot be changed.
- Four groups is the limit per Gateway, and one person can be in more than one group.
- "Reached", recent joins and leaves, clearing an ended group and the offline map's details stay, although the concept does not draw them.
- Battery, device type, asking to join, check-in, trackers and map notes stay out until the Gateway or the devices send them.
- Private chats stand in a list to the left of the group columns; an open one is the first column.
- The time the server has been up shows small in the top bar.
- Signal also gives the dBm value and the age of the reading, and a position its age, where there is room.
- The map has no height lines or shading, so the map has none.
- An announcement goes to each group as an ordinary message from the server.

Colours are the variables at the top of `server/TrailServer.Api/wwwroot/admin.css`. `signin-terrain.svg` shows a made-up place.
