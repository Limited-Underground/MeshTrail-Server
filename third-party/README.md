# Third-party notices

MeshTrail Server is under the [Apache License 2.0](../LICENSE). These parts were made by others.

## In this repository

In `server/TrailServer.Api/wwwroot/vendor`:

| Part | License | Text |
| --- | --- | --- |
| MapLibre GL JS 5.0.1 | BSD 3-Clause, with parts under their own licenses | [maplibre-gl-LICENSE.txt](maplibre-gl-LICENSE.txt) |
| PMTiles for JavaScript 4.2.1 | BSD 3-Clause | [pmtiles-LICENSE.txt](pmtiles-LICENSE.txt) |
| fflate, inside PMTiles | MIT | [fflate-LICENSE.txt](fflate-LICENSE.txt) |
| QR Code Generator for JavaScript 2.0.4 | MIT | [qrcode-generator-LICENSE.txt](qrcode-generator-LICENSE.txt) |
| esptool-js 0.8.1, by Espressif | Apache License 2.0 | [esptool-js-LICENSE.txt](esptool-js-LICENSE.txt) |
| esp-flasher-stub 1.5.0, inside esptool-js | Apache License 2.0 or MIT; used here under Apache 2.0 | [esptool-js-LICENSE.txt](esptool-js-LICENSE.txt) |
| pako 2.1.0, inside esptool-js | MIT and Zlib | [pako-LICENSE.txt](pako-LICENSE.txt) |
| atob-lite 2.0.0, inside esptool-js | MIT | [atob-lite-LICENSE.txt](atob-lite-LICENSE.txt) |

"QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

In `server/TrailServer.Api/map-parts`:

| Part | License | Text |
| --- | --- | --- |
| Protomaps basemap: style | BSD 3-Clause | [basemaps-LICENSE.md](basemaps-LICENSE.md) |
| Icons from Tangram and Mapzen | MIT | [tangrams-icons-LICENSE.md](tangrams-icons-LICENSE.md) |
| Noto Sans fonts | SIL Open Font License 1.1 | [noto-fonts-OFL.txt](noto-fonts-OFL.txt) |

## In the maps an admin downloads

These are not in this repository. The map pages show the credits.

| Part | License | Text |
| --- | --- | --- |
| Map data © OpenStreetMap contributors | Open Database License 1.0 | <https://opendatacommons.org/licenses/odbl/1-0/> |
| Protomaps basemap: data | see the text | [basemaps-LICENSE_DATA.md](basemaps-LICENSE_DATA.md) |
| ESA WorldCover land cover | CC BY 4.0 | [cc-by-4.0.txt](cc-by-4.0.txt) |
| Satellite pictures from the U.S. Geological Survey, National Geospatial Program | Public domain | <https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map> |

## Fetched when you build or install

The service uses [Npgsql](https://github.com/npgsql/npgsql) (PostgreSQL License) and .NET (MIT). The installer fetches
Debian packages and the container images of PostgreSQL with PostGIS and .NET, each under its own licenses.
