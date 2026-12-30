// Private texts between the server and one person: the real server and a fake gateway that
// follows the commands of the Trail contract. Most of it proves who can NOT see them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { startServer, sleep, until } from "./admin-test-kit.mjs";

const admin = { "X-MeshTrail-Admin": "1" };
const SECRET = "Meet me at the zebra gate", REPLY = "Bringing the walrus kit", NAME = "Quillon";
let server, folder, gateway, home, crew, cookie = "", logs = "";
const ana = memberKey(NAME);

const signIn = async () => {
  const answer = await fetch(server.url + "/api/admin/v1/session", { method: "POST", headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ code: server.code }) });
  cookie = answer.headers.get("set-cookie").split(";")[0];
};
const list = async () => (await fetch(server.url + "/api/admin/v1/direct", { headers: { ...admin, cookie } })).json();
const post = async (what, body, headers = { ...admin, cookie }) => fetch(server.url + "/api/admin/v1/direct/" + what, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const chat = async (member = ana) => (await post("chat", { member })).json();
const send = async (text, id = randomBytes(16).toString("hex"), member = ana) => (await post("send", { member, id, text })).json();
const restart = async () => { logs += server.output(); await server.stop(); server = await startServer({ folder }); await signIn(); gateway.server = server.gatewayUrl; };

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-direct-test-"));
  server = await startServer({ folder });
  gateway = new FakeGateway({ ...await server.trust("Barn"), name: "Barn", directMessages: true });
  home = gateway.addGroup("Home", "optional", [NAME, "Bo"]);
  crew = gateway.addGroup("Crew", "optional", [NAME]);
  await gateway.connect();
  await signIn();
  await until(async () => (await list()).people.length === 2, "the people");
});
after(async () => { await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("only a signed-in admin gets anywhere", async () => {
  for (const headers of [{}, admin, { ...admin, cookie: "meshtrail_admin=" + "a".repeat(64) }]) {
    assert.equal((await fetch(server.url + "/api/admin/v1/direct", { headers })).status, 401);
    for (const what of ["chat", "read", "send"]) assert.equal((await post(what, { member: ana }, headers)).status, 401, what);
  }
  assert.equal((await fetch(server.url + "/api/admin/v1/direct", { headers: { cookie } })).status, 400, "the cookie alone is not enough");
  const run = await fetch(server.url + "/api/admin/v1/gateway/commands", { method: "POST", headers: { ...admin, cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ gateway: "Barn", command: "direct.send", group: home.id, member: ana, text: "x" }) });
  assert.equal((await run.json()).code, "unknown_command", "no way around what is kept");
  assert.equal(gateway.commands.some(c => c.command.startsWith("direct.")), false);
});

test("to one person and back; delivered only when their device said so", async () => {
  const id = randomBytes(16).toString("hex");
  assert.deepEqual(await send(SECRET, id), { ok: true, code: null });
  await send(SECRET, id); // the page did not hear the answer and sends the same one again
  await until(() => gateway.ran.some(c => c.command === "direct.send"), "the text on the board");
  let now = await chat();
  assert.deepEqual(now.texts.map(t => [t.text, t.state]), [[SECRET, "sending"]]);
  const sent = gateway.ran.filter(c => c.command === "direct.send");
  assert.equal(sent.length, 1);
  const group = sent[0].group === home.id ? home : crew;
  gateway.directState(group, NAME, 1, "delivered");
  await until(async () => (await chat()).texts[0].state === "delivered", "delivered");

  const reply = gateway.directText(crew, NAME, REPLY);
  await until(() => gateway.acks.has(reply.id), "the ack");
  await gateway.again(reply);
  now = await chat();
  assert.deepEqual(now.texts.map(t => [t.theirs, t.text]), [[false, SECRET], [true, REPLY]], "one chat for both groups, and the repeat once");
  assert.equal(now.group, crew.id, "answers go to the group they wrote from");
  const row = (await list()).chats.find(c => c.member === ana);
  assert.equal(row.unread, 1);
  await post("read", { member: ana, upTo: String(row.seq) });
  assert.equal((await list()).chats[0].unread, 0);
});

test("nothing of it on the open pages, their API, the group messages or the logs", async () => {
  const pages = ["/api/live/v1/positions", "/api/health", "/api/maps/v1/manifest", "/map.html", "/map.js", "/admin.html", "/"];
  for (const page of pages) {
    const text = await (await fetch(server.url + page)).text();
    for (const secret of [SECRET, REPLY, NAME, ana, ana.slice(0, 8)]) assert.equal(text.includes(secret), false, page + " has " + secret);
  }
  gateway.text(home, { member: memberKey("Bo"), name: "Bo" }, "hello all"); // so there is a file to look in
  await until(() => fs.existsSync(path.join(folder, "live-state.json")), "the group messages' file");
  await sleep(300);
  // The open API's answers are the same with and without private texts: not even a count.
  const open = async () => { const p = await (await fetch(server.url + "/api/live/v1/positions")).json(); return JSON.stringify([Object.keys(p), p.people]); };
  const before = await open();
  const more = gateway.directText(home, NAME, "one more");
  await until(() => gateway.acks.has(more.id), "another");
  await send("and one there");
  await until(async () => gateway.ran.some(c => c.text === "and one there"), "sent");
  gateway.directState(gateway.groups.get(gateway.ran.at(-1).group), NAME, gateway.chatOf(gateway.groups.get(gateway.ran.at(-1).group), ana).texts.length, "delivered");
  await until(async () => (await chat()).texts.at(-1).state === "delivered", "delivered");
  assert.equal(await open(), before);
  const state = await (await fetch(server.url + "/api/admin/v1/gateway/state", { headers: { ...admin, cookie } })).json();
  for (const secret of [SECRET, REPLY, "one more"]) assert.equal(JSON.stringify(state).includes(secret), false, "not among the group's messages");
  assert.equal(fs.readFileSync(path.join(folder, "live-state.json"), "utf8").includes("walrus"), false, "nor in their file");
  const log = logs + server.output();
  assert.ok(log.length > 1000, "the log is on, at debug level");
  for (const secret of [SECRET, REPLY, NAME, ana, "one more"]) assert.equal(log.includes(secret), false, "the log has " + secret);
});

test("kept over a restart; a text sent again afterwards is kept once", async () => {
  const kept = (await chat()).texts;
  const late = gateway.directText(home, NAME, "just before the restart");
  await until(() => gateway.acks.has(late.id), "the ack");
  await gateway.disconnect();
  await restart();
  const now = await chat();
  assert.deepEqual(now.texts.map(t => t.text), [...kept.map(t => t.text), "just before the restart"]);
  assert.equal(now.why, "offline", "nobody has left just because the gateway is not back yet");
  assert.deepEqual(await send("not now"), { ok: false, code: "offline" });
  await gateway.connect();
  await gateway.again(late);
  assert.equal((await chat()).texts.length, now.texts.length);
  await until(async () => (await chat()).why === null, "possible again");
});

test("the answer to a text is lost and the board restarts: still sent once", async () => {
  gateway.dropResults = 1;
  await send("only once please");
  await until(() => gateway.ran.some(c => c.text === "only once please"), "the board has it");
  const last = async () => (await chat()).texts.at(-1);
  assert.equal((await last()).state, "sending");
  const sent = gateway.ran.find(c => c.text === "only once please"), group = gateway.groups.get(sent.group);
  // No event about it: the server has to work out by itself which number the text got, and ask.
  gateway.chatOf(group, ana).texts.at(-1).state = "delivered";
  await gateway.restart();
  await until(async () => (await last()).state === "delivered", "delivered", 30000);
  assert.equal(gateway.ran.filter(c => c.text === "only once please").length, 1);
});

test("a new link that does not offer them gets nothing private, also not again", async () => {
  gateway.dropResults = 1;
  await send("for the protected link only");
  await until(() => gateway.ran.some(c => c.text === "for the protected link only"), "the board has it");
  await gateway.disconnect();
  gateway.directMessages = false; // the same board, not restarted
  const asked = gateway.commands.length;
  await gateway.connect();
  await sleep(1500);
  assert.equal(gateway.commands.slice(asked).some(c => c.command.startsWith("direct.")), false);
  await gateway.disconnect();
  gateway.directMessages = true;
  const sent = gateway.ran.find(c => c.text === "for the protected link only");
  gateway.chatOf(gateway.groups.get(sent.group), ana).texts.at(-1).state = "delivered";
  await gateway.connect();
  await until(async () => (await chat()).texts.at(-1).state === "delivered", "found out on the next good link", 30000);
  assert.equal(gateway.ran.filter(c => c.text === "for the protected link only").length, 1);
});

test("turned off, removed, and the group ended: readable, with the reason", async () => {
  for (const group of [home, crew]) gateway.chatOf(group, ana).direct = "off";
  gateway.event("direct.changed", home);
  await until(async () => (await chat()).why === "off", "turned off");
  for (const group of [home, crew]) gateway.chatOf(group, ana).direct = "ready";
  home.members = home.members.filter(m => m.member !== ana);
  gateway.event("member.left", home, { member: ana, name: NAME });
  await until(async () => { const c = await chat(); return c.why === null && c.group === crew.id; }, "only the other group is left");
  crew.state = "ended";
  gateway.event("group.ended", crew);
  await until(async () => (await chat()).why === "ended", "ended");
  gateway.groups.delete(crew.id);
  gateway.event("group.ended", crew);
  await until(async () => (await chat()).why === "gone", "gone");
  const now = await chat();
  assert.ok(now.texts.length >= 4);
  assert.equal((await list()).people.some(p => p.member === ana), false);
  assert.deepEqual(await send("anyone?"), { ok: false, code: "gone" });
});

test("a gateway without it: no one can be written to, and the rest works", async () => {
  await gateway.disconnect();
  gateway.directMessages = false;
  await gateway.connect();
  assert.equal(gateway.welcome.directMessages, undefined);
  await until(async () => (await (await fetch(server.url + "/api/admin/v1/gateway/state", { headers: { ...admin, cookie } })).json()).gateways[0].groups?.length === 1, "its groups");
  assert.deepEqual((await list()).people, []);
  assert.equal((await chat(memberKey("Bo"))).why, "unsupported");
  assert.ok((await list()).chats.length > 0, "old chats stay");
  gateway.send({ type: "direct_text", id: "d-x-1", group: home.id, member: ana, name: NAME, chat: "aaaaaaaa", number: "1", text: "hi" });
  await sleep(200);
  assert.equal(gateway.acks.has("d-x-1"), false);
});

test("the word that they turned it off is lost: found out when a text is sent", async () => {
  await gateway.disconnect();
  gateway.directMessages = true;
  const bo = memberKey("Bo"), c = gateway.chatOf(home, bo);
  c.direct = "ready";
  await gateway.connect();
  await until(async () => (await chat(bo)).why === null, "possible");
  c.direct = "off";
  await send("are you there", undefined, bo);
  await until(async () => (await chat(bo)).why === "off", "the reason");
  // One left unsure for the next test.
  c.direct = "ready";
  await gateway.restart(); // and whatever waits is tried at once
  await until(async () => (await chat(bo)).why === null, "on again");
  await send("left over", undefined, bo);
  await until(() => gateway.ran.some(x => x.text === "left over"), "sent");
});

test("switched off in the settings, as with an older server", async () => {
  await gateway.disconnect();
  logs += server.output();
  await server.stop();
  server = await startServer({ folder, direct: false });
  await signIn();
  gateway.server = server.gatewayUrl;
  gateway.directMessages = true;
  await gateway.connect();
  const asked = gateway.commands.length;
  assert.equal(gateway.welcome.directMessages, undefined, "not offered");
  await sleep(2500);
  assert.equal(gateway.commands.slice(asked).some(c => c.command.startsWith("direct.")), false, "nothing is asked, also not about an old text");
  assert.deepEqual((await list()).people, []);
});
