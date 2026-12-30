// The Family setup in a real browser with a fake gateway: nothing opens without a yes, who is home follows the board
// and the home area, and the open page shows the names, never where home is.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify;
let server, gateway, page, crew, folder;
const { shows, signIn, text, type, click } = driver(() => page);
const tap = what => page.run(`document.querySelector(${js(what)}).click()`);
const say = (name, words) => gateway.text(crew, { member: memberKey(name), name }, words);
const kept = file => JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
const wall = async () => (await fetch(server.url + "/api/live/v1/home")).json();
const post = (at, body, headers = {}) => fetch(server.url + "/api/admin/v1/home/" + at, { method: "POST", headers: { "Content-Type": "application/json", "X-MeshTrail-Admin": "1", ...headers }, body: js(body) });
const rowShows = (name, words) => page.see(`(document.querySelector('#board-list tr[data-home=${js(name)}]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${js(words)})`, name + ": " + words);
const title = words => page.see(`document.getElementById('board-title').textContent === ${js(words)}`, "the title " + words);

before(async () => {
  if (skip) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-home-"));
  server = await startServer({ folder });
  gateway = new FakeGateway({ server: server.url, name: "Cabin", positionGroups: true });
  crew = gateway.addGroup("Family", "optional", ["Ana", "Jonah"]);
  // A radio that was off for hours: grey at home, not a report.
  crew.members.find(m => m.name === "Ana").heardAt = Date.now() - 3 * 3600000;
  await gateway.connect();
  page = await openPage(server.url + "/admin.html", { width: 1440, height: 900 });
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("it starts as Who is out; the open pages have nothing, and nobody sets it up without signing in", { skip }, async () => {
  assert.deepEqual(await wall(), { shown: false });
  for (const [at, body] of [["setup", { setup: "family", people: [], evening: null, open: true }], ["open", { on: true }], ["in", { id: memberKey("Ana") }]]) assert.equal((await post(at, body)).status, 401, at);
  await signIn(server.code);
  await page.see("!document.getElementById('live').hidden && document.getElementById('tab-board').textContent.trim() === 'Who is out'", "the map first");
});

test("setting up a family: who, until when, and who may see it, which has no answer ready", { skip }, async () => {
  await page.run("showTab('settings')");
  await click("use-family");
  await shows("family-people", "Jonah");
  assert.equal(await page.run("[...document.querySelectorAll('#family-people [aria-pressed=true]')].map(b => b.textContent).join()"), "Ana,Jonah", "the people in the groups are suggested");
  await type("family-others", "Cy, Gran");
  await tap("#family-go");
  await shows("family-note", "Choose who may see who is home.");
  assert.equal(await page.run("state.setup"), "general", "nothing happened yet");
  await tap("[name=family-open][value=no]");
  await tap("#family-go");
  await title("Everyone is home");
  assert.equal(await text("tab-board"), "Home");
  assert.deepEqual(await wall(), { shown: false }, "not on the open page");
  assert.deepEqual([kept("household.json").Values.Setup, kept("household.json").Values.People.map(p => p.Name).join()], ["family", "Ana,Jonah,Cy,Gran"]);
});

test("a radio that is off is grey, not reported", { skip }, async () => {
  await rowShows("Ana", "Heard 3 h ago");
  assert.equal(await page.run("attention().some(i => /last heard/.test(i.title))"), false);
  assert.equal((await text("heard")).includes("heard"), false);
  await rowShows("Cy", "No radio");
});

test("out by the button, without a radio, and home again by hand", { skip }, async () => {
  await page.run("byKey(document, 'go-' + residents().find(p => p.name === 'Cy').id).click()");
  await type("out-where", "Football");
  await tap("#out-go");
  await title("3 home, 1 out");
  await rowShows("Cy", "Football");
  await rowShows("Cy", "Back by");
  await page.run("byKey(document, 'in-' + residents().find(p => p.name === 'Cy').id).click()");
  await title("Everyone is home");
  assert.equal(kept("trips.json").Trips.at(-1).BackUtc !== null, true, "the line is closed");
});

test("the home area: chosen on the map, and a radio that left and is back is home by itself", { skip }, async () => {
  await click("home-area");
  await page.see("document.getElementById('area-dialog').open", "the dialog");
  assert.equal(await page.run("document.getElementById('area-save').disabled"), true, "no spot yet");
  await page.run("areaFromMap({ type: 'pick', lat: 10, lon: 20 })");
  await tap("#area-save");
  await page.see("!document.getElementById('area-dialog').open && state.home.area?.metres === 200", "saved");
  say("Jonah", "Out");
  await title("3 home, 1 out");
  gateway.positionIn(crew, "Jonah", 10.02, 20.02);
  await until(() => kept("household.json").Values.People.find(p => p.Name === "Jonah").AwayUtc, "their radio left");
  await rowShows("Jonah", "Back by");
  gateway.positionIn(crew, "Jonah", 10.0002, 20.0002);
  await title("Everyone is home");
  await rowShows("Jonah", "Home");
  assert.equal(kept("trips.json").Trips.at(-1).Confirmed, "area");
  await shows("board-list", "Back in the last day");
});

test("left without a word: out all the same, and the evening names them", { skip }, async () => {
  gateway.positionIn(crew, "Jonah", 10.03, 20.03);
  await rowShows("Jonah", "radio left at");
  const now = new Date(Date.now() - 120000), at = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  await page.run(`void homeAct('evening', { evening: eveningOf(${js(at)}) })`);
  await shows("home-top", "Not in at");
  await shows("home-top", ": Jonah.");
  assert.equal(await page.run("attention().find(i => i.title.startsWith('Not in at'))?.detail"), "Jonah is still out.");
  assert.equal(await text("bars"), "", "no alarm, no sound");
});

test("the fridge line, and what somebody is typing stays", { skip }, async () => {
  await type("fridge", "Pie at 7");
  await page.run("refresh()");
  assert.equal(await page.run("document.getElementById('fridge').value"), "Pie at 7");
  await tap("#fridge-save");
  await until(() => kept("household.json").Values.Fridge?.Text === "Pie at 7", "it is up");
  await page.see("document.getElementById('fridge-save').disabled", "saved");
});

test("what is typed while the fridge is being saved stays, and two buttons at once both count", { skip }, async () => {
  await type("fridge", "Pie at 8");
  await page.run("document.getElementById('fridge-form').requestSubmit(); document.getElementById('fridge').value = 'Pie at 8, bring cream'");
  await until(() => kept("household.json").Values.Fridge?.Text === "Pie at 8", "the first is up");
  await page.see("!document.getElementById('fridge-save').disabled && document.getElementById('fridge').value === 'Pie at 8, bring cream' && document.getElementById('fridge').getAttribute('data-saved') === 'Pie at 8'", "the rest can be saved");
  await type("fridge", "Pie at 7");
  await tap("#fridge-save");
  await until(() => kept("household.json").Values.Fridge?.Text === "Pie at 7", "back to the first line");
  assert.deepEqual(await page.run("Promise.all([homeCall('add', { id: '', name: 'Lou', untilUtc: null }), homeCall('add', { id: '', name: 'Max', untilUtc: null })])"), [null, null]);
  assert.deepEqual(kept("household.json").Values.People.slice(-2).map(p => p.Name), ["Lou", "Max"]);
  // Two in a row, and the first goes wrong: that stays to be read.
  await page.run("Promise.all([homeAct('fridge', { text: 'x'.repeat(200) }, 'Up.'), homeAct('fridge', { text: 'Pie at 7' }, 'Up.')])");
  await shows("notice", "The server could not use that.");
  await page.run("homeAct('fridge', { text: 'Pie at 7' }, 'Up.')");
  await shows("notice", "Up.");
  await page.run("Promise.all(residents().slice(-2).map(p => homeCall('remove', { id: p.id })))");
  assert.equal(kept("household.json").Values.People.length, 4);
});

test("on the open page only after a yes: names, not where home is", { skip }, async () => {
  await page.run("showTab('settings')");
  await click("home-open");
  await shows("confirm-body", "the house is empty");
  await tap("#confirm-no");
  await page.see("document.querySelector('[data-key=home-open]')?.checked === false", "no is no");
  await page.run("refresh()");
  assert.deepEqual(await wall(), { shown: false });
  const hears = async () => (await (await fetch(server.url + "/api/live/v1/positions")).json()).people.map(p => p.hears);
  assert.deepEqual(await hears(), [true], "until then the open map does not tell that this is a family");
  await click("home-open");
  await tap("#confirm-yes");
  await until(async () => (await wall()).shown, "it shows");
  assert.deepEqual(await hears(), [false], "then nobody is shown as missing");
  const answer = await wall(), raw = js(answer).replace(/\d{4}-\d\d-\d\dT[\d:.]+/g, ""); // a time may hold "20.0"
  assert.deepEqual(answer.people.map(p => p.name + (p.home ? " home" : " out")), ["Ana home", "Jonah out", "Cy home", "Gran home"]);
  for (const secret of ["lat", "lon", "area", "metres", "10.0", "20.0", memberKey("Ana")]) assert.equal(raw.toLowerCase().includes(secret), false, secret);
  assert.equal(server.output().match(/Jonah|Pie at|Gran\b/), null, "and nothing of it is logged");
});

test("the wall screen: big, plain, and the server's own screen keeps its sign of life", { skip }, async () => {
  const open = await openPage(server.url + "/map.html#kiosk", { width: 1280, height: 800 });
  try {
    await open.see("!document.getElementById('home').hidden", "home and out");
    const words = await open.run("document.getElementById('home').innerText.replace(/\\s+/g, ' ')");
    assert.match(words, /3 home, 1 out Not in at .+: Jonah/);
    assert.match(words, /Home Ana, Cy and Gran On the fridge Pie at 7/);
    assert.equal(await open.run("parseFloat(getComputedStyle(document.querySelector('.count')).fontSize) > 70"), true, "read from across the room");
    await open.see("/TSK-\\d+/.test(document.title)", "the sign of life");
    assert.equal(await open.run("document.documentElement.scrollWidth <= innerWidth"), true);
    // Somebody at home who calls is on top, and is not called out. A crowd fits: smaller, then the last ones as a number.
    const crowd = async (n, w) => {
      await open.run(`(() => { const now = Date.now(), t = m => new Date(now + m * 60000).toISOString(); window.askServer ??= window.fetch;
        window.fetch = (url, how) => String(url).includes('/v1/home') ? Promise.resolve(new Response(JSON.stringify({ shown: true, serverTimeUtc: t(0), eveningAt: '18:00', eveningUtc: t(-60), fridge: { text: 'Pie at 7', atUtc: t(-90) },
          people: [{ id: 'x', name: 'Ana', home: true, sinceUtc: t(-60), byRadio: false, assistance: true }, ...Array.from({ length: ${n} }, (_, i) => ({ id: 'p' + i, name: 'Person ' + i, home: false, sinceUtc: t(-60), byRadio: false, where: 'Ridge', backByUtc: t(i ? 60 + i : -60), stage: i ? 'out' : 'late', assistance: false }))] }))) : window.askServer(url, how); })()`);
      await open.run("document.getElementById('home').removeAttribute('data-now'); showHome()");
      await open.see(`document.getElementById('home').innerText.includes(${js(w)})`, w);
      return open.run("(() => { const b = document.getElementById('home'); return { first: b.querySelector('.outs li').innerText.replace(/\\s+/g, ' '), second: b.querySelectorAll('.outs li')[1].innerText, fits: b.scrollHeight <= b.clientHeight + 1, shown: b.querySelectorAll('.outs li:not(.more)').length, more: b.querySelector('.more')?.textContent ?? '', even: b.querySelector('.even').textContent }; })()");
    };
    const few = await crowd(2, "1 home, 2 out"), many = await crowd(23, "1 home, 23 out");
    assert.match(few.first, /Ana Needs assistance Home$/);
    assert.deepEqual([few.fits, few.shown, few.more, many.fits], [true, 3, "", true], js({ few, many }));
    assert.match(many.second, /Person 0/, "who is late stays in sight");
    assert.equal(many.more, `and ${24 - many.shown} more`);
    assert.match(many.even, /Person 0, .+ and 19 more$/);
    // Bars on top take room; at the next look it fits again.
    await open.run("document.querySelector('.screen').style.height = '600px'; showHome()");
    assert.equal(await open.run("(() => { const b = document.getElementById('home'); return b.clientHeight < 600 && b.querySelectorAll('.outs li:not(.more)').length; })()") < many.shown, true, "fewer rows, not cut off");
    await open.run("document.querySelector('.screen').style.height = ''");
    await open.run("window.fetch = window.askServer");
    // Taken back: at the next look it is the map again.
    await page.run("void homeAct('open', { on: false })");
    await until(async () => !(await wall()).shown, "closed");
    await open.run("showHome()");
    await open.see("document.getElementById('home').hidden && !document.getElementById('home').textContent && !document.body.classList.contains('family')", "the map again");
    assert.deepEqual(open.errors, []);
  } finally { await open.close(); }
});

test("on a phone every name has the full width, and every button its text", { skip }, async () => {
  await page.run("showTab('board')");
  await page.size(390, 844);
  const rows = await page.run("[...document.querySelectorAll('.hm tr')].map(r => { const c = [...r.cells].map(x => x.getBoundingClientRect()); const b = r.querySelector('.ac .btn'); return [Math.round(c[0].width), c[0].bottom <= c[3].top + 1 && b.scrollWidth <= b.clientWidth]; })");
  assert.equal(rows.every(([wide, above]) => wide > 370 && above), true, js(rows));
  assert.equal(await page.run("document.documentElement.scrollWidth <= innerWidth"), true);
  await page.size(1440, 900);
  await page.run("showTab('settings')");
});

test("a visitor: after their last day there is a reminder, and they are not removed by themselves", { skip }, async () => {
  await click("person-add");
  await type("person-others", "Sam");
  await type("person-until", "2020-01-01");
  await tap("#person-go");
  await shows("person-note", "That day has passed.");
  await page.run("document.getElementById('person-until').value = ''");
  await tap("#person-go");
  await shows("household", "Sam");
  await page.run("state.home.people.at(-1).untilUtc = new Date(Date.now() - 86400000).toISOString(); render()");
  assert.match(await page.run("attention().find(i => i.title.startsWith('Sam was staying until'))?.detail ?? ''"), /Remove them from the household list/);
  await page.run("refresh()");
});

test("ready-made texts fill the box, and are not sent by the click", { skip }, async () => {
  await page.run("showTab('messages')");
  await page.see("document.querySelector('.quick .chip')", "the chips");
  const sent = await page.run("state.sent.length");
  await page.run("[...document.querySelectorAll('.quick .chip')].find(c => c.textContent === \"Dinner's ready\").click()");
  assert.equal(await page.run("document.querySelector('.feeds .cmp input').value"), "Dinner's ready");
  assert.equal(await page.run("document.querySelectorAll('.quick .chip').length"), 0, "out of the way");
  assert.equal(await page.run("state.sent.length"), sent);
});

test("signed out, nothing about the household stays in the page", { skip }, async () => {
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  assert.equal(await page.run("[...document.querySelectorAll('[id]')].filter(n => /Jonah|\\bGran\\b|Pie at/.test(n.outerHTML + (n.value ?? ''))).map(n => n.id).join()"), "");
  await signIn(server.code);
  await page.see("state && !document.getElementById('settings').hidden || !document.getElementById('messages').hidden || !document.getElementById('board').hidden", "back");
});

test("after signing in without a link, Home is the first page", { skip }, async () => {
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  await page.run("history.replaceState(null, '', location.pathname)");
  await signIn(server.code);
  await page.see("!document.getElementById('board').hidden && document.getElementById('board-title').textContent !== 'Who is out'", "Home first");
});

test("back to Who is out: closed, and the list is kept", { skip }, async () => {
  await page.run("void homeAct('open', { on: true })");
  await until(async () => (await wall()).shown, "open once more");
  await page.run("showTab('settings'); showSet('use')");
  await click("use-general");
  await shows("confirm-body", "stops showing who is home");
  await tap("#confirm-yes");
  await page.see("state.setup === 'general'", "changed");
  assert.deepEqual(await wall(), { shown: false });
  assert.equal(await text("tab-board"), "Who is out");
  assert.equal(kept("household.json").Values.People.length, 5);
  assert.deepEqual(page.errors, []);
});
