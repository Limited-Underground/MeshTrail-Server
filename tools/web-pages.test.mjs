// The encrypted pages against the running server: the certificate, the check code, signing in, and where the private key is not.
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import tls from "node:tls";
import { startServer, sleep, until } from "./admin-test-kit.mjs";

const folders = [];
after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const newFolder = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-web-test-")); folders.push(folder); return folder; };
const JSON_FROM_PAGE = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };

// Trusts only the given certificate and checks the address as a browser does, though the server is really on 127.0.0.1.
const ask = (url, where, { ca, method = "GET", headers = {}, body, as = "192.168.1.50" } = {}) => new Promise((resolve, reject) => {
  const request = https.request(url + where, { method, headers, ca, servername: "", checkServerIdentity: (_, cert) => tls.checkServerIdentity(as, cert), agent: false }, response => {
    const parts = [];
    response.on("data", d => parts.push(d)).on("end", () => { const bytes = Buffer.concat(parts), text = bytes.toString(); let json = null; try { json = JSON.parse(text); } catch { /* a page */ } resolve({ status: response.statusCode, headers: response.headers, bytes, text, json, certificate: response.socket.getPeerX509Certificate?.() }); });
  }).on("error", reject);
  request.end(body);
});
const get = async (s, where, headers) => { const r = await fetch(s.url + where, { headers, redirect: "manual" }); return { status: r.status, headers: r.headers, json: await r.clone().json().catch(() => null), bytes: Buffer.from(await r.arrayBuffer()) }; };
const authorityOf = async s => { const x = new X509Certificate((await get(s, "/api/web/v1/certificate")).bytes); return { x, ca: [x.toString(), ...(process.platform === "win32" ? [signerOf(s.folder).toString()] : [])] }; };
// The one below what people add. On Windows the server doesn't send it (WebCertificate.cs), so there the tests bring it.
const signerOf = folder => new X509Certificate(fs.readFileSync(path.join(folder, "web-authority.pem"), "utf8").match(/-----BEGIN CERTIFICATE[\s\S]+?END CERTIFICATE-----/g)[1]);
const signIn = (s, ca) => ask(s.webUrl, "/api/admin/v1/session", { ca, method: "POST", headers: JSON_FROM_PAGE, body: JSON.stringify({ code: s.code }) });
const cookieOf = r => (Array.isArray(r.headers["set-cookie"]) ? r.headers["set-cookie"][0] : r.headers.get("set-cookie")).split(";")[0];
const plainSignIn = async s => fetch(s.url + "/api/admin/v1/session", { method: "POST", headers: JSON_FROM_PAGE, body: JSON.stringify({ code: s.code }) });

test("one certificate to add, and from it one for the server's address, for a year and new at each start", async () => {
  const folder = newFolder();
  let s = await startServer({ folder });
  const { x, ca } = await authorityOf(s), page = await ask(s.webUrl, "/map.html", { ca });
  assert.deepEqual([page.status, /MeshTrail/.test(page.text), page.headers["cache-control"]], [200, true, "no-store"]);
  assert.deepEqual([x.ca, x.subject, x.verify(x.publicKey), page.certificate.subjectAltName, page.certificate.ca], [true, "CN=MeshTrail Server", true, "IP Address:192.168.1.50", false]);
  const days = (new Date(page.certificate.validTo) - new Date(page.certificate.validFrom)) / 86400000;
  assert.equal(Math.round(days), 395);
  await assert.rejects(ask(s.webUrl, "/map.html", { ca, as: "192.168.1.51" }), /altnames|IP/i);
  await assert.rejects(ask(s.webUrl, "/map.html"), /self-signed|unable to/i, "not without adding it");
  await s.stop();
  s = await startServer({ folder });
  const again = await ask(s.webUrl, "/map.html", { ca });
  assert.ok((await authorityOf(s)).x.raw.equals(x.raw), "the one people added stays");
  assert.ok(!again.certificate.raw.equals(page.certificate.raw), "the pages' own one is new");
  await s.stop();
});

test("a new address: a new certificate by itself, and addresses of public sites are never in it", async () => {
  const folder = newFolder();
  fs.writeFileSync(path.join(folder, "addresses"), "203.0.113.10\nnonsense\n8.8.8.8\nfe80::1\n");
  const s = await startServer({ folder });
  try {
    assert.deepEqual((await get(s, "/api/web/v1/secure")).json, { ready: false, addresses: [], port: Number(new URL(s.webUrl).port), plainSignIn: true });
    const { ca } = await authorityOf(s);
    await assert.rejects(ask(s.webUrl, "/map.html", { ca }));
    fs.writeFileSync(path.join(folder, "addresses"), "10.1.2.3\n172.32.0.1\n192.168.7.7\n");
    await until(async () => (await get(s, "/api/web/v1/secure")).json.ready, "the new address", 25000);
    assert.deepEqual((await get(s, "/api/web/v1/secure")).json.addresses, ["10.1.2.3", "192.168.7.7"]);
    assert.equal((await ask(s.webUrl, "/map.html", { ca, as: "192.168.7.7" })).status, 200);
  } finally { await s.stop(); }
});

test("signing in on the encrypted pages, and nothing carries over from the ones without encryption", async () => {
  const s = await startServer();
  try {
    const { ca } = await authorityOf(s), first = await signIn(s, ca), cookie = cookieOf(first);
    assert.match(first.headers["set-cookie"][0], /^__Secure-meshtrail_admin=[0-9a-f]{64};.*secure/i);
    const state = (c, more) => ask(s.webUrl, "/api/admin/v1/gateway/state", { ca, headers: { ...JSON_FROM_PAGE, cookie: c, ...more } });
    const open = await state(cookie);
    assert.deepEqual([open.status, open.json.web.encrypted, open.json.settings.plainSignIn], [200, true, true]);
    const plain = cookieOf(await plainSignIn(s));
    assert.match(plain, /^meshtrail_admin=/);
    for (const c of [plain, plain.replace("meshtrail_admin", "__Secure-meshtrail_admin")]) assert.equal((await state(c)).status, 401, "one that could be read on the Wi-Fi");
    assert.equal((await get(s, "/api/admin/v1/gateway/state", { ...JSON_FROM_PAGE, cookie })).status, 401);
    assert.equal((await get(s, "/api/admin/v1/gateway/state", { ...JSON_FROM_PAGE, cookie: plain })).json.web.check, null, "no code on a page that somebody could change");
    // Many wrong codes from there do not keep the admin out.
    for (let i = 0; i < 8; i++) assert.equal((await ask(s.webUrl, "/api/admin/v1/session", { ca, method: "POST", headers: JSON_FROM_PAGE, body: JSON.stringify({ code: "0".repeat(64) }) })).status, 401);
    assert.equal((await signIn(s, ca)).status, 200);
    assert.equal((await ask(s.webUrl, "/api/gateway/link", { ca })).status, 404);
    const front = await ask(s.webUrl, "/", { ca });
    assert.deepEqual([front.status, front.headers.location], [302, "/map.html"]);
  } finally { await s.stop(); }
});

test("switching off signing in without encryption: only from an encrypted page, and at once", async () => {
  const folder = newFolder(), s = await startServer({ folder });
  try {
    const { ca } = await authorityOf(s), cookie = cookieOf(await signIn(s, ca)), plain = cookieOf(await plainSignIn(s));
    const body = on => JSON.stringify({ plainSignIn: on });
    const fromPlain = await fetch(s.url + "/api/admin/v1/settings", { method: "PUT", headers: { ...JSON_FROM_PAGE, cookie: plain }, body: body(false) });
    assert.deepEqual([fromPlain.status, (await fromPlain.json()).code], [403, "secure_page_needed"]);
    const put = on => ask(s.webUrl, "/api/admin/v1/settings", { ca, method: "PUT", headers: { ...JSON_FROM_PAGE, cookie }, body: body(on) });
    assert.equal((await put(false)).status, 200);
    // As Caddy passes on what a phone asks. A phone that says it is the server is told by the address Caddy adds.
    for (const from of ["192.168.1.77", "127.0.0.1, 192.168.1.77"]) {
      const headers = { ...JSON_FROM_PAGE, "X-Forwarded-For": from };
      assert.deepEqual([(await get(s, "/api/admin/v1/gateway/state", { ...headers, cookie: plain })).json.code, (await get(s, "/api/admin/v1/operator-notes", { ...headers, Authorization: "Bearer " + s.code })).json.code], ["secure_page_needed", "secure_page_needed"]);
      const again = await fetch(s.url + "/api/admin/v1/session", { method: "POST", headers, body: JSON.stringify({ code: s.code }) });
      assert.equal(again.status, 403);
    }
    assert.equal((await get(s, "/api/live/v1/positions", { "X-Forwarded-For": "192.168.1.77" })).status, 200, "the map stays open");
    assert.equal((await get(s, "/api/web/v1/secure")).json.plainSignIn, false);
    assert.notEqual((await get(s, "/api/admin/v1/operator-notes", { Authorization: "Bearer " + s.code })).status, 403, "the server's own scripts still work");
    assert.equal((await put(true)).status, 200);
    assert.equal((await get(s, "/api/admin/v1/gateway/state", { ...JSON_FROM_PAGE, "X-Forwarded-For": "192.168.1.77", cookie: plain })).status, 200);
    assert.equal((await put(false)).status, 200);
    await s.stop();
    // The certificate broke: nobody is locked out.
    fs.writeFileSync(path.join(folder, "web-authority.pem"), "nonsense");
    const next = await startServer({ folder });
    assert.deepEqual([(await get(next, "/api/web/v1/secure")).json.ready, (await get(next, "/api/web/v1/secure")).json.plainSignIn, fs.readFileSync(path.join(folder, "web-authority.pem"), "utf8")], [false, true, "nonsense"]);
    assert.equal((await fetch(next.url + "/api/admin/v1/session", { method: "POST", headers: { ...JSON_FROM_PAGE, "X-Forwarded-For": "192.168.1.77" }, body: JSON.stringify({ code: next.code }) })).status, 200);
    await next.stop();
  } finally { await s.stop(); }
});

test("the check code: on the server's own screen only, after somebody got the certificate, and it is the certificate's own", async () => {
  const s = await startServer();
  try {
    assert.deepEqual((await get(s, "/api/web/v1/check-code")).json, { check: null });
    const { x, ca } = await authorityOf(s), start = kind => createHash(kind).update(x.raw).digest("hex").toUpperCase().slice(0, 20).replace(/(.{4})(?=.)/g, "$1 ");
    const codes = { windows: start("sha1"), others: start("sha256") };
    assert.deepEqual((await get(s, "/api/web/v1/check-code")).json, { check: codes });
    assert.equal((await get(s, "/api/web/v1/check-code", { "X-Forwarded-For": "192.168.1.77" })).status, 403);
    assert.equal((await ask(s.webUrl, "/api/web/v1/check-code", { ca, headers: { "X-Forwarded-For": "127.0.0.1" } })).status, 403);
    const cookie = cookieOf(await signIn(s, ca));
    assert.deepEqual((await ask(s.webUrl, "/api/admin/v1/gateway/state", { ca, headers: { ...JSON_FROM_PAGE, cookie } })).json.web.check, codes);
  } finally { await s.stop(); }
});

test("the private key: in one file only this account reads, and nowhere else", async () => {
  const folder = newFolder(), s = await startServer({ folder });
  try {
    const { ca } = await authorityOf(s), cookie = cookieOf(await signIn(s, ca)), kept = path.join(folder, "web-authority.pem");
    const pem = fs.readFileSync(kept, "utf8").match(/PRIVATE KEY-----\s+([\s\S]+?)-----END/)[1].replace(/\s/g, ""), der = Buffer.from(pem, "base64");
    // PKCS 8 of a P-256 key: the number itself comes after its tag, 04 20.
    const number = der.subarray(der.indexOf(Buffer.from([0x02, 0x01, 0x01, 0x04, 0x20])) + 5).subarray(0, 32);
    assert.equal(number.length, 32);
    const holds = bytes => bytes.includes(number) || [pem.slice(0, 64), pem.slice(40, 90), number.toString("hex"), number.toString("base64").slice(0, 40), "PRIVATE KEY"].some(text => bytes.toString("latin1").toLowerCase().includes(text.toLowerCase()));
    assert.ok(holds(fs.readFileSync(kept)), "the check itself works");
    // It is the signer's, which every device holds to its limits. The one of what people add is gone.
    const { x } = await authorityOf(s), signer = signerOf(folder), mine = createPublicKey(createPrivateKey(fs.readFileSync(kept, "utf8")));
    assert.deepEqual([signer.publicKey.equals(mine), x.publicKey.equals(mine), signer.verify(x.publicKey), fs.readFileSync(kept, "utf8").match(/PRIVATE KEY-----/g).length], [true, false, true, 2]);
    for (const where of ["/api/web/v1/certificate", "/api/web/v1/secure", "/api/web/v1/check-code", "/web-authority.pem", "/api/health"]) assert.ok(!holds((await get(s, where)).bytes), where);
    assert.ok(!holds((await ask(s.webUrl, "/api/admin/v1/gateway/state", { ca, headers: { ...JSON_FROM_PAGE, cookie } })).bytes));
    assert.ok(!holds((await ask(s.webUrl, "/api/admin/v1/gateway/certificate", { ca, headers: { ...JSON_FROM_PAGE, cookie } })).bytes));
    await sleep(200);
    assert.ok(!holds(Buffer.from(s.output())), "the log, with everything it can say");
    for (const file of fs.readdirSync(folder)) if (!["web-authority.pem", "server-certificate.pem"].includes(file) && fs.statSync(path.join(folder, file)).isFile()) assert.ok(!holds(fs.readFileSync(path.join(folder, file))), file);
    if (process.platform !== "win32") assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
  } finally { await s.stop(); }
});

test("a file with anything but the two limited certificates and the key is not used, and stays as it is", async () => {
  const folder = newFolder(), other = newFolder();
  for (const f of [folder, other]) await (await startServer({ folder: f })).stop();
  const kept = path.join(folder, "web-authority.pem"), parts = f => fs.readFileSync(path.join(f, "web-authority.pem"), "utf8").match(/-----BEGIN[\s\S]+?-----END [A-Z ]+-----/g);
  const [authority, signer, key] = parts(folder), [another] = parts(other), noLimits = fs.readFileSync(path.join(folder, "server-certificate.pem"), "utf8");
  const wrong = { "without limits": noLimits, "without limits below": [authority, noLimits], "of another server": [another, signer, key], "without a key": [authority, signer], "with another key": [authority, signer, parts(other)[2]] };
  for (const [what, text] of Object.entries(wrong)) {
    const now = [text].flat().join("\n");
    fs.writeFileSync(kept, now);
    const s = await startServer({ folder });
    try { assert.deepEqual([(await get(s, "/api/web/v1/secure")).json.ready, (await get(s, "/api/web/v1/certificate")).status, fs.readFileSync(kept, "utf8") === now], [false, 503, true], what); } finally { await s.stop(); }
  }
});
