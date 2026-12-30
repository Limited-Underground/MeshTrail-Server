// The screens for the encrypted pages: setting up a device, the check code, signing in and Server > Access.
import assert from "node:assert/strict";
import https from "node:https";
import test from "node:test";
import { driver, findBrowser, ON_WIFI, onWifi, openPage, sleep, startServer } from "./admin-test-kit.mjs";

const skip = findBrowser() ? false : "no browser here";
const PHONE = "Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const text = "document.body.innerText.replace(/\\s+/g, ' ')";
// From another device, on the encrypted page.
const ask = (url, method, headers, body) => new Promise((resolve, reject) => https.request(url, { method, rejectUnauthorized: false, headers: { "X-MeshTrail-Admin": "1", "Content-Type": "application/json", ...headers } },
  r => { r.resume(); r.on("end", () => resolve(r)); }).on("error", reject).end(JSON.stringify(body)));
const switchOff = async s => {
  const cookie = (await ask(s.webUrl + "/api/admin/v1/session", "POST", {}, { code: s.code })).headers["set-cookie"][0].split(";")[0];
  assert.equal((await ask(s.webUrl + "/api/admin/v1/settings", "PUT", { cookie }, { plainSignIn: false })).statusCode, 200);
};
const go = async (page, url, wait) => { await page.run(`location.href = ${JSON.stringify(url)}`); await sleep(300); await page.see(wait); };

test("setting up a device: its own steps, compared before it is used, and no code on a page that could be changed", { skip }, async () => {
  const s = await startServer(), page = await openPage(onWifi(s.url) + "/setup.html", { width: 390, height: 844, args: [...ON_WIFI, "--user-agent=" + PHONE] });
  try {
    await page.see("Boolean(document.getElementById('get')?.href)");
    const titles = () => page.run("[...document.querySelectorAll('#steps h2')].map(h => h.textContent)");
    const pressed = () => page.run("document.querySelector('#which [aria-pressed=true]').textContent");
    const pick = name => page.run(`[...document.querySelectorAll('#which button')].find(b => b.textContent === ${JSON.stringify(name)}).click()`);
    assert.equal(await pressed(), "Android");
    assert.deepEqual(await titles(), ["Download the server's certificate", "Add it to this device", "Check that it's from your server", "Open the secure page"]);
    for (const [name, code] of [["Windows", "Windows"], ["iPhone or iPad", "Phone or Mac"], ["Mac", "Phone or Mac"]]) {
      await pick(name);
      assert.deepEqual(await titles(), ["Download the server's certificate", "Check that it's from your server", "Add it to this device", "Open the secure page"], name);
      assert.ok((await page.run(text)).includes(`the same as the ${code} code`), name);
    }
    for (const name of ["Windows", "Android", "iPhone or iPad", "Mac"]) { await pick(name); assert.ok(await page.run("document.querySelectorAll('#remove li').length >= 2"), name + " says how to remove it"); }
    assert.equal(await page.run("document.getElementById('open').href"), onWifi(s.webUrl) + "/admin.html");
    assert.ok(await page.run("document.documentElement.scrollWidth <= innerWidth"), "fits a phone");
    // After a download there is a code, and this page does not show it.
    const [windows, others] = await page.run("fetch('/api/web/v1/certificate').then(() => fetch('/api/web/v1/check-code')).then(r => r.json()).then(r => [r.check.windows, r.check.others])");
    await page.run("document.querySelectorAll('details').forEach(d => { d.open = true; })");
    for (const code of [windows, others]) assert.ok(!(await page.run("document.documentElement.outerHTML")).includes(code));
    // The same code is on the screen at the server, and not on the map that everybody opens.
    await go(page, s.url + "/map.html#kiosk", "document.getElementById('check')?.hidden === false");
    const shown = await page.run("document.getElementById('check').innerText");
    for (const code of [windows, others]) assert.ok(shown.includes(code));
    await go(page, "about:blank", "location.href === 'about:blank'");
    await go(page, s.url + "/map.html", "document.getElementById('check') !== null");
    await sleep(1000);
    assert.equal(await page.run("document.getElementById('check').hidden"), true);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await s.stop(); }
});

test("signing in: the note without encryption, adding a device, and switching the old way off", { skip }, async () => {
  const s = await startServer(), page = await openPage(onWifi(s.url) + "/admin.html", { args: ON_WIFI }), d = driver(() => page);
  try {
    await page.see("!document.getElementById('plain').hidden");
    assert.match(await d.text("plain"), /isn't encrypted/);
    await d.signIn(s.code);
    await page.run("location.hash = '#settings/access'");
    await page.see("document.getElementById('web-this').textContent !== ''");
    assert.equal(await page.run("[...document.querySelectorAll('#web-plain button')].some(b => !b.disabled)"), false, "only from an encrypted page");

    await go(page, onWifi(s.webUrl) + "/admin.html", "document.getElementById('signin')?.hidden === false");
    assert.equal(await page.run("document.getElementById('plain').hidden"), true);
    await d.signIn(s.code);
    await page.run("location.hash = '#settings/access'");
    await page.see("Boolean(document.querySelector('#web-add button'))");
    await page.run("document.querySelector('#web-add button').click()");
    await page.see("document.getElementById('add-device').open");
    assert.match(await d.text("setup-address"), /192\.168\.1\.50.*\/setup\.html/);
    assert.match(await d.text("setup-codes"), /([0-9A-F]{4} ){4}[0-9A-F]{4}/);
    await page.run("document.getElementById('add-device').close(); document.querySelector('#web-plain button').click()");
    await d.press("Cancel");
    assert.equal(await page.run("state.settings.plainSignIn"), true, "asks first");
    // Asked again at once: the news that the first question closed is not an answer to the second.
    assert.equal(await page.run("(async () => { const first = confirmed('One?', '', 'Yes'); document.getElementById('confirm-no').click(); const second = confirmed('Two?', '', 'Yes'); await new Promise(r => setTimeout(r, 100)); document.getElementById('confirm-yes').click(); void first; return second; })()"), true);
    await page.run("document.querySelector('#web-plain button').click()");
    await page.see("document.getElementById('confirm').open");
    await page.run("document.getElementById('confirm-yes').click()");
    await page.see("state.settings.plainSignIn === false");

    // A page without encryption that is still open somewhere else signs itself out.
    const settings = on => page.run(`call('settings', { method: 'PUT', body: { plainSignIn: ${on} } }).then(() => true)`);
    await settings(true);
    await go(page, onWifi(s.url) + "/admin.html", "typeof state === 'object' && state !== null");
    await page.run("(() => { const f = fetch; window.fetch = (u, o = {}) => f(u, { ...o, headers: { ...o.headers, 'X-Forwarded-For': '192.168.1.77' } }); })()"); // as Caddy passes it on
    await switchOff(s);
    await page.see("state === null && document.getElementById('signin').hidden === false", "signed out");
    await page.see("document.getElementById('plain').hidden === false");
    await page.see("document.getElementById('code-box').hidden", "no place to type the code");
    assert.equal(await page.run("document.getElementById('signin-go').hidden"), true);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await s.stop(); }
});
