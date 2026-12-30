# MeshTrail Server: "Watch" design handoff

**Watch** is the design of the MeshTrail Server web interface. This folder is a clickable concept: it shows layout, look and behaviour, with made-up data and no connection to a server. `README.md` says where the server differs from it.

It is a reference for the look, not code to copy in.

## Look at it first

Open `watch.html` in a browser. Tick **Mark unfinished features** at the top right to see many of the features that are not finished. That white strip belongs to the concept and must not be built.

| File | What it holds |
|---|---|
| `designs/watch.js` | Layout of every Watch page |
| `designs/watch.css` | Colours, sizes, panes, phone layout |
| `designs/watch-wall.js`, `designs/watch-wall.css` | Wall view |
| `shared/base.css`, `shared/ui.js`, `shared/parts.js` | Common controls and content blocks |
| `shared/map.js` | A drawn, fictional map. Keep the server's real offline map instead |
| `shared/data.js` | Made-up data. Do not ship it |

## Design rules

- Full-height panes split by thin lines: choose on the left, work in the middle, details on the right. No floating boxes in empty space.
- Problems come first: anyone not heard, then low battery, then weak signal.
- Each group keeps one colour everywhere. Red means not heard, amber means a warning. Never rely on colour alone; there is always text too.
- A status bar on every admin page: heard, not heard, asking to join, time, alerts, account.
- Plain words, sentence case. No internet fonts, scripts or images: the server works offline.
- Colours are the variables at the top of `watch.css`.

## Pages

| Address | Page | Main parts |
|---|---|---|
| `#/map` | Map | Live map, alerts and join requests on the right, sortable people table that can be hidden |
| `#/groups`, `#/groups/2` | Groups | Group list, member table, small group map and settings |
| `#/messages` | Messages | One column per group, newest beside the reply box, choose which columns show |
| `#/checkin` | Check-in | Nearby devices, one short form, checked in today |
| `#/gateways` | Gateways | Gateways side by side, devices heard with Approve, Deny or Check in |
| `#/server` | Server | General, Access, Backups, About, plus a health pane |
| `#/signin` | Sign-in | Form beside the terrain map |
| `#/wall` | Wall view | Hands-off big screen, changes view every 12 seconds |

The public view shows only the map, a people list and Sign in.

## Must get right

1. **Escape all names and messages.** The concept puts text straight into the page as HTML. With real data from the radio, that would let someone run code in the admin's browser.
2. **Enforce privacy on the server.** The concept only hides private groups in the browser. The real public view must never be sent private groups, their people, messages, alerts or counts. Respect "Show positions only to admins".
3. **Wall view starts with public groups only.** "All groups" needs an admin sign-in.
4. **Do not show unfinished features as working.** Leave them out, or show them as unavailable, until they exist.

Check each step at 1440, 1100 and 390 pixels wide; check Wall view at 1366, 1920 and 3840.
