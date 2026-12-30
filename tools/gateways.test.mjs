// The Gateways page: names, reconnecting, switching off, letting new ones in, and what stays over a restart.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { driver, findBrowser, openPage, sleep, startServer, until } from "./admin-test-kit.mjs";
import { FakeGateway } from "./fake-gateway.mjs";

const folders = [];
after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const newFolder = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-gateways-test-")); folders.push(folder); return folder; };

async function server(folder = newFolder()) {
  const api = await startServer({ folder }), json = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };
  const session = await fetch(api.url + "/api/admin/v1/session", { method: "POST", headers: json, body: JSON.stringify({ code: api.code }) });
  const headers = { ...json, cookie: session.headers.get("set-cookie").split(";")[0] };
  const state = async () => (await fetch(api.url + "/api/admin/v1/gateway/state", { headers })).json();
  const ask = async (what, body) => { const r = await fetch(api.url + "/api/admin/v1/gateway/" + what, { method: "POST", headers, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  const one = async name => (await state()).gateways.find(g => g.name === name);
  return { ...api, folder, state, ask, one };
}
// Says hello and gives the server's first answer, and whether the link was closed after it.
async function hello(url, name, more = {}) {
  const socket = new WebSocket(url.replace("http", "ws") + "/api/gateway/link");
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const answer = new Promise(resolve => { socket.onmessage = e => resolve(JSON.parse(e.data)); }), closed = new Promise(resolve => { socket.onclose = () => resolve(true); });
  socket.send(JSON.stringify({ type: "hello", gateway: name, firmware: "x", ...more }));
  return { socket, answer: await answer, closed };
}
const OK = { status: 200, ok: true, code: null };

test("a name, a note and the history stay over a restart, and the open pages do not get them", async () => {
  const folder = newFolder();
  let s = await server(folder), barn = new FakeGateway({ server: s.url, name: "gateway-1" });
  try {
    await barn.connect();
    await until(async () => (await s.one("gateway-1"))?.connected, "the Gateway");
    assert.deepEqual(await s.ask("name", { name: "gateway-1", label: " Barn roof ", note: "Under the vane" }), OK);
    const g = await s.one("gateway-1");
    assert.deepEqual([g.title, g.note, g.off, g.history.map(h => h.kind)], ["Barn roof", "Under the vane", false, ["connected"]]);
    assert.ok(Date.parse(g.connectedSinceUtc));
    assert.equal((await s.ask("name", { name: "gateway-1", label: "x".repeat(41), note: "" })).status, 400);
    assert.equal((await s.ask("name", { name: "nobody", label: "A", note: "" })).code, "not_found");
    const open = await (await fetch(s.url + "/api/live/v1/positions")).text();
    assert.ok(open.includes("gatewayConnected") && !open.includes("gateway-1") && !open.includes("Barn roof") && !open.includes("vane"));
    await barn.restart();
    await until(async () => (await s.one("gateway-1")).history[0].kind === "restarted", "the restart of the board in the history");
    await barn.disconnect();
    await until(() => JSON.parse(fs.readFileSync(path.join(folder, "gateways.json"))).Values.Gateways[0].History.length === 4, "the history to be written");
    assert.ok(!s.output().includes("Barn roof") && !s.output().includes("vane"), "not in the log");
    await s.stop();
    s = await server(folder);
    const again = await s.one("gateway-1");
    assert.deepEqual([again.title, again.note, again.connected, again.connectedSinceUtc], ["Barn roof", "Under the vane", false, null]);
    assert.deepEqual(again.history.map(h => h.kind).slice(0, 4), ["lost", "restarted", "lost", "connected"]);
  } finally { await barn.disconnect(); await s.stop(); }
});

test("reconnecting drops the link once, and the Gateway may come back at once", async () => {
  const s = await server();
  try {
    assert.equal((await s.ask("reconnect", { name: "gateway-1" })).code, "offline");
    const first = await hello(s.url, "gateway-1");
    assert.equal(first.answer.type, "welcome");
    assert.deepEqual(await s.ask("reconnect", { name: "gateway-1" }), OK);
    await first.closed;
    await until(async () => !(await s.one("gateway-1")).connected, "the link to go");
    const second = await hello(s.url, "gateway-1");
    assert.equal(second.answer.type, "welcome");
    assert.deepEqual((await s.one("gateway-1")).history.map(h => h.kind), ["connected", "reconnect", "connected"]);
    second.socket.close();
  } finally { await s.stop(); }
});

test("one that is switched off stays out, also after a restart, until it is switched on", async () => {
  const folder = newFolder();
  let s = await server(folder);
  try {
    const link = await hello(s.url, "gateway-1"), other = await hello(s.url, "gateway-2");
    assert.deepEqual(await s.ask("allow", { name: "gateway-1", on: false }), OK);
    await link.closed;
    assert.equal((await s.one("gateway-2")).connected, true, "the other one stays");
    const refused = await hello(s.url, "gateway-1");
    assert.deepEqual([refused.answer.type, refused.answer.code], ["error", "not_allowed"]);
    await refused.closed;
    // A link that is in already cannot take its name either.
    other.socket.send(JSON.stringify({ type: "hello", gateway: "gateway-1" }));
    await other.closed;
    await s.stop();
    s = await server(folder);
    assert.equal((await hello(s.url, "gateway-1")).answer.code, "not_allowed");
    const g = await s.one("gateway-1");
    assert.deepEqual([g.off, g.connected, g.history[0].kind], [true, false, "off"]);
    assert.deepEqual(await s.ask("allow", { name: "gateway-1", on: true }), OK);
    const back = await hello(s.url, "gateway-1");
    assert.equal(back.answer.type, "welcome");
    back.socket.close();
  } finally { await s.stop(); }
});

test("with 'Ask me first' a new Gateway waits, known ones do not, and removing one makes it new again", async () => {
  const s = await server();
  try {
    const known = await hello(s.url, "gateway-1");
    assert.deepEqual(await s.ask("ask-first", { on: true }), OK);
    const fresh = await hello(s.url, "gateway-2");
    assert.equal(fresh.answer.code, "not_allowed");
    let now = await s.state();
    assert.deepEqual([now.gatewaysAskFirst, now.gatewaysAsking.map(a => a.name), now.gateways.map(g => g.name)], [true, ["gateway-2"], ["gateway-1"]]);
    assert.deepEqual(await s.ask("allow", { name: "gateway-2", on: true }), OK);
    const second = await hello(s.url, "gateway-2");
    assert.equal(second.answer.type, "welcome");
    assert.equal((await s.ask("name", { name: "gateway-2", label: "GATEWAY-1", note: "" })).code, "name_taken");
    assert.equal((await s.ask("remove", { name: "gateway-2" })).code, "connected");
    second.socket.close();
    await until(async () => !(await s.one("gateway-2")).connected, "the link to go");
    assert.deepEqual(await s.ask("remove", { name: "gateway-2" }), OK);
    assert.equal(await s.one("gateway-2"), undefined);
    assert.equal((await hello(s.url, "gateway-2")).answer.code, "not_allowed", "it is new again");
    assert.deepEqual(await s.ask("ask-first", { on: false }), OK);
    now = await s.state();
    assert.equal(now.gatewaysAsking.length, 0);
    assert.equal((await hello(s.url, "gateway-3")).answer.type, "welcome");
    known.socket.close();
  } finally { await s.stop(); }
});

test("a removed one does not come back with the positions it sent", async () => {
  const folder = newFolder();
  let s = await server(folder);
  const barn = new FakeGateway({ server: s.url, name: "gateway-1", positionGroups: true }), group = barn.addGroup("Trail crew", "optional", ["Ana"]);
  try {
    await barn.connect();
    barn.positionIn(group, "Ana", 12.4, -45.5);
    await until(async () => (await s.state()).positions.length === 1, "the position");
    await until(() => fs.existsSync(path.join(folder, "live-state.json")) && fs.readFileSync(path.join(folder, "live-state.json"), "utf8").includes("12.4"), "the position to be written");
    await barn.disconnect();
    await until(async () => !(await s.one("gateway-1")).connected, "the link to go");
    assert.deepEqual(await s.ask("ask-first", { on: true }), OK);
    assert.deepEqual(await s.ask("remove", { name: "gateway-1" }), OK);
    await s.stop();
    s = await server(folder);
    assert.equal((await s.state()).positions.length, 1, "the position stays");
    assert.equal(await s.one("gateway-1"), undefined);
    assert.equal((await hello(s.url, "gateway-1")).answer.code, "not_allowed");
    // A server from before the list: its Gateway is known at once.
    await s.stop();
    fs.rmSync(path.join(folder, "gateways.json"));
    s = await server(folder);
    assert.equal((await s.one("gateway-1")).connected, false);
  } finally { await barn.disconnect(); await s.stop(); }
});

test("only a signed-in admin can do any of it, and a damaged list is told", async () => {
  const folder = newFolder();
  fs.writeFileSync(path.join(folder, "gateways.json"), "{");
  const s = await server(folder);
  try {
    for (const what of ["name", "allow", "reconnect", "remove", "ask-first"])
      assert.equal((await fetch(s.url + "/api/admin/v1/gateway/" + what, { method: "POST", headers: { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" }, body: "{}" })).status, 401, what);
    assert.ok((await s.state()).storage.gatewaysLostUtc);
    assert.equal((await hello(s.url, "gateway-1")).answer.type, "welcome");
  } finally { await s.stop(); }
});

test("the page: name, switch off and on, history, a new one, and removing", { skip: !findBrowser() && "no browser" }, async () => {
  const s = await server(), barn = new FakeGateway({ server: s.url, name: "gateway-1", positionGroups: true });
  barn.addGroup("Trail crew", "optional", ["Ana"]);
  await barn.connect();
  const page = await openPage(s.url + "/admin.html"), { press, pick, click, shows, type, signIn, text } = driver(() => page);
  const closed = id => page.see(`!document.getElementById('${id}').open`, id + " to close");
  try {
    await signIn(s.code);
    await page.run("showTab('gateway')");
    await shows("gateways", "gateway-1");
    await pick("gw-menu-gateway-1", "Name and note");
    await type("gateway-label", "Barn roof");
    await type("gateway-note", "Under the vane");
    await press("Save");
    await closed("gateway-name-dialog");
    await shows("gateways", "Barn roof Under the vane Calls itself gateway-1");
    await shows("side-gateways", "Barn roof");
    for (const later of ["Restart the Gateway", "Change its Wi-Fi", "Update its firmware", "Remove from the list"]) {
      await page.run("closeMenu()"); await click("gw-menu-gateway-1");
      assert.equal(await page.run(`[...document.querySelectorAll('#menu .opt')].find(o => o.textContent.startsWith('${later}')).disabled`), true, later);
    }
    await pick("gw-menu-gateway-1", "Switch off");
    await page.see("document.getElementById('confirm').open", "the question");
    assert.ok((await text("confirm-body")).includes("no messages, places or calls for assistance"), "it is the only one");
    await page.run("document.getElementById('confirm-yes').click()");
    await shows("gateways", "Switched off");
    await page.see("attention().some(i => i.title === 'No Gateway is connected' && i.detail.startsWith('You switched it off'))", "the reason");
    await barn.disconnect();
    await click("gw-on-gateway-1");
    await page.see("state.gateways[0].off === false", "it is on");
    await barn.connect();
    await shows("gateways", "Connected since");
    await page.see("state.gateways[0].connected", "it is back");
    await pick("gw-menu-gateway-1", "Connection history");
    await shows("gateway-events", "Switched off here");
    await page.run("document.getElementById('gateway-history').close()");
    await pick("gw-ask", "Ask me first");
    await shows("gateway-new", "wait here until you allow them");
    await hello(s.url, "gateway-9");
    await shows("gateways", "gateway-9");
    await press("Don't allow");
    await page.see("state.gatewaysAsking.length === 0 && gatewayNow('gateway-9')?.off", "it stays out");
    await pick("gw-menu-gateway-9", "Remove from the list");
    await page.see("document.getElementById('confirm').open", "the question");
    await page.run("document.getElementById('confirm-yes').click()");
    await page.see("!gatewayNow('gateway-9')", "it is gone");
    await page.size(390, 844);
    await sleep(200);
    assert.ok(await page.run("document.documentElement.scrollWidth <= 390 && document.querySelector('.gwx').scrollWidth <= document.querySelector('.gwx').clientWidth"), "fits a phone");
    await page.size(1280, 900);
    await page.run("openGatewayName(gatewayNow('gateway-1')); document.getElementById('gateway-name-dialog').close(); openHistory(gatewayNow('gateway-1')); signOut()");
    await page.see("!document.getElementById('signin').hidden", "signed out");
    assert.ok(!await page.run("document.documentElement.innerHTML.includes('Barn roof') || [...document.querySelectorAll('input')].some(i => /Barn|vane/.test(i.value))"), "nothing private stays");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await barn.disconnect(); await s.stop(); }
});
