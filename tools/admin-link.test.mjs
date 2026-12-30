import { createHash } from "node:crypto";
// The admin API against the real server and a fake dev-1 gateway: who may run commands,
// what goes over the link, and that invite codes stay out of the log.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway } from "./fake-gateway.mjs";
import { runClient } from "./gateway-link-client.mjs";
import { sleep, startServer, until } from "./admin-test-kit.mjs";

let server, folder, gateway, cookie = "";
const admin = { "X-MeshTrail-Admin": "1" };
const get = (path, headers = {}) => fetch(server.url + path, { headers });
const post = (path, body, headers = {}) => fetch(server.url + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const put = (body, session = cookie) => fetch(server.url + "/api/admin/v1/settings", { method: "PUT", headers: { "Content-Type": "application/json", ...admin, cookie: session }, body: JSON.stringify(body) });
const state = async () => (await get("/api/admin/v1/gateway/state", { ...admin, cookie })).json();
const command = async (name, fields = {}, on = "Barn") =>
  (await post("/api/admin/v1/gateway/commands", { gateway: on, command: name, ...fields }, { ...admin, cookie })).json();

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-admin-test-"));
  server = await startServer({ folder });
  gateway = new FakeGateway({ server: server.url, name: "Barn" });
  gateway.addGroup("Family", "optional", ["Ana", "Bo"]);
  await gateway.connect();
});
after(async () => { await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("nothing works without signing in", async () => {
  const run = { gateway: "Barn", command: "group.create", name: "X", rule: "off" };
  assert.equal((await get("/api/admin/v1/gateway/state", admin)).status, 401);
  assert.equal((await post("/api/admin/v1/gateway/commands", run, admin)).status, 401);
  assert.equal((await post("/api/admin/v1/gateway/commands", run, { ...admin, cookie: "meshtrail_admin=" + "a".repeat(64) })).status, 401);
  assert.equal((await post("/api/admin/v1/gateway/commands", run, { ...admin, Authorization: "Bearer " + server.code })).status, 401);
  assert.equal((await put({ location: null, units: "km" }, "")).status, 401);
  assert.equal((await post("/api/admin/v1/session", { code: "0".repeat(64) }, admin)).status, 401);
  assert.equal((await post("/api/admin/v1/session", { code: server.code })).status, 400, "the admin header is needed");
  assert.equal(gateway.commands.some(c => c.command === "group.create"), false);
});

test("who the Gateways heard: signed-in admins only", async () => {
  gateway.position("Ana", 12.4, -45.6);
  await until(async () => (await (await get("/api/live/v1/positions")).json()).gatewayConnected, "the Gateway");
  for (const path of ["/api/live/v1/network", "/network.html", "/network.js"]) assert.equal((await get(path)).status, 404, path);
  assert.equal((await get("/api/admin/v1/network", admin)).status, 401);
});

test("wrong codes: the device waits, another one does not, and the log has no code or address", async () => {
  const other = await startServer(), wrong = "0123456789abcdef".repeat(4);
  const sign = (code, from) => fetch(other.url + "/api/admin/v1/session", { method: "POST", headers: { ...admin, "Content-Type": "application/json", "X-Forwarded-For": from }, body: JSON.stringify({ code }) });
  try {
    // All at once: none slips past the count.
    const answers = await Promise.all(Array.from({ length: 12 }, () => sign(wrong, "198.51.100.7")));
    assert.deepEqual([401, 429].map(s => answers.filter(a => a.status === s).length), [4, 8]);
    const waits = await sign(other.code, "198.51.100.7"), told = await waits.json();
    assert.deepEqual([waits.status, told.code, waits.headers.get("retry-after"), waits.headers.get("set-cookie")], [429, "too_many_tries", String(told.waitSeconds), null], "also the right code waits");
    assert.ok(told.waitSeconds > 20 && told.waitSeconds <= 30);
    assert.equal((await sign(other.code, "203.0.113.9, 198.51.100.7")).status, 429, "what a device says of itself does not help");
    assert.equal((await fetch(other.url + "/api/admin/v1/operator-notes", { headers: { Authorization: "Bearer " + other.code, "X-Forwarded-For": "198.51.100.7" } })).status, 429, "nor another way in");
    assert.equal((await sign(other.code, "198.51.100.8")).status, 200, "the admin on another device");
    assert.equal(/198\.51\.100|0123456789abcdef/.test(other.output()), false);
  } finally { await other.stop(); }
});

test("signing in gives a cookie scripts and other sites cannot use", async () => {
  const response = await post("/api/admin/v1/session", { code: server.code }, admin);
  assert.equal(response.status, 200);
  const set = response.headers.get("set-cookie");
  assert.match(set, /httponly/i);
  assert.match(set, /samesite=strict/i);
  assert.match(set, /path=\/api\/admin/i);
  cookie = set.split(";")[0];
  assert.equal((await get("/api/admin/v1/gateway/state", { cookie })).status, 400, "the cookie alone is not enough");
});

test("the groups are read after the welcome, without battery or type", async () => {
  assert.equal(gateway.welcome.protocol, "dev-1");
  const now = await until(async () => { const s = await state(); return s.gateways[0].groups && s; }, "the groups");
  assert.deepEqual(now.limits, { groups: 4, members: 6, textBytes: 80, nameBytes: 47 });
  assert.equal(now.gateways[0].runsGroups, true);
  assert.deepEqual(now.gateways[0].groups[0].members.map(m => m.name), ["Barn", "Ana", "Bo"]);
  assert.deepEqual(Object.keys(now.gateways[0].groups[0].members[1]).sort(), ["connected", "lastHeardUtc", "member", "name", "role", "rssi", "signalAtUtc", "snr"]);
  assert.equal(now.gateways[0].groups[0].members[1].rssi, null, "a missing signal is not zero");
});

test("invite: the code reaches the screen and nothing else", async () => {
  const group = [...gateway.groups.values()][0];
  const answer = await command("group.invite", { group: group.id });
  assert.equal(answer.ok, true);
  assert.match(answer.code, /^MESHTRAIL-INVITE-1:[A-Za-z0-9_-]{300,383}$/);
  assert.ok(answer.expiresIn > 170 && answer.expiresIn <= 180);
  const rest = JSON.stringify(await state()) + await (await get("/api/live/v1/texts")).text();
  for (const place of [rest, server.output()]) assert.equal(place.includes("MESHTRAIL-INVITE") || place.includes(answer.code.slice(25, 60)), false);
  const event = gateway.join(group.id, "Cy");
  await until(() => gateway.acks.has(event), "the event's ack");
  const now = await until(async () => { const s = await state(); return s.gateways[0].groups[0].members.length === 4 && s; }, "the new member");
  assert.equal(now.events[0].name, "Cy");
});

test("texts, removing, ending and clearing", async () => {
  const group = [...gateway.groups.values()][0].id;
  assert.equal((await command("group.send", { group, text: "x".repeat(81) })).code, "invalid_text");
  const text = await command("group.send", { group, text: "Smile \u{1F600}" });
  assert.equal(text.ok, true);
  assert.equal(gateway.ran.at(-1).text, "Smile \u{1F600}");
  assert.equal((await command("group.delivery", { group, number: text.number })).ok, true);
  assert.equal((await state()).sent[0].total, 3);
  const bo = gateway.groups.get(group).members.find(m => m.name === "Bo").member;
  assert.equal((await command("group.remove", { group, member: bo })).ok, true);
  assert.equal((await command("group.remove", { group, member: gateway.groups.get(group).members[0].member })).code, "refused");
  assert.equal((await command("group.forget", { group })).code, "refused");
  assert.equal((await command("group.end", { group })).ok, true);
  assert.equal((await command("group.delivery", { group, number: "0" })).ok, true);
  assert.equal((await command("group.forget", { group })).ok, true);
  await until(async () => (await state()).gateways[0].groups.length === 0, "the group to go");
});

test("a restart in the middle never makes a second group or text", async () => {
  gateway.dropResults = 1; // the board makes the group, but the answer is lost
  const running = command("group.create", { name: "Hike", rule: "off" });
  await until(() => gateway.groups.size === 1, "the group on the board");
  await gateway.restart();
  assert.equal((await running).code, "uncertain");
  await until(async () => (await state()).gateways[0].groups.length === 1, "the group in the list");
  assert.equal(gateway.commands.filter(c => c.command === "group.create" && c.name === "Hike").length, 1);

  // The same board, only the link dropped: asked again with the same id and still done once.
  gateway.dropResults = 1;
  const again = command("group.create", { name: "Camp", rule: "off" });
  await until(() => gateway.groups.size === 2, "the second group");
  await gateway.disconnect();
  await gateway.connect();
  assert.equal((await again).ok, true);
  assert.equal(gateway.groups.size, 2);
});

test("a dev-0 gateway still works and gets no commands", async () => {
  const replies = [];
  const old = runClient({ server: server.url, name: "Board C", positions: [{ name: "Dee", lat: 12.3, lon: -45.7 }], holdSeconds: 2, log: line => replies.push(line) });
  const seen = await until(async () => (await state()).gateways.find(g => g.name === "Board C" && g.connected), "the dev-0 gateway");
  assert.equal(seen.runsGroups, false);
  assert.equal((await command("group.list", {}, "Board C")).code, "offline");
  const all = await old;
  assert.equal(all[0].protocol, "dev-0");
  assert.deepEqual(all.map(r => r.type).filter(t => t !== "pong"), ["welcome", "ack"]);
});

test("signal comes from the roster, with its age when the board gives one", async () => {
  const [ana, bo] = gateway.addGroup("Ridge", "optional", ["Ana", "Bo"]).members.slice(1);
  ana.signal = { rssi: -87, snr: 6.5, at: Date.now() - 120000 };
  bo.signal = { rssi: 0, snr: 0 };
  const ridge = [...gateway.groups.values()].at(-1).id;
  gateway.event("member.joined", gateway.groups.get(ridge), ana);
  const members = await until(async () => (await state()).gateways.find(g => g.name === "Barn").groups.find(g => g.group === ridge)?.members, "the roster");
  assert.equal(members[1].rssi, -87);
  assert.equal(members[1].snr, 6.5);
  const age = Date.now() - Date.parse(members[1].signalAtUtc);
  assert.ok(age > 110000 && age < 140000, "age " + age);
  assert.equal(members[2].rssi, null, "zero is not a reading");
});

test("the server's location: kept, only for the admin, never public or logged", async () => {
  const home = { lat: 13.24687, lon: -41.97531 }; // made up, in the sea
  for (const bad of [{ location: { lat: 91, lon: 0 }, units: "km", positionsAdminsOnly: false }, { location: { lat: 1 }, units: "km", positionsAdminsOnly: false }, { location: null, units: "feet", positionsAdminsOnly: false },
    { location: { lat: "1", lon: 2 }, units: "km", positionsAdminsOnly: false }, [], { location: null, units: "km", positionsAdminsOnly: false, more: 1 }, {}, { location: null, units: "km", positionsAdminsOnly: "yes" }])
    assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await put({ location: home, units: "km", positionsAdminsOnly: false })).status, 200);
  gateway.position("Ana", 12.4, -45.6);
  await until(async () => (await state()).positions.length, "the position");
  assert.deepEqual((await state()).settings, { location: home, units: "km", positionsAdminsOnly: false, plainSignIn: true });
  const hidden = async () => {
    for (const path of ["/api/live/v1/positions", "/api/live/v1/texts", "/api/health", "/map.html", "/map.js", "/admin.html", "/admin.js", "/api/admin/v1/gateway/state"]) {
      const text = await (await get(path)).text();
      assert.equal(/13\.246|41\.975/.test(text), false, path);
    }
    assert.equal(/13\.246|41\.975/.test(server.output()), false, "the log");
  };
  await hidden();

  // The same after a restart, which signs everyone out.
  await gateway.disconnect();
  await server.stop();
  server = await startServer({ folder });
  gateway.server = server.url;
  await gateway.connect();
  cookie = (await post("/api/admin/v1/session", { code: server.code }, admin)).headers.get("set-cookie").split(";")[0];
  assert.deepEqual((await state()).settings, { location: home, units: "km", positionsAdminsOnly: false, plainSignIn: true });
  await hidden();
  assert.equal((await put({ location: null, units: "miles", positionsAdminsOnly: false })).status, 200);
  assert.equal((await state()).settings.location, null);
});

test("a restart keeps positions, messages and events; a resent message is stored once", async () => {
  const text = "Back at the barn", sent = (await state()).sent.length, events = (await state()).events.length;
  assert.ok(sent > 0 && events > 0, "something to keep");
  gateway.position("Bo", 12.5, -45.5);
  const group = [...gateway.groups.values()].find(g => g.members.some(m => m.name === "Ana")), ana = group.members.find(m => m.name === "Ana");
  const message = gateway.text(group, ana, text);
  await until(async () => (await state()).texts.some(t => t.text === text), "the message");
  const before = await state();
  await sleep(2500); // positions are written within 2 seconds; the message was written before its ack
  await gateway.disconnect();
  await server.stop();
  assert.deepEqual(server.output().split("\n").filter(line => /-45\.5|Back at the barn/.test(line)), [], "the log"); // not 12.5: a request can take 12.5 ms
  server = await startServer({ folder });
  gateway.server = server.url;
  cookie = (await post("/api/admin/v1/session", { code: server.code }, admin)).headers.get("set-cookie").split(";")[0];
  const after = await state();
  for (const list of ["texts", "events", "positions"]) assert.deepEqual(after[list], before[list], list);
  assert.deepEqual(after.sent.map(s => s.id), before.sent.map(s => s.id));
  assert.equal(after.storage.saving, true);
  await gateway.connect();
  await gateway.again(message);
  assert.equal((await state()).texts.filter(t => t.text === text).length, 1);
});

test("a damaged file is set aside and the server still starts", async () => {
  await gateway.disconnect();
  await server.stop();
  const file = path.join(folder, "live-state.json");
  fs.writeFileSync(file, "{\"Version\":1,");
  server = await startServer({ folder });
  gateway.server = server.url;
  await gateway.connect();
  cookie = (await post("/api/admin/v1/session", { code: server.code }, admin)).headers.get("set-cookie").split(";")[0];
  assert.equal(fs.existsSync(file + ".unreadable"), true);
  assert.deepEqual((await state()).positions, []);
});

test("only admins see positions when the admin says so, and messages always need the sign-in", async () => {
  const open = async () => (await get("/api/live/v1/positions")).json(), group = [...gateway.groups.values()][0];
  await gateway.disconnect();
  gateway.positionGroups = true;
  await gateway.connect();
  await until(async () => (await state()).gateways[0]?.groups?.length, "the groups");
  assert.equal((await put({ readOnlyMap: { group: group.id, on: true } })).status, 200);
  if (!group.members.some(m => m.name === "Ana")) gateway.join(group.id, "Ana");
  await until(async () => (await state()).gateways[0].groups[0].members?.some(m => m.name === "Ana"), "Ana in the group");
  gateway.positionIn(group, "Ana", 12.4, -45.6);
  await until(async () => (await open()).people.length, "the position");
  assert.equal((await open()).positionsHidden, false);
  assert.equal((await put({ location: null, units: "miles", positionsAdminsOnly: true })).status, 200);
  const hidden = await open();
  assert.deepEqual([hidden.positionsHidden, hidden.people], [true, []]);
  assert.equal((await get("/api/admin/v1/positions", admin)).status, 401);
  assert.equal((await (await get("/api/admin/v1/positions", { ...admin, cookie })).json()).people[0].name, "Ana");
  assert.equal((await put({ location: null, units: "miles", positionsAdminsOnly: false })).status, 200);
  assert.equal((await open()).people.length, 1);
  assert.equal((await get("/api/live/v1/texts")).status, 404);
});

test("damaged settings hide positions until the admin saves again", async () => {
  await gateway.disconnect();
  await server.stop();
  fs.writeFileSync(path.join(folder, "settings.json"), "");
  server = await startServer({ folder });
  gateway.server = server.url;
  await gateway.connect();
  cookie = (await post("/api/admin/v1/session", { code: server.code }, admin)).headers.get("set-cookie").split(";")[0];
  assert.equal((await (await get("/api/live/v1/positions")).json()).positionsHidden, true);
  assert.equal((await state()).storage.settingsLost, true);
  assert.equal((await put({ positionsAdminsOnly: false })).status, 200);
  assert.equal((await state()).storage.settingsLost, false);
  assert.equal((await put({ units: "km" })).status, 200);
  assert.deepEqual((await state()).settings, { location: null, units: "km", positionsAdminsOnly: false, plainSignIn: true }, "what is left out stays");
});

test("which groups the read-only map shows", async () => {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), "trail-groups-test-"));
  let other = await startServer({ folder: kept }); // a first install, with a board that already has a group
  const board = new FakeGateway({ server: other.url, name: "Barn" });
  const session = async () => (await fetch(other.url + "/api/admin/v1/session", { method: "POST", headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ code: other.code }) })).headers.get("set-cookie").split(";")[0];
  try {
    let signed = { ...admin, cookie: await session() };
    const read = async p => (await fetch(other.url + p, { headers: signed })).json();
    const groups = async () => (await read("/api/admin/v1/gateway/state")).gateways[0]?.groups ?? [];
    const seen = async () => (await (await fetch(other.url + "/api/live/v1/positions")).json()).people.map(p => [p.name, p.lat]).sort();
    const set = body => fetch(other.url + "/api/admin/v1/settings", { method: "PUT", headers: { ...signed, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const home = board.addGroup("Home", "optional", ["Ana", "Bo"]);
    await board.connect();
    board.position("Ana", 1, 1);
    await until(async () => (await read("/api/admin/v1/positions")).people.length === 1, "an older board: the admin sees everyone");
    assert.deepEqual(await seen(), [], "but a position without a group is not on the open map");
    await until(async () => (await groups())[0]?.readOnlyMap === true, "a group from before stays on the read-only map");
    await board.disconnect();
    board.positionGroups = true;
    await board.connect();
    assert.deepEqual(await seen(), [], "its positions without a group went");
    const crew = board.addGroup("Crew", "optional", ["Ana", "Cy"]);
    board.event("roster.changed", crew);
    await until(async () => (await groups()).length === 2, "the new group");
    assert.deepEqual((await groups()).map(g => [g.mark, g.readOnlyMap]), [[0, true], [1, false]], "a new group is off, with its own mark");
    board.positionIn(home, "Ana", 2, 2, 60);
    board.positionIn(crew, "Ana", 3, 3, 5);
    board.positionIn(crew, "Cy", 4, 4, 5);
    await until(async () => (await read("/api/admin/v1/positions")).people.length === 3, "three positions for the admin");
    assert.deepEqual(await seen(), [["Ana", 2]], "only what was shared in Home");
    const text = await (await fetch(other.url + "/api/live/v1/positions")).text();
    assert.equal(text.includes("Crew") || text.includes(crew.id) || text.includes(home.id), false, "nothing about groups");
    for (const bad of [{ readOnlyMap: { group: crew.id } }, { readOnlyMap: { group: "x", on: true } }, { readOnlyMap: { group: crew.id, on: "yes" } }]) assert.equal((await set(bad)).status, 400);
    assert.equal((await set({ readOnlyMap: { group: crew.id, on: true } })).status, 200);
    assert.deepEqual(await seen(), [["Ana", 3], ["Cy", 4]], "one position per person, the newest");
    assert.equal((await set({ positionsAdminsOnly: true })).status, 200);
    assert.deepEqual(await seen(), [], "never wider than the Settings tab");
    assert.equal((await set({ positionsAdminsOnly: false })).status, 200);
    board.gone(crew, "Ana");
    await until(async () => JSON.stringify(await seen()) === JSON.stringify([["Ana", 2], ["Cy", 4]]), "stopped in one group");
    crew.members = crew.members.filter(m => m.name !== "Cy");
    board.event("member.left", crew);
    await until(async () => (await seen()).length === 1, "gone after leaving");
    home.state = "ended";
    board.event("group.ended", home);
    await until(async () => (await seen()).length === 0, "gone when the group ends");
    // Without its settings file the server does not open every group again.
    board.positionIn(crew, "Ana", 6, 6, 0);
    await until(async () => (await seen()).length === 1, "Crew is on");
    await sleep(2500);
    await board.disconnect();
    await other.stop();
    fs.rmSync(path.join(kept, "settings.json"));
    other = await startServer({ folder: kept });
    board.server = other.url;
    await board.connect();
    signed = { ...admin, cookie: await session() };
    await until(async () => (await groups()).length === 2, "the groups again");
    assert.equal((await groups()).some(g => g.readOnlyMap), false);
    assert.equal((await read("/api/admin/v1/positions")).people.length, 1, "the admin still sees it");
    assert.deepEqual(await seen(), []);
  } finally { await board.disconnect(); await other.stop(); fs.rmSync(kept, { recursive: true, force: true }); }
});

test("the last backup and its age reach the admin", async () => {
  assert.equal((await state()).storage.lastBackupUtc, null);
  fs.writeFileSync(path.join(folder, "last-backup"), "");
  assert.ok(Math.abs(Date.now() - Date.parse((await state()).storage.lastBackupUtc)) < 60000);
});

test("a code of four groups, typed in any way, on a server that keeps only what is worked out from it", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-code-test-"));
  fs.writeFileSync(path.join(folder, "admin-token"), createHash("sha256").update("meshtrail-admin-code-v1:0123456789ABCDEFGHJK").digest("hex"));
  const other = await startServer({ folder });
  try {
    const signIn = async code => (await fetch(other.url + "/api/admin/v1/session", { method: "POST", headers: { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" }, body: JSON.stringify({ code }) })).status;
    for (const code of ["01234-56789-ABCDE-FGHJK", " o1234 56789 abcde fghjk"]) assert.equal(await signIn(code), 200, code);
    for (const code of ["01234-56789-ABCDE-FGHJM", "01234-56789"]) assert.equal(await signIn(code), 401, code);
  } finally { await other.stop(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("signing out ends the session", async () => {
  await fetch(server.url + "/api/admin/v1/session", { method: "DELETE", headers: { ...admin, cookie } });
  assert.equal((await get("/api/admin/v1/gateway/state", { ...admin, cookie })).status, 401);
  assert.equal(server.output().includes(server.code), false);
});

test("without an admin code set up, the screen's API is off", async () => {
  const closed = await startServer({ admin: false });
  try {
    for (const [path, method] of [["session", "POST"], ["gateway/state", "GET"], ["gateway/commands", "POST"]])
      assert.equal((await fetch(closed.url + "/api/admin/v1/" + path, { method, headers: admin })).status, 503);
  } finally { await closed.stop(); }
});
