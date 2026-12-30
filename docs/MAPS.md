# Offline maps

The server stores maps on its own disk, so they work without the internet. It needs internet only while it downloads one.

Everything is on the admin screen, under **Server > Map**.

## Download a map

1. Press **Download a map**.
2. Choose where: around the server, or another place by its coordinates. Choose how far around it.
3. Switch on **Satellite pictures** if you want them, and choose how sharp they should be.
4. Press **Check the size**. The server asks the map services and says how large it will be. Nothing is stored yet.
5. Press **Download**. You can leave the page; the server goes on by itself.

The new map is in use as soon as its streets have arrived.

| | Covers | Detail | Size, 20 miles around |
| --- | --- | --- | --- |
| Streets and trails | The world | All zoom levels | Often 10 to 60 MB |
| Satellite pictures | The United States | A dot covers about 2, 4 or 8 meters | Up to about 1 GB at the sharpest |

One area can have up to 45,000 pictures. For a larger one, choose less detail. The server always keeps 2 GB of its disk
free.

## Map or satellite

When the map in use has satellite pictures, every map has a **Map / Satellite** switch. Each device remembers its own
choice. **Show first** sets what a device shows before that, and what the server's own screen shows.

## Keep it up to date

Open the menu beside a map and choose **Get the newest version**. The old one stays in use until the new one is
complete. Open pages change over by themselves within a minute or so.

The menu also renames a map, adds or removes its satellite pictures, and removes it. The daily backup does not include
maps; download them again after a restore.

## A server that never has internet

Make the file on another computer, with the [`pmtiles`](https://github.com/protomaps/go-pmtiles/releases) tool and a
recent day from <https://maps.protomaps.com/builds/>:

```sh
pmtiles extract https://build.protomaps.com/20261201.pmtiles area.pmtiles --bbox=-45.8,12.1,-45.2,12.7 --maxzoom=14
```

The numbers are the west, south, east and north edges in degrees. The example is in the middle of the Atlantic. Then
choose **Add from a file** on the admin screen. A PMTiles file with pictures is added to the map in use.

## What leaves your server

Only when you press **Check the size** or **Download**, the server asks these services for the area. They can see your
internet address and roughly which area it is.

- [Protomaps](https://protomaps.com), for streets and trails from [OpenStreetMap](https://www.openstreetmap.org/copyright).
- The [U.S. Geological Survey](https://www.usgs.gov/programs/national-geospatial-program/national-map), for satellite pictures.

Whoever is on your Wi-Fi can open the map in use, and see from it which area it covers. Its name shows only on the admin
screen.
