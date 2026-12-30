# Server V1 screen designs

Replaced as the look of the web interface by [Watch](../watch/HANDOFF.md), chosen on 2026-12-27. What these screens say about who sees what still holds.

Starting designs for the two Server V1 screens, from 2026-12-22. They are static mockups: the people, positions and numbers are made up and nothing connects to a server. Open either file in a browser.

| File | Screen | Who sees it |
|---|---|---|
| `read-only-view.html` | Full-screen offline map with people's positions, map notes, a trailhead-sign list of people (direction, distance, last heard) and the group messages. Switch between "Family at home" and "Search and rescue" at the top left. | The screen plugged into the server, and anyone who opens the server on the local Wi-Fi. No login, nothing can be changed. |
| `admin-screen.html` | Six tabs: Live (the read-only view plus "Needs attention"), Groups (add or remove a device), Messages, Map notes, Gateway and maps, Server (who can see what, warnings, backups, backup admin phone, updates). | Admins, after signing in. |

The Groups page as built, with made-up names: [groups-page.png](groups-page.png).

Rules these designs follow:

- People's positions are shown on the read-only view by default. A per-server setting can limit them to admins, for example at a search staging area.
- Orange is used only for things that need attention: someone not heard, low battery, an old backup.
- People and trackers are trail-blaze markers in their own colour; trackers have rounded ends. Someone not heard for longer than the warning time shows dashed and orange at the last known spot.
- The map is an offline topographic map served by the server; no internet is needed.

The mockups load the Overpass font from Google Fonts and fall back to Segoe UI or the system font when offline. The real screens will ship their fonts with the server.
