// The secure Gateway link against the running server: its certificate, the keys, and what stays open beside it.
import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import tls from "node:tls";
import { driver, findBrowser, openPage, startServer, sleep, until } from "./admin-test-kit.mjs";
import { FakeGateway } from "./fake-gateway.mjs";
import { PinnedSocket } from "./pinned-socket.mjs";

const folders = [];
after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const newFolder = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-secure-test-")); folders.push(folder); return folder; };
const HEX = /^[0-9a-f]{64}$/, OK = { ok: true, code: null };

async function server(folder = newFolder(), options = {}) {
  const api = await startServer({ folder, ...options }), json = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };
  const session = await fetch(api.url + "/api/admin/v1/session", { method: "POST", headers: json, body: JSON.stringify({ code: api.code }) });
  const headers = { ...json, cookie: session.headers.get("set-cookie").split(";")[0] };
  const get = async what => (await fetch(api.url + "/api/admin/v1/gateway/" + what, { headers })).json();
  const ask = async (what, body) => (await fetch(api.url + "/api/admin/v1/gateway/" + what, { method: "POST", headers, body: JSON.stringify(body) })).json();
  return { ...api, folder, get, ask, one: async name => (await get("state")).gateways.find(g => g.name === name) };
}
// Opens a link and says hello. Gives the first answer and waits for the end of the link.
async function hello(url, certificate, more, gateway = "Barn") {
  const address = url.replace("http", "ws") + "/api/gateway/link", socket = address.startsWith("wss") ? new PinnedSocket(address, certificate) : new WebSocket(address);
  const closed = new Promise(resolve => socket.addEventListener("close", () => resolve(true)));
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("error", () => reject(new Error("no link"))); });
  const answer = new Promise(resolve => { socket.addEventListener("message", e => resolve(JSON.parse(e.data)), { once: true }); });
  socket.send(JSON.stringify({ type: "hello", gateway, firmware: "x", ...more }));
  return { socket, answer: await answer, closed };
}
const REFUSED = { type: "error", id: null, code: "key_refused" };

test("the certificate: its own, made once, for TLS 1.2 and without a server name", async () => {
  const folder = newFolder();
  let s = await server(folder);
  const { certificate } = await s.get("certificate"), x = new X509Certificate(certificate);
  assert.deepEqual([x.subject, x.issuer, x.publicKey.asymmetricKeyDetails.namedCurve, x.verify(x.publicKey), x.ca], ["CN=MeshTrail Server", "CN=MeshTrail Server", "prime256v1", true, false]);
  assert.deepEqual(x.extKeyUsage ?? x.keyUsage, ["1.3.6.1.5.5.7.3.1"]);
  assert.ok(!certificate.includes("PRIVATE") && certificate.trim().split("\n")[0] === "-----BEGIN CERTIFICATE-----");
  const { port } = new URL(s.gatewayUrl);
  const shake = version => new Promise(resolve => { const c = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, minVersion: version, maxVersion: version }, () => { resolve([c.getProtocol(), c.getPeerX509Certificate().raw.equals(x.raw)]); c.destroy(); }); c.on("error", () => resolve("refused")); });
  assert.deepEqual(await shake("TLSv1.2"), ["TLSv1.2", true]);
  assert.deepEqual(await shake("TLSv1.3"), ["TLSv1.3", true]);
  await s.stop();
  s = await server(folder);
  assert.equal((await s.get("certificate")).certificate, certificate, "the same one after a restart");
  await s.stop();
});

test("on the secure port there is the Gateway link and nothing else", async () => {
  const s = await server();
  try {
    const status = (where, headers = {}) => new Promise((resolve, reject) => { https.get(s.gatewayUrl + where, { rejectUnauthorized: false, headers }, r => { r.resume(); resolve(r.statusCode); }).on("error", reject); });
    for (const where of ["/", "/map.html", "/admin.html", "/api/health", "/api/live/v1/positions", "/api/admin/v1/gateway/state", "/api/admin/v1/session", "/api/admin/v1/operator-notes", "/api/gateway/link/x"]) assert.equal(await status(where, { Authorization: "Bearer x", "X-Forwarded-For": "192.0.2.1" }), 404, where);
    assert.equal(await status("/api/gateway/link"), 400, "not a WebSocket");
  } finally { await s.stop(); }
});

test("right and wrong certificate, and right, wrong, missing and withdrawn key", async () => {
  const s = await server(), other = await server();
  try {
    const { key, certificate, ok } = await s.ask("key", { name: "Barn", fresh: true });
    assert.ok(ok && HEX.test(key));
    assert.deepEqual([(await s.one("Barn")).key, (await s.one("Barn")).secure, (await s.one("Barn")).connected], ["made", false, false]);
    // The board finds out before it says anything.
    const wrong = new PinnedSocket(s.gatewayUrl.replace("https", "wss") + "/api/gateway/link", (await other.get("certificate")).certificate);
    await new Promise(resolve => wrong.addEventListener("close", resolve));
    assert.equal(wrong.wrongCertificate, true);

    for (const more of [{ key: "0".repeat(64) }, {}, { key: key.toUpperCase() }, { key: createHash("sha256").update(Buffer.from(key, "hex")).digest("hex") }]) {
      const link = await hello(s.gatewayUrl, certificate, more);
      assert.deepEqual(link.answer, REFUSED);
      await link.closed;
    }
    assert.equal((await hello(other.gatewayUrl, (await other.get("certificate")).certificate, { key })).answer.code, "key_refused", "another server does not know it");

    const good = await hello(s.gatewayUrl, certificate, { key }, "Another name");
    assert.equal(good.answer.type, "welcome");
    assert.equal(good.socket.protocol, "TLSv1.2");
    const barn = await s.one("Barn");
    assert.deepEqual([barn.secure, barn.connected, barn.key, await s.one("Another name")], [true, true, "used", undefined], "the name comes from the key");

    assert.deepEqual(await s.ask("withdraw", { name: "Barn" }), OK);
    await good.closed;
    assert.deepEqual((await hello(s.gatewayUrl, certificate, { key })).answer, REFUSED);
    assert.equal((await s.one("Barn")).key, "withdrawn");
    const next = await s.ask("key", { name: "Barn", fresh: false });
    assert.notEqual(next.key, key);
    const back = await hello(s.gatewayUrl, certificate, { key: next.key });
    assert.equal(back.answer.type, "welcome");
    back.socket.close();
  } finally { await s.stop(); await other.stop(); }
});

test("the same key twice: the new link stays, the old one is closed", async () => {
  const s = await server();
  try {
    const { key, certificate } = await s.ask("key", { name: "Barn", fresh: true });
    const first = await hello(s.gatewayUrl, certificate, { key }), second = await hello(s.gatewayUrl, certificate, { key });
    assert.equal(second.answer.type, "welcome");
    await first.closed;
    await sleep(300);
    assert.equal((await s.one("Barn")).connected, true, "the old link going does not take the new one along");
    const pong = new Promise(resolve => { second.socket.addEventListener("message", e => resolve(JSON.parse(e.data).type), { once: true }); });
    second.socket.send('{"type":"ping"}');
    assert.equal(await pong, "pong");
    second.socket.close();
  } finally { await s.stop(); }
});

test("the plain port goes on as before, and a Gateway that moved keeps its name to itself", async () => {
  const s = await server(), barn = new FakeGateway({ server: s.url, name: "Barn", directMessages: true }), hill = new FakeGateway({ server: s.url, name: "Hill" });
  barn.addGroup("Home", "optional", ["Ana"]);
  try {
    await barn.connect(); await hill.connect();
    assert.deepEqual([barn.welcome.protocol, barn.welcome.directMessages], ["dev-1", undefined], "no private texts there");
    const made = await s.ask("key", { name: "Barn", fresh: false });
    assert.deepEqual([(await s.one("Barn")).key, (await s.one("Barn")).connected, (await s.one("Barn")).secure], ["made", true, false], "making a key does not cut the link");
    assert.equal((await s.ask("key", { name: "Barn", fresh: false })).code, "has_key");
    // The same board with its new image.
    await barn.disconnect();
    Object.assign(barn, { server: s.gatewayUrl, key: made.key, certificate: made.certificate });
    await barn.connect();
    assert.deepEqual([barn.welcome.type, barn.welcome.directMessages], ["welcome", true], "private texts are offered on the secure link");
    await until(async () => (await s.one("Barn")).groups?.length === 1, "its groups");
    const pretender = await hello(s.url, null, {}, "Barn");
    assert.equal(pretender.answer.code, "not_allowed");
    await pretender.closed;
    const plain = await s.one("Hill");
    assert.deepEqual([plain.connected, plain.secure, plain.key, (await s.one("Barn")).secure], [true, false, "none", true]);
    await barn.disconnect();
    await until(async () => !(await s.one("Barn")).connected, "the link to go");
    assert.deepEqual(await s.ask("remove", { name: "Barn" }), OK);
    assert.equal((await hello(s.gatewayUrl, made.certificate, { key: made.key })).answer.code, "key_refused", "its key goes with it");
    // Back on its old image, without a key and under the same name.
    const back = await hello(s.url, null, {}, "Barn");
    assert.equal(back.answer.type, "welcome", "removed from the list, the plain port takes the name again");
    back.socket?.close();
  } finally { await barn.disconnect(); await hill.disconnect(); await s.stop(); }
});

test("a key whose Gateway is missing from the list is listed again, so that it can be withdrawn", async () => {
  const folder = newFolder();
  let s = await server(folder);
  const { key, certificate } = await s.ask("key", { name: "Barn", fresh: true });
  await s.stop();
  fs.writeFileSync(path.join(folder, "gateways.json"), "{");
  s = await server(folder);
  try {
    assert.equal((await s.one("Barn")).key, "made");
    assert.deepEqual(await s.ask("withdraw", { name: "Barn" }), OK);
    assert.deepEqual((await hello(s.gatewayUrl, certificate, { key })).answer, REFUSED);
  } finally { await s.stop(); }
});

test("a connection that shows no key in time is closed, whatever it does; one with a key stays", async () => {
  const s = await server(undefined, { env: { TrailServer__GatewayLink__HelloSeconds: "2" } });
  try {
    const { key, certificate } = await s.ask("key", { name: "Barn", fresh: true }), { port } = new URL(s.gatewayUrl);
    const good = await hello(s.gatewayUrl, certificate, { key });
    let over = false;
    void good.closed.then(() => { over = true; });
    const upgrade = "GET /api/gateway/link HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n";
    // Says nothing; asks for a page again and again; opens a link and keeps sending empty pieces of one message.
    const ways = [() => {}, c => c.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n"), (c, n) => c.write(n === 0 ? upgrade : Buffer.from([n === 1 ? 1 : 0, 0x80, 0, 0, 0, 0]))];
    const open = await Promise.all(ways.map(way => new Promise((resolve, reject) => {
      const began = Date.now(), c = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false });
      let n = 0, timer;
      c.on("secureConnect", () => { way(c, n++); timer = setInterval(() => way(c, n++), 300); });
      c.on("data", () => {});
      c.on("error", () => {});
      c.on("close", () => { clearInterval(timer); clearTimeout(limit); resolve(Date.now() - began); });
      const limit = setTimeout(() => { clearInterval(timer); c.destroy(); reject(new Error("still open")); }, 8000);
    })));
    for (const ms of open) assert.ok(ms > 1500 && ms < 6000, String(open));
    await sleep(500);
    assert.equal(over, false, "the one with a key is still there");
    good.socket.close();
  } finally { await s.stop(); }
});

test("only a signed-in admin makes keys, and nothing secret is in a file, an answer or the log", async () => {
  const s = await server();
  try {
    const json = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };
    for (const what of ["key", "withdraw"]) assert.equal((await fetch(s.url + "/api/admin/v1/gateway/" + what, { method: "POST", headers: json, body: '{"name":"Barn","fresh":true}' })).status, 401);
    assert.equal((await fetch(s.url + "/api/admin/v1/gateway/certificate", { headers: json })).status, 401);
    const { key, certificate } = await s.ask("key", { name: "Barn", fresh: true });
    assert.equal((await s.ask("key", { name: "barn", fresh: true })).code, "name_taken");
    assert.equal((await s.ask("key", { name: "Nobody", fresh: false })).code, "not_found");
    assert.equal((await s.ask("key", { name: "x".repeat(33), fresh: true })).code, "invalid_request");
    (await hello(s.gatewayUrl, certificate, { key })).socket.close();
    await sleep(300);
    const kept = fs.readFileSync(path.join(s.folder, "gateway-keys.json"), "utf8"), hash = createHash("sha256").update(Buffer.from(key, "hex")).digest("hex");
    assert.ok(kept.includes(hash) && !kept.includes(key));
    const secret = fs.readFileSync(path.join(s.folder, "server-certificate.pem"), "utf8").match(/PRIVATE KEY-----\s+(\S+)/)[1];
    const state = JSON.stringify(await s.get("state")), log = s.output();
    for (const hidden of [key, hash, secret]) assert.ok(!state.includes(hidden) && !log.includes(hidden));
    for (const file of fs.readdirSync(s.folder)) if (file !== "server-certificate.pem") assert.ok(!fs.readFileSync(path.join(s.folder, file)).includes(secret), file);
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(s.folder, "server-certificate.pem")).mode & 0o777, 0o600);
  } finally { await s.stop(); }
});

test("a certificate that is lost while a Gateway has a key is never replaced by itself", async () => {
  const folder = newFolder(), file = path.join(folder, "server-certificate.pem");
  let s = await server(folder);
  const { key, certificate } = await s.ask("key", { name: "Barn", fresh: true }), good = fs.readFileSync(file);
  await s.stop();
  for (const [problem, spoil] of [["missing", () => fs.rmSync(file)], ["damaged", () => fs.writeFileSync(file, certificate)]]) {
    spoil();
    s = await server(folder);
    assert.deepEqual((await s.get("state")).secureLink, { port: 0, problem });
    assert.equal((await s.ask("key", { name: "Hill", fresh: true })).code, "no_secure_link");
    const plain = await hello(s.url, null, {}, "Hill");
    assert.equal(plain.answer.type, "welcome", "the rest goes on");
    plain.socket.close();
    await s.stop();
  }
  fs.writeFileSync(file, good);
  s = await server(folder);
  const back = await hello(s.gatewayUrl, certificate, { key });
  assert.equal(back.answer.type, "welcome", "back from the backup, and no board needs anything");
  back.socket.close();
  await s.stop();
  // Damaged keys: every one is refused, and it is told.
  fs.writeFileSync(path.join(folder, "gateway-keys.json"), "{");
  s = await server(folder);
  assert.ok((await s.get("state")).storage.keysLostUtc);
  assert.deepEqual((await hello(s.gatewayUrl, certificate, { key })).answer, REFUSED);
  assert.equal((await hello(s.url, null, {}, "Barn")).answer.code, "not_allowed", "nobody gets its name on the plain port because of that");
  await s.stop();
  s = await server(newFolder(), { secure: false });
  assert.deepEqual((await s.get("state")).secureLink, { port: 0, problem: "off" });
  await s.stop();
});

test("the page: a key shown once, secure or not for each Gateway, and withdrawing", { skip: !findBrowser() && "no browser" }, async () => {
  const s = await server(), hill = new FakeGateway({ server: s.url, name: "Hill" });
  await hill.connect();
  const page = await openPage(s.url + "/admin.html"), { press, pick, shows, type, signIn, text } = driver(() => page);
  const open = id => page.run(`document.getElementById('${id}').open`), key = () => page.run("document.getElementById('gateway-key').value"), yes = () => page.run("document.getElementById('confirm-yes').click()");
  let barn;
  try {
    await signIn(s.code);
    await page.run("showTab('gateway')");
    await shows("gateways", "Link Not secure");
    await press("Add a Gateway");
    assert.ok((await text("gateway-key-form")).includes("This page is not encrypted"));
    await press("Make the key");
    await shows("gateway-key-why", "Give the Gateway a name.");
    await type("gateway-key-name", "hill");
    await press("Make the key");
    await shows("gateway-key-why", "Another Gateway has that name");
    await type("gateway-key-name", "Barn roof");
    await press("Make the key");
    await page.see("!document.getElementById('gateway-key-made').hidden", "the key");
    const made = await key();
    assert.match(made, HEX);
    await shows("gateway-key-made", "This is the only time you see this key.");
    // What is downloaded: the certificate and nothing else.
    await page.run("window.saved = null; URL.createObjectURL = blob => { blob.text().then(t => { window.saved = t; }); return 'blob:x'; }; HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download; }; 0");
    await press("Download the certificate");
    await page.see("window.saved !== null", "the download");
    const { certificate } = await s.get("certificate");
    assert.deepEqual(await page.run("[window.saved, window.savedAs]"), [certificate, "meshtrail-server-certificate.pem"]);
    await press("Done");
    await page.see("!document.getElementById('gateway-key-dialog').open", "closed");
    // The browser runs the page's clean-up just after it says that the window is closed.
    await page.see(`!(document.documentElement.innerHTML.includes('${made}') || [...document.querySelectorAll('input,textarea')].some(i => i.value.includes('${made}')) || JSON.stringify(state).includes('${made}'))`, "the key gone from the page");
    await shows("gateways", "Key not used yet");
    barn = new FakeGateway({ server: s.gatewayUrl, name: "whatever", key: made, certificate });
    await barn.connect();
    await page.run("refresh()");
    await shows("gateways", "Link Secure");
    await pick("gw-menu-Barn roof", "Withdraw its key");
    await page.see("document.getElementById('confirm').open", "the question");
    assert.ok((await text("confirm-body")).includes("not even with a call for assistance"));
    await yes();
    await shows("gateways", "Key withdrawn");
    await page.see("!gatewayNow('Barn roof').connected", "its link to close");
    await pick("gw-menu-Barn roof", "Make a key");
    await page.see("document.getElementById('gateway-key-dialog').open", "the window");
    assert.equal(await page.run("document.getElementById('gateway-key-name-field').offsetParent"), null, "no other name");
    await press("Make the key");
    await page.see("document.getElementById('gateway-key').value.length === 64", "a new key");
    assert.notEqual(await key(), made);
    await page.size(390, 844);
    await sleep(200);
    assert.ok(await page.run("document.documentElement.scrollWidth <= 390 && document.getElementById('gateway-key-dialog').scrollWidth <= document.getElementById('gateway-key-dialog').clientWidth"), "fits a phone");
    const last = await key();
    await page.run("signOut()");
    await page.see("!document.getElementById('signin').hidden", "signed out");
    assert.equal(await open("gateway-key-dialog"), false);
    assert.equal(await key(), "");
    assert.ok(!await page.run(`document.documentElement.innerHTML.includes('${last}')`));
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await barn?.disconnect(); await hill.disconnect(); await s.stop(); }
});
