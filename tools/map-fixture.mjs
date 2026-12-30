// Made-up maps for the tests: a PMTiles file of a small area, and a server that stands in for the map services.
// Run with a file name, it writes one there (deploy/app/test-container.sh).
import fs from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { crc32, deflateSync, gzipSync } from "node:zlib";

// The reader that the map page uses, so that the server's files are checked by somebody else's code.
const context = vm.createContext({ console, TextDecoder, TextEncoder, URL, Headers, Response, DecompressionStream, AbortController, DataView, Uint8Array, ArrayBuffer });
vm.runInContext(fs.readFileSync(new URL("../server/TrailServer.Api/wwwroot/vendor/pmtiles-4.2.1.js", import.meta.url), "utf8"), context);
export const pmtiles = vm.runInContext("pmtiles", context);
export const reader = bytes => new pmtiles.PMTiles({ getKey: () => "test", getBytes: async (at, length) => ({ data: new Uint8Array(bytes.subarray(at, at + length)).buffer }) });

const LAYERS = JSON.stringify({ vector_layers: ["earth", "places", "roads", "water"].map(id => ({ id, fields: {} })) });
const number = value => { const out = []; for (; value > 127; value = Math.floor(value / 128)) out.push(value % 128 + 128); out.push(value); return out; };
const list = entries => {
  let before = 0;
  return gzipSync(Buffer.from([number(entries.length), ...entries.map(e => { const step = e.id - before; before = e.id; return number(step); }),
    ...entries.map(e => number(e.run)), ...entries.map(e => number(e.bytes)), ...entries.map(e => number(e.at + 1))].flat()));
};

// tiles: [{ id, body }]. In lists of 50 with one list over them, as large files are.
export function pack(tiles, { about = LAYERS, kind = 1, packing = 2, maxZoom, box }) {
  const bodies = [], entries = [];
  let at = 0;
  for (const { id, body } of tiles.toSorted((a, b) => a.id - b.id)) { entries.push({ id, run: 1, bytes: body.length, at }); bodies.push(body); at += body.length; }
  const leaves = [], top = [];
  let leafAt = 0;
  for (let i = 0; i < entries.length; i += 50) { const leaf = list(entries.slice(i, i + 50)); top.push({ id: entries[i].id, run: 0, bytes: leaf.length, at: leafAt }); leaves.push(leaf); leafAt += leaf.length; }
  const root = list(top), told = gzipSync(about), head = Buffer.alloc(127);
  head.write("PMTiles"); head[7] = 3;
  const parts = [[127, root.length], [127 + root.length, told.length], [127 + root.length + told.length, leafAt], [127 + root.length + told.length + leafAt, at]];
  parts.flat().forEach((n, i) => head.writeBigUInt64LE(BigInt(n), 8 + 8 * i));
  [entries.length, entries.length, entries.length].forEach((n, i) => head.writeBigUInt64LE(BigInt(n), 72 + 8 * i));
  head[96] = 1; head[97] = 2; head[98] = packing; head[99] = kind; head[100] = 0; head[101] = maxZoom;
  [box.west, box.south, box.east, box.north].forEach((d, i) => head.writeInt32LE(Math.round(d * 1e7), 102 + 4 * i));
  return Buffer.concat([head, root, told, ...leaves, ...bodies]);
}

const column = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const row = (lat, z) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
export function tilesIn({ west, south, east, north }, maxZoom, more = 0) {
  const all = [];
  for (let z = 0; z <= maxZoom; z++) {
    const last = 2 ** z - 1, end = 1e-9;
    for (let x = Math.max(0, column(west + end, z) - more); x <= Math.min(last, column(east - end, z) + more); x++)
      for (let y = Math.max(0, row(north - end, z) - more); y <= Math.min(last, row(south + end, z) + more); y++) all.push({ z, x, y, id: pmtiles.zxyToTileId(z, x, y) });
  }
  return all;
}

// A tile that says which one it is: a vector tile with one empty layer named after its place.
export const streetTile = ({ z, x, y }) => { const name = Buffer.from(`${z}/${x}/${y}`); return gzipSync(Buffer.from([0x1a, name.length + 4, 0x78, 2, 0x0a, name.length, ...name])); };
// A PNG of one dot, with its place as a comment in it.
const chunk = (type, body) => { const named = Buffer.concat([Buffer.from(type), body]), out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length); named.copy(out, 4); out.writeUInt32BE(crc32(named), body.length + 8); return out; };
export const picture = ({ z, x, y }) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
  chunk("tEXt", Buffer.from(`Comment\0${z}/${x}/${y}`)), chunk("IDAT", deflateSync(Buffer.from([0, 60, 90, 60]))), chunk("IEND", Buffer.alloc(0))]);

export const PLACE = { west: -45.8, south: 12.1, east: -45.2, north: 12.7 }; // the middle of the Atlantic
export const streetMap = (box = PLACE, maxZoom = 14, more = 0, options = {}) => pack(tilesIn(box, maxZoom, more).map(t => ({ id: t.id, body: streetTile(t) })), { maxZoom, box, ...options });

// The two map services. broken: a status for every answer; hole: a zoom where every second picture is missing; slow: milliseconds before each picture; pictures: false for none.
export async function mapServices() {
  const world = streetMap(PLACE, 14, 3), asked = [], now = { broken: 0, hole: 0, slow: 0, pictures: true, builds: null };
  const server = http.createServer(async (request, response) => {
    asked.push(request.url);
    const answer = (status, body = "", headers = {}) => { response.writeHead(status, headers); response.end(body); };
    if (now.broken) return answer(now.broken);
    if (request.url === "/builds.json") return answer(200, JSON.stringify(now.builds ?? [{ key: "20261201.pmtiles", version: "4.15.1" }, { key: "20261228.pmtiles", version: "4.15.2" }, { key: "20261229.pmtiles", version: "5.0.0" }]));
    if (request.url === "/20261228.pmtiles") {
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
      if (!range) return answer(500, "the whole world was asked for");
      const part = world.subarray(Number(range[1]), Number(range[2]) + 1);
      return answer(206, part, { "Content-Range": `bytes ${range[1]}-${Number(range[1]) + part.length - 1}/${world.length}` });
    }
    const at = /^\/tile\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url);
    if (at) {
      if (now.slow) await new Promise(resolve => setTimeout(resolve, now.slow));
      return now.pictures && !(Number(at[1]) === now.hole && Number(at[3]) % 2) ? answer(200, picture({ z: Number(at[1]), y: Number(at[2]), x: Number(at[3]) })) : answer(404);
    }
    answer(404);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  return { now, asked, maps: { StreetList: url + "/builds.json", StreetFile: url + "/{0}", Pictures: url + "/tile/{0}/{1}/{2}", RetryMilliseconds: "1" }, stop: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

if (process.argv[2] && import.meta.url === pathToFileURL(process.argv[1]).href) fs.writeFileSync(process.argv[2], streetMap(PLACE, 8));
