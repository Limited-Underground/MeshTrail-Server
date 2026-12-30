// The offline maps: downloaded by the server from the map services (made up here), and managed on Server > Map.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { gunzipSync } from "node:zlib";
import { driver, findBrowser, openPage, sleep, startServer, until } from "./admin-test-kit.mjs";
import { PLACE, mapServices, pack, picture, reader, streetMap, streetTile, tilesIn } from "./map-fixture.mjs";

const folders = [];
let services;
before(async () => { services = await mapServices(); });
after(async () => { await services.stop(); for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const newFolder = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-maps-test-")); folders.push(folder); return folder; };

async function serverWithMaps(folder = newFolder()) {
  const server = await startServer({ folder, maps: services.maps });
  const signedIn = await fetch(server.url + "/api/admin/v1/session", { method: "POST", headers: { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" }, body: JSON.stringify({ code: server.code }) });
  const cookie = signedIn.headers.get("set-cookie").split(";")[0], headers = { cookie, "X-MeshTrail-Admin": "1" };
  const ask = async (what, body) => {
    const response = await fetch(server.url + "/api/admin/v1/maps" + what, body === undefined ? { headers } : { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  const over = () => until(async () => { const s = await ask(""); return s.work?.endedUtc && s; }, "the download to end");
  const send = async (name, bytes) => (await fetch(server.url + "/api/admin/v1/maps/file", { method: "POST", headers: { ...headers, "X-Map-Name": encodeURIComponent(name) }, body: bytes })).json();
  const open = what => fetch(server.url + "/api/maps/v1/" + what);
  const file = async layer => Buffer.from(await (await open("files/" + layer.Path)).arrayBuffer());
  return { ...server, folder, ask, over, send, open, file, left: () => fs.readdirSync(path.join(folder, "maps")).filter(f => f.endsWith(".part")) };
}
const WISH = { id: null, name: "Example land", lat: 12.4, lon: -45.5, km: 4, streets: true, zoom: 13 };

test("a download holds every tile of its area, and only those", async () => {
  const s = await serverWithMaps();
  try {
    assert.equal((await s.open("manifest")).status, 404);
    const { size } = await s.ask("/size", WISH);
    assert.equal(size.street.date, "2026-12-28", "the newest build of the version that the style is for");
    assert.equal(size.enough, true);
    assert.equal((await s.ask("")).areas.length, 0, "asking for the size keeps nothing");
    assert.deepEqual(await s.ask("/get", WISH), { status: 200, ok: true, code: null });
    const now = await s.over(), [area] = now.areas;
    assert.equal(now.work.stage, "done");
    assert.equal(area.name, "Example land");
    assert.equal(area.used, true);
    assert.ok(area.box.west < -45.53 && area.box.east > -45.47 && area.box.south < 12.37 && area.box.north > 12.43);
    assert.ok(Math.abs((area.box.west + area.box.east) / 2 + 45.5) > 1e-6, "the middle is not the place itself");
    assert.equal(area.street.bytes > 0 && area.satellite.maxZoom === 13, true);

    const manifest = await (await s.open("manifest")).json();
    assert.ok(!JSON.stringify(manifest).includes("Example"), "the open page does not get the name");
    const streets = await s.file(manifest.Street), pictures = await s.file(manifest.Satellite);
    const here = tilesIn(area.box, 14), known = new Set(here.map(t => t.id));
    for (const [bytes, zoom, expected] of [[streets, 14, t => gunzipSync(streetTile(t))], [pictures, 13, picture]]) {
      const map = reader(bytes);
      for (const t of here.filter(x => x.z <= zoom)) assert.deepEqual(Buffer.from((await map.getZxy(t.z, t.x, t.y)).data), Buffer.from(expected(t)), `${t.z}/${t.x}/${t.y}`);
      for (const t of tilesIn(area.box, zoom, 1).filter(x => !known.has(x.id))) assert.equal(await map.getZxy(t.z, t.x, t.y), undefined, "beside the area");
    }
    assert.ok((await reader(streets).getMetadata()).vector_layers.length === 4);
    assert.equal(new Set(services.asked.filter(u => u.startsWith("/tile/13/"))).size, here.filter(t => t.z === 13).length);
    const part = await fetch(s.url + "/api/maps/v1/files/" + manifest.Street.Path, { headers: { Range: "bytes=0-6" } });
    assert.equal(part.status + await part.text(), "206PMTiles");
    assert.ok(!s.output().includes("12.4") && !s.output().includes("Example land"), "the log does not say which area");
    assert.deepEqual(s.left(), []);
  } finally { await s.stop(); }
});

test("only a signed-in admin sees or changes the maps, and only the map in use is open", async () => {
  const s = await serverWithMaps();
  try {
    for (const [what, method] of [["", "GET"], ["/get", "POST"], ["/size", "POST"], ["/use", "POST"], ["/remove", "POST"], ["/file", "POST"], ["/cancel", "POST"]])
      assert.equal((await fetch(s.url + "/api/admin/v1/maps" + what, { method, headers: { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined })).status, 401, what);
    assert.equal((await s.open("parts/style.json")).status, 200);
    for (const bad of ["parts/..%2Fappsettings.json", "parts/%2e%2e/appsettings.json", "parts/none", "files/..%2F..%2Fmaps.json/x", "files/000000000000/maps.json"]) assert.equal((await s.open(bad)).status, 404, bad);
    assert.equal((await s.send("First", streetMap(PLACE, 8))).code, null);
    const first = (await (await s.open("manifest")).json()).Street;
    assert.equal((await s.send("Second", streetMap(PLACE, 8))).code, null);
    assert.equal((await s.open("files/" + first.Path)).status, 404);
    const all = (await s.ask("")).areas, id = all.find(a => a.name === "First").id;
    assert.equal((await s.ask("/use", { id })).code, null);
    assert.equal((await s.open("files/" + first.Path)).status, 200);
    assert.equal((await s.ask("/use", { id: "000000000000" })).code, "not_found");
    assert.equal((await s.ask("/name", { id, name: " " })).status, 400);
    assert.equal((await s.ask("/name", { id, name: "Creek" })).code, null);
    assert.equal((await s.ask("/remove", { id, onlyPictures: false })).code, null);
    assert.deepEqual((await s.ask("")).areas.map(a => a.name + a.used), ["Secondtrue"]);
  } finally { await s.stop(); }
});

test("what goes wrong is told, and leaves nothing half done", async () => {
  const s = await serverWithMaps();
  try {
    const failed = async (wish = WISH) => { assert.equal((await s.ask("/get", wish)).code, null); const now = await s.over(); assert.equal(now.work.stage, "failed"); assert.deepEqual(s.left(), []); return now.work.code; };
    services.now.broken = 503;
    assert.equal((await s.ask("/size", WISH)).code, "no_internet");
    assert.equal(await failed(), "no_internet");
    services.now.broken = 0;
    services.now.builds = [{ key: "20261229.pmtiles", version: "5.0.0" }];
    assert.equal((await s.ask("/size", WISH)).code, "source_changed");
    services.now.builds = null;
    assert.equal((await s.ask("/size", { ...WISH, lat: 75, km: 200, zoom: 0 })).code, "too_large");
    assert.equal((await s.ask("/size", { ...WISH, km: 60, zoom: 16 })).size.noPictures, "too_large");
    assert.equal((await s.ask("/size", { ...WISH, lat: -40 })).code, "nothing_there");
    for (const bad of [{ lat: 95 }, { km: 0 }, { zoom: 17 }, { streets: false }, { name: "" }]) assert.equal((await s.ask("/get", { ...WISH, ...bad })).status, 400, JSON.stringify(bad));
    services.now.pictures = false;
    const { size } = await s.ask("/size", WISH);
    assert.equal(size.noPictures, "no_pictures");
    assert.ok(size.street.bytes > 0);
    services.now.pictures = true;

    // The pictures' service fails between the size and the download: the streets are kept.
    services.now.pictures = false;
    assert.equal(await failed(), "no_pictures");
    services.now.pictures = true;
    const streetsOnly = (await s.ask("")).areas;
    assert.deepEqual(streetsOnly.map(a => a.satellite), [null]);
    await s.ask("/remove", { id: streetsOnly[0].id, onlyPictures: false });

    // The internet goes away for a moment, and some pictures do not exist.
    services.now.hole = 13;
    services.now.slow = 30;
    assert.equal((await s.ask("/get", WISH)).code, null);
    await until(async () => (await s.ask("")).work.stage === "pictures", "the pictures to start");
    services.now.broken = 503;
    await sleep(60);
    services.now.broken = 0;
    const whole = await s.over();
    assert.deepEqual([whole.work.stage, whole.work.code], ["done", "some_missing"]);
    await s.ask("/remove", { id: whole.areas[0].id, onlyPictures: false });
    Object.assign(services.now, { hole: 0, slow: 0 });

    // Cancelled while the pictures come: the streets that are already here stay.
    services.now.slow = 60;
    assert.equal((await s.ask("/get", { ...WISH, zoom: 15 })).code, null);
    assert.equal((await s.ask("/get", WISH)).code, "busy");
    await until(async () => (await s.ask("")).work.stage === "pictures", "the pictures to start");
    await s.ask("/cancel", {});
    const now = await s.over();
    assert.equal(now.work.stage, "cancelled");
    assert.equal(now.areas.length, 1);
    assert.equal(now.areas[0].satellite, null);
    assert.deepEqual(s.left(), []);
    await s.ask("/dismiss", {});
    assert.equal((await s.ask("")).work, null);
    services.now.slow = 0;

    // A later update that fails keeps what was there.
    services.now.broken = 503;
    const before = (await (await s.open("manifest")).json()).Street.Path;
    assert.equal(await failed({ ...WISH, id: now.areas[0].id }), "no_internet");
    services.now.broken = 0;
    assert.equal((await (await s.open("manifest")).json()).Street.Path, before);
    assert.equal((await s.ask("/get", { ...WISH, id: now.areas[0].id, streets: false })).code, null);
    assert.equal((await s.over()).areas[0].satellite.maxZoom, 13);
  } finally { Object.assign(services.now, { hole: 0, broken: 0, slow: 0, pictures: true, builds: null }); await s.stop(); }
});

test("a file from the admin's device is checked before it is used", async () => {
  const s = await serverWithMaps();
  try {
    const good = streetMap(PLACE, 8), told = async (bytes, name = "Secret ranch") => (await s.send(name, bytes)).code;
    assert.equal(await told(Buffer.from("<html>not a map</html>")), "not_a_map");
    assert.equal(await told(good.subarray(0, good.length - 50)), "not_a_map");
    assert.equal(await told(streetMap(PLACE, 4, 0, { about: JSON.stringify({ vector_layers: [{ id: "transport" }] }) })), "other_map");
    const pictures = box => pack(tilesIn(box, 8).map(t => ({ id: t.id, body: picture(t) })), { about: "{}", kind: 2, packing: 1, maxZoom: 8, box });
    assert.notEqual(await told(pictures(PLACE)), null, "pictures need a map to go with");
    assert.equal((await s.ask("")).areas.length, 0);
    assert.equal(await told(good), null);
    assert.equal(await told(pictures({ west: 10, south: 10, east: 11, north: 11 })), "other_place");
    assert.equal(await told(pictures(PLACE)), null);
    assert.ok(!/Secret/.test(s.output()), "the log does not say the name");
    const [area, ...more] = (await s.ask("")).areas;
    assert.equal(more.length, 0);
    assert.equal(area.satellite.maxZoom, 8);
    assert.deepEqual(s.left(), []);
  } finally { await s.stop(); }
});

test("maps outlive a restart, a damaged one is not offered, and an earlier version's map is taken over", async () => {
  const folder = newFolder(), root = path.join(folder, "maps"), old = path.join(root, "packages", "area-20261201");
  fs.mkdirSync(path.join(old, "content", "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ Active: "area-20261201" }));
  fs.writeFileSync(path.join(old, "manifest.json"), JSON.stringify({ Version: 1, DataDate: "2026-12-01", Region: { Id: "example-area" }, Files: [{ Kind: "style", Path: "style.json" }, { Kind: "pmtiles", Path: "data/area.pmtiles" }] }));
  fs.writeFileSync(path.join(old, "content", "data", "area.pmtiles"), streetMap(PLACE, 8));
  let s = await serverWithMaps(folder);
  try {
    const [area] = (await s.ask("")).areas;
    assert.equal(area.name + area.used + area.street.date, "example-areatrue2026-12-01");
    assert.equal((await s.send("Newer", streetMap(PLACE, 8))).code, null);
    await s.stop();
    s = await serverWithMaps(folder);
    const two = (await s.ask("")).areas;
    assert.deepEqual(two.map(a => a.name), ["example-area", "Newer"], "not taken over twice");
    assert.ok(fs.existsSync(old), "the earlier version still has its map");
    assert.equal((await s.ask("/remove", { id: area.id, onlyPictures: false })).code, null);
    assert.ok(!fs.existsSync(old));
    await s.stop();
    const kept = path.join(root, "areas", two[1].id);
    for (const damaged of ["not json", null]) { // a damaged list, then none at all, and each time another start after it
      if (damaged) fs.writeFileSync(path.join(root, "maps.json"), damaged); else fs.rmSync(path.join(root, "maps.json"));
      for (let start = 0; start < 2; start++) {
        s = await serverWithMaps(folder);
        assert.deepEqual((await s.ask("")).areas.map(a => a.id + a.name + a.used), [two[1].id + "Maptrue"]);
        await s.stop();
      }
    }
    fs.truncateSync(path.join(kept, fs.readdirSync(kept)[0]), 200);
    s = await serverWithMaps(folder);
    assert.equal((await s.ask("")).areas.length, 0);
    assert.equal((await s.open("manifest")).status, 404);
  } finally { await s.stop(); }
});

test("Server > Map: download, watch, choose, and see it on the map page", { skip: !findBrowser() && "no browser here" }, async () => {
  const s = await serverWithMaps();
  let page = await openPage(s.url + "/admin.html");
  const { signIn, press, pick, click, shows, type, text } = driver(() => page);
  try {
    await signIn(s.code);
    await page.run("showTab('settings'); document.getElementById('set-map').click()");
    await shows("map-list", "There is no map on the server yet");
    await press("Download a map");
    await press("Check the size");
    await shows("get-note", "Check the coordinates");
    await type("get-lat", "12.4, -45.5");
    await page.run("document.getElementById('get-lat').dispatchEvent(new Event('change'))");
    assert.equal(await page.run("document.getElementById('get-lon').value"), "-45.5");
    await press("Check the size");
    await shows("get-note", "Give the map a name");
    await type("get-name", "Example land");
    await pick("get-far", "5 miles each way");
    await click("get-pictures");
    await pick("get-detail", "Coarse, about 26 ft a dot");
    await press("Check the size");
    await shows("get-size", "Satellite");
    await pick("get-far", "10 miles each way");
    assert.equal(await text("get-size"), "", "another choice needs another look at the size");
    await pick("get-far", "5 miles each way");
    await press("Check the size");
    await shows("get-size", "Satellite");
    Object.assign(services.now, { slow: 150, hole: 14 });
    await press("Download");
    await shows("map-work", "Downloading satellite pictures");
    assert.equal(await page.run("document.getElementById('map-get').disabled"), true);
    services.now.slow = 0;
    await shows("map-work", "is ready");
    await press("OK");
    await shows("map-list", "Example land");
    await shows("map-list", "In use");
    const id = (await s.ask("")).areas[0].id;
    await pick("map-first", "Satellite");
    await until(async () => (await s.ask("")).first === "satellite", "the first look to be saved");

    const map = await openPage(s.url + "/map.html");
    try {
      const picturesShown = "map?.getLayer?.('satellite') && map.getLayoutProperty('satellite', 'visibility') === 'visible' && map.getLayoutProperty('water', 'visibility') === 'none'";
      await map.see(picturesShown).catch(async e => { throw new Error(e.message + "; the page says: " + await map.run("document.getElementById('status').textContent")); });
      await map.see("map.areTilesLoaded()").catch(async e => { throw new Error(e.message + JSON.stringify(await map.run("[document.getElementById('status').textContent, map.isStyleLoaded(), map.getZoom(), Object.keys(map.style.sourceCaches).map(k => [k, map.style.sourceCaches[k].loaded(), Object.values(map.style.sourceCaches[k]._tiles).map(t => t.tileID.canonical.z + t.state)])]"))); });
      assert.equal(await map.run("document.getElementById('status').textContent"), "Map ready.");
      assert.ok(!(await map.run("document.body.innerText")).includes("Example land"));
      // Close by, where every second sharp picture is missing: a coarser one is there, and the page does not call it a fault.
      await map.run("map.jumpTo({ center: [-45.5, 12.4], zoom: 15 }); null");
      const states = "Object.values(map.style.sourceCaches.satellite._tiles).map(t => t.tileID.canonical.z + t.state)";
      await map.see(`(s => s.includes('14loaded') && s.includes('14errored') && s.includes('13loaded') && !s.some(x => x.includes('loading')))(${states})`, "coarser pictures in the holes");
      assert.equal(await map.run("document.getElementById('status').textContent"), "Map ready.");
      await map.run("[...document.querySelectorAll('.look button')].find(b => b.textContent === 'Map').click()");
      assert.equal(await map.run("map.getLayoutProperty('satellite', 'visibility') + map.getLayoutProperty('water', 'visibility')"), "nonevisible");
      await map.run("location.reload()");
      await map.see("map?.loaded?.() && map.getLayoutProperty('satellite', 'visibility') === 'none'", "this device's own choice after a reload");
      await map.run("globalThis.before = true; location.hash = '#kiosk'; location.reload()");
      await map.see("!globalThis.before && " + picturesShown, "the server's own screen follows the admin");
      await map.run("globalThis.before = true; location.hash = ''; watchMap()");
      await sleep(300);
      assert.equal(await map.run("globalThis.before"), true, "the same map is not loaded again");
      assert.equal((await s.ask("/remove", { id, onlyPictures: true })).code, null);
      await map.run("watchMap()").catch(() => {});
      await map.see("!globalThis.before && map?.loaded?.() && !map.getLayer('satellite') && !document.querySelector('.look')", "the page to change over");
      assert.deepEqual(map.errors, []);
    } finally { await map.close(); }

    await page.run("readMaps()");
    await shows("map-list", "No satellite pictures");
    // The live map leads here, and the version is under About.
    const shut = "document.getElementById('get-dialog').close()";
    await page.run("showTab('live')");
    await pick("map-tools", "Add satellite pictures");
    await shows("get-title", "Satellite pictures for Example land");
    assert.equal(await page.run("document.getElementById('panel-map').hidden || document.getElementById('settings').hidden"), false);
    await page.run(shut + "; byKey(document, 'map-pictures-" + id + "').click()");
    await shows("get-title", "Satellite pictures for Example land");
    await page.run(shut + "; byKey(document, 'map-new-" + id + "').click()");
    await shows("get-title", "Newest version of Example land");
    await page.run(shut);
    const { version, status } = JSON.parse(fs.readFileSync(new URL("../server/TrailServer.Api/wwwroot/version.json", import.meta.url)));
    const named = version + (status === "release" ? "" : "-" + status);
    assert.deepEqual(await page.run("state.version"), { number: named, build: null }, "the server reads the one place that holds it");
    await shows("version", "Version " + named + ", build not known");
    await shows("health", named);
    assert.deepEqual(await page.run("[[{ number: '1.2.3-test', build: '01234567' }, true], [{ number: '1.2.3', build: '01234567' }, true], [{ number: null }, true], [undefined, true]].map(([v, long]) => versionText(v, long))"),
      ["Version 1.2.3-test (01234567)", "Version 1.2.3 (01234567)", "Version not known.", "Version not known."]);
    await pick("map-more-" + id, "Rename");
    await type("map-name", "Creek <b>");
    await press("Save");
    await shows("map-list", "Creek <b>");
    await pick("map-more-" + id, "Remove this map");
    await shows("confirm-body", "the map pages will be empty");
    await press("Remove");
    await shows("map-list", "There is no map on the server yet");
    await page.run("showSignIn()");
    assert.equal(await text("map-list"), "");
    assert.deepEqual(page.errors, []);
  } finally { Object.assign(services.now, { slow: 0, hole: 0 }); await page.close(); await s.stop(); }
});
