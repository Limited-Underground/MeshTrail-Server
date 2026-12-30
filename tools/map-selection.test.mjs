import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../server/TrailServer.Api/wwwroot/map.js", import.meta.url), "utf8");
const street = { Path: "area/street-1.pmtiles", MaxZoom: 14, Date: "2026-12-28" }, satellite = { Path: "area/satellite-1.pmtiles", MaxZoom: 16, Date: "2026-12-28" };

function viewer(given) {
  const requests = [];
  const elements = { login: {}, workspace: { hidden: true }, signout: {}, "package-info": {} };
  const style = { version: 8, layers: [], sources: { protomaps: { type: "vector" } } };
  const context = vm.createContext({
    document: { getElementById: id => elements[id] },
    location: new URL("https://map.invalid/map.html"),
    window: { addEventListener() {} },
    URL, Headers, MAP_TEST_NO_AUTOSTART: true,
    async fetch(url) {
      requests.push(url);
      const manifest = { Version: 2, Region: { West: 0, East: 1, South: 0, North: 1 }, Satellite: null, First: "street", ...given };
      return { ok: true, json: async () => url === "/api/maps/v1/manifest" ? manifest : style };
    },
    pmtiles: {
      FetchSource: class { constructor(url) { requests.push(url); } },
      Protocol: class { add() {} },
      PMTiles: class {},
    },
    maplibregl: {
      addProtocol() {},
      Map: class { addControl() {} on() {} resize() {} fitBounds() {} },
      NavigationControl: class {},
      ScaleControl: class {},
    },
  });
  vm.runInContext(script, context);
  return { requests, elements, style, show: () => vm.runInContext("showMap()", context) };
}

test("the viewer reads the map in use, and pictures only when there are some", async () => {
  for (const pictures of [null, satellite]) {
    const page = viewer({ Street: street, Satellite: pictures });
    await page.show();
    assert.deepEqual(page.requests, ["/api/maps/v1/manifest", "https://map.invalid/api/maps/v1/parts/style.json",
      "https://map.invalid/api/maps/v1/files/area/street-1.pmtiles", ...(pictures ? ["https://map.invalid/api/maps/v1/files/area/satellite-1.pmtiles"] : [])]);
    assert.equal(page.style.sources.protomaps.url, "pmtiles://" + page.requests[2]);
    assert.equal(page.style.sources.satellite?.url, pictures ? "pmtiles://" + page.requests[3] : undefined);
    assert.equal(page.elements.workspace.hidden, false);
  }
});

test("the viewer refuses another version, no map, and a path that leads elsewhere", async () => {
  for (const [given, why] of [[{ Version: 1, Street: street }, /older than the map/], [{ Street: null }, /older than the map/], [{ Street: { ...street, Path: "../x" } }, /invalid file path/]]) {
    const page = viewer(given);
    await assert.rejects(page.show(), why);
    assert.ok(!page.requests.some(url => url.includes("pmtiles")));
    assert.equal(page.elements.workspace.hidden, true);
  }
});
