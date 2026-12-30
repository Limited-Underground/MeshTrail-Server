// The admin screen in a real browser, against the real server and a fake dev-1 gateway.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const shots = process.env.ADMIN_SHOTS; // a folder, to keep pictures of each step
let server, gateway, page;
const js = JSON.stringify;
const shot = name => shots ? page.screenshot(`${shots}/${name}.png`) : undefined;
const { press, pick, click, shows, type, openGroup } = driver(() => page);
const family = () => [...gateway.groups.values()][0];
const write = text => page.run(`(() => { const i = columns.get(${js(family().id)}).input; i.value = ${js(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const written = () => page.run(`columns.get(${js(family().id)}).input.value`);

before(async () => {
  if (skip) return;
  server = await startServer();
  gateway = new FakeGateway({ server: server.url, name: "Barn" });
  gateway.addGroup("Family", "optional", ["Ana", "Bo", "Cy", "Dee"]);
  await gateway.connect();
  page = await openPage(server.url + "/admin.html");
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); });

test("sign in", { skip }, async () => {
  await page.see("!document.getElementById('signin').hidden", "the sign-in form");
  assert.equal(await page.run("document.getElementById('tabs').hidden"), true);
  await page.run("(() => { const m = document.getElementById('signin'); m.style.height = '300px'; m.scrollTop = 0; })()");
  assert.ok(await page.run("document.querySelector('#signin .logo').getBoundingClientRect().top") >= 0, "a short window can still reach the top of the form");
  await page.run("document.getElementById('signin').removeAttribute('style')");
  await shot("1-signin");
  await type("code", "0".repeat(64));
  await press("Sign in");
  await shows("signin-error", "not right");
  await page.run("globalThis.realFetch = fetch; globalThis.fetch = async () => new Response(JSON.stringify({ code: 'too_many_tries', waitSeconds: 240 }), { status: 429 })");
  await type("code", "0".repeat(64));
  await press("Sign in");
  await shows("signin-error", "Too many wrong codes from this device. Try again in 4 minutes.");
  await page.run("globalThis.fetch = realFetch");
  await type("code", server.code);
  await press("Sign in");
  await page.see("!document.getElementById('tabs').hidden", "the tabs");
  assert.equal(await page.run("document.getElementById('code').value"), "");
  await shows("attention", "Nothing right now.");
  await shot("2-live");
});

test("people: the roster, and nothing made up for what the gateway does not send", { skip }, async () => {
  await press("Groups");
  await shows("group-title", "Everyone");
  await openGroup("Family");
  await shows("group-details", "5 of 6, with the Gateway");
  await shows("groups", "Ana");
  const text = await page.run("document.body.innerText");
  for (const word of ["Battery", "dBm", "group key", "short code"]) assert.equal(text.includes(word), false, word);
  await shot("3-people");
});

const cellOf = (name, column) => `[...[...document.querySelectorAll('#groups tbody tr')].find(r => r.dataset.person === ${js(name)}).querySelector('[data-label=${column}]').childNodes].map(n => n.textContent.trim()).filter(Boolean).join(' ').replace(/\\s+/g, ' ')`;
const cell = (name, column, want) => page.see(`(${cellOf(name, column)}) === ${js(want)}`, `${name}, ${column}: ${want}`)
  .catch(async error => { throw new Error(error.message + ", got " + js(await page.run(cellOf(name, column)))); });

test("direction, distance and signal", { skip }, async () => {
  const people = family().members;
  people.find(m => m.name === "Ana").signal = { rssi: -87, snr: 6.5, at: Date.now() - 300000 };
  people.find(m => m.name === "Bo").signal = { rssi: -118, snr: -9 };
  people.find(m => m.name === "Cy").signal = { rssi: -99, snr: 2, at: Date.now() - 660000 };
  gateway.event("roster.changed", family()); // read the roster now, not within 15 s
  // Made-up spots around a made-up server in the sea at 10, 20.
  gateway.position("Ana", 10.01, 20.01, { heardAgo: 420 }); // 1.6 km northeast
  gateway.position("Bo", 10.0001, 20.0001);                 // 16 m away, no time given
  gateway.position("Cy", 9.5, 20, { heardAgo: 5 });         // 55.6 km south
  await cell("Dee", "Direction", "Not sharing");
  await cell("Cy", "Direction", "Set server location just now");
  await cell("Ana", "Signal", "Strong -87 dBm, 5 min ago");
  await cell("Bo", "Signal", "Very weak -118 dBm, age not known");
  await cell("Cy", "Signal", "Good -99 dBm, 11 min ago");
  await cell("Dee", "Signal", "\u2013");
  const reading = name => page.run(`(() => { const r = [...document.querySelectorAll('#groups tbody tr')].find(r => r.dataset.person === '${name}').querySelector('.reading'); return [r.classList.contains('old'), getComputedStyle(r).color]; })()`);
  const ana = await reading("Ana"), cy = await reading("Cy");
  assert.deepEqual([ana[0], cy[0], ana[1] !== cy[1]], [false, true, true], "only the old reading is grey");
  await press("Set server location");
  await page.see("!document.getElementById('settings').hidden && document.getElementById('lat').offsetParent", "the place to type it");
  await type("lat", "95");
  await type("lon", "20");
  await press("Save location");
  await shows("settings-note", "Check the coordinates");
  await type("lat", "10.0, 20.0"); // both pasted into the first box
  await page.run("document.getElementById('lat').dispatchEvent(new Event('change'))");
  assert.deepEqual(await page.run("[document.getElementById('lat').value, document.getElementById('lon').value]"), ["10.0", "20.0"]);
  await type("lat", "36,5"); // perhaps a decimal comma: asked about, not guessed
  await press("Save location");
  await shows("settings-note", "Check the coordinates");
  await type("lat", "10.0");
  await press("Save location");
  await shows("settings-note", "Saved.");
  await page.see("document.getElementById('settings-form').hidden", "the form closed");
  await shows("place", "Set on the map");
  await pick("units", "Kilometres and metres");
  await page.see("state.settings.units === 'km' && state.settings.location.lat === 10", "kilometres, and the same place");
  await shot("settings");
  // Saved meanwhile from another device: a change of units keeps the new place, and an unedited form follows.
  const put = lat => page.run(`call('settings', { method: 'PUT', body: { location: { lat: ${lat}, lon: 20 }, units: 'km', positionsAdminsOnly: false } }).then(() => true)`);
  await pick("place", "Type the coordinates");
  await put(12);
  await page.see("document.getElementById('lat').value === '12'", "an unedited form follows");
  await pick("units", "Miles and feet");
  await page.see("state.settings.location.lat === 12 && state.settings.units === 'miles'", "the newer place kept");
  await type("lat", "33");
  await put(10);
  await page.see("state.settings.units === 'km' && state.settings.location.lat === 10", "the other device's change");
  assert.equal(await page.run("document.getElementById('lat').value"), "33", "an edited form stays");
  await press("Cancel");
  assert.equal(await page.run("document.getElementById('lat').value"), "10");
  await press("Groups");
  await cell("Ana", "Direction", "1.6 km NE 7 min ago");
  assert.match(await page.run("[...document.querySelectorAll('#groups tbody tr')].find(r => r.dataset.person === 'Ana').querySelector('.arrow').style.transform"), /rotate\(4[45]deg\)/);
  await page.see(`(${cellOf("Bo", "Direction")}).startsWith("Within 30 m in the last 1")`, "Bo close by, not just now");
  assert.equal(await page.run("(() => { const s = state.settings, p = state.positions.find(x => x.name === 'Bo'); state.settings = { ...s, units: 'miles' }; const text = whereCell(p.member, 't')[0]; state.settings = s; return text; })()"), "Within 100 ft");
  await cell("Cy", "Direction", "55.6 km S just now");
  await cell("Dee", "Direction", "Not sharing");
  await shot("people");
  const open = name => page.run(`[...document.querySelectorAll('#groups .pn')].find(b => b.querySelector('.name').textContent === '${name}').click()`);
  await open("Ana");
  await shows("group-person", "1.6 km NE");
  await shows("group-person", "-87\u00a0dBm".replace("\u00a0", " "));
  await shows("group-person", "received directly from this person");
  assert.match(await page.run("document.querySelector('#group-person .needle').getAttribute('transform')"), /^rotate\(4[45] 30 30\)$/);
  await shot("person");
  await open("Cy");
  await shows("group-person", "11 min ago");
  assert.equal(await page.run("getComputedStyle(document.querySelector('#group-person .reading.old')).color"), cy[1], "grey in the details");
  await press("Close");
  assert.equal(await page.run("document.getElementById('group-person').textContent"), "");
});

test("the order of the list", { skip }, async () => {
  const names = () => page.run("[...document.querySelectorAll('#groups tbody tr')].map(r => r.dataset.person).join(' ')");
  assert.equal(await names(), "Bo Ana Cy Dee Barn", "problems first: Bo's signal is weak");
  await pick("sort-group", "Farthest first");
  assert.equal(await names(), "Cy Ana Bo Dee Barn");
  await pick("sort-group", "By name");
  assert.equal(await names(), "Ana Bo Cy Dee Barn");
  await pick("sort-group", "Problems first");
});

test("the arithmetic: compass points, units and repeated positions", { skip }, async () => {
  const around = await page.run(`[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]].map(([a, b]) => COMPASS[Math.round(bearingTo({ lat: 0, lon: 0 }, { lat: a, lon: b }) / 45) % 8]).join(' ')`);
  assert.equal(around, "N NE E SE S SW W NW");
  assert.equal(await page.run("Math.round(distanceTo({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }) / 1000)"), 22, "across the date line");
  assert.deepEqual(await page.run("[[40, 'km'], [1609.344, 'km'], [40, 'miles'], [1609.344, 'miles'], [250000, 'miles']].map(a => distanceText(...a))"), ["40 m", "1.6 km", "130 ft", "1.0 mi", "155 mi"]);
  assert.deepEqual(await page.run("[167.6, 304.8, 306, 307, 330, 804.7].map(m => distanceText(m, 'miles'))"), ["550 ft", "1,000 ft", "1,000 ft", "0.2 mi", "0.2 mi", "0.5 mi"]);
  assert.deepEqual(await page.run("[590, 610].map(s => signalCell({ rssi: -90, signalAtUtc: new Date(serverNow() - s * 1000).toISOString() })[0].className)"), ["reading", "reading old"]);
  assert.deepEqual(await page.run("[['45.7 W', 180], ['45.7W', 90], ['-12.5', 90], ['abc', 90], ['12.5 s', 90]].map(a => degrees(...a))"), [-45.7, null, -12.5, null, -12.5]);
  const at = "new Date(serverNow() - s * 1000).toISOString()";
  assert.deepEqual(await page.run(`[[10, true], [600, true], [10, false], [750, false], [4320, false]].map(([s, heardExact]) => positionAge({ heardExact, heardUtc: ${at} }))`),
    ["just now", "10 min ago", "just now", "in the last 13 min", "in the last 2 h"]);
  assert.deepEqual(await page.run(`[[10, true], [1260, true], [10, false], [1260, false], [5700, false]].map(([s, sinceKnown]) => stay({ sinceKnown, sinceUtc: ${at} }))`),
    ["Less than a minute", "21 min", "Not known yet", "At least 21 min", "At least 1 h"]);
});

test("coordinates as people copy them", { skip }, async () => {
  // Made-up places. 12 deg 34' 56.7" = 12.582417, 65 deg 43' 21" = 65.7225.
  const read = await page.run(js([["12\u00b034'56.7\"N", 90], ["12\u00b034\u203256.7\u2033 S", 90], ["12 34 56.7 n", 90], ["N 12\u00b034.5'", 90], ["65\u00b043'21\"W", 180], ["12\u00ba34\u201956.7\u201dN", 90], ["-12\u00b030'", 90],
    ["10 20", 90], ["12\u00b060'N", 90], ["12\u00b034'60\"N", 90], ["12.5\u00b030'N", 90], ["-12\u00b0S", 90], ["91\u00b0N", 90], ["12\u00b0E", 90], ["N12\u00b0N", 90], ["180\u00b000'01\"E", 180]]) + ".map(a => degrees(...a))");
  assert.deepEqual(read, [12.582417, -12.582417, 12.582417, 12.575, -65.7225, 12.582417, -12.5, null, null, null, null, null, null, null, null, null]);
  const boxes = async (id, text) => {
    await page.run("document.getElementById('lat').value = document.getElementById('lon').value = ''");
    await type(id, text);
    await page.run(`document.getElementById(${js(id)}).dispatchEvent(new Event('change'))`);
    return page.run("[document.getElementById('lat').value, document.getElementById('lon').value]");
  };
  const both = ["12.582417", "-65.7225"];
  assert.deepEqual(await boxes("lat", "12\u00b034'56.7\"N 65\u00b043'21.0\"W"), both, "both from Google Maps");
  assert.deepEqual(await boxes("lon", "12\u00b034'56.7\"N, 65\u00b043'21.0\"W"), both, "into the other box, with a comma");
  assert.deepEqual(await boxes("lat", "65\u00b043'21.0\"W 12\u00b034'56.7\"N"), both, "the other way round");
  assert.deepEqual(await boxes("lat", "12\u00b034'56.7\"N"), ["12.582417", ""], "one at a time");
  assert.deepEqual(await boxes("lon", "65\u00b043'21.0\"W"), ["", "-65.7225"], "one at a time");
  assert.deepEqual(await boxes("lat", "12\u00b099'N"), ["12\u00b099'N", ""], "what cannot be read stays");
  // A decimal comma is not a pair, also with a letter behind it: Save asks about it.
  for (const text of ["36,5", "36,5N", "20,3E", "N 36,5"]) assert.deepEqual(await boxes("lat", text), [text, ""], text);
  assert.deepEqual(await boxes("lat", "36.5N,20.25W"), ["36.5", "-20.25"]);
  await type("lat", "10");
  await type("lon", "20");
});

test("a person selected on the map, and a spot picked for the server", { skip }, async () => {
  await press("Map");
  const inMap = "document.getElementById('map-frame').contentWindow";
  await page.see(`${inMap}.eval("lastData?.people.length") === 3`, "people in the framed map");
  const choose = name => page.run(`${inMap}.eval("select(" + JSON.stringify(state.positions.find(p => p.name === '${name}').member.slice(0, 8)) + ")")`);
  await choose("Ana");
  await shows("selected", "1.6 km NE");
  assert.equal(await page.run("document.querySelectorAll('#selected .reading.old').length"), 0, "Ana's reading is recent");
  assert.equal(await page.run("document.querySelector('#live-table tr.sel').dataset.person"), "Ana", "marked in the table");
  await choose("Cy");
  await page.see("document.querySelector('#selected .reading.old')", "grey for the person selected on the map");
  assert.equal(await page.run(`${inMap}.document.getElementById('people').children.length`), 0, "one list of people, the table");
  await page.run("window.postMessage({ type: 'person', id: state.positions.find(p => p.name === 'Bo').member.slice(0, 8) }, location.origin)"); // not from the map
  await press("Server");
  await shows("selected", "").catch(() => {});
  assert.equal(await page.run("everyone().find(p => p.member === selected).name"), "Cy");
  await pick("place", "Pick on the map");
  await page.see("document.getElementById('pick-frame').contentWindow.location.hash === '#pick'", "the map to pick on");
  await page.run("window.postMessage({ type: 'pick', lat: 1, lon: 1 }, location.origin)"); // not from the frame
  await page.run("document.getElementById('pick-frame').contentWindow.eval(\"parent.postMessage({ type: 'pick', lat: 11.5, lon: 21.5 }, location.origin)\")");
  await page.see("document.getElementById('lat').value === '11.5' && document.getElementById('lon').value === '21.5'", "the picked spot");
  await press("Close the map");
  await press("Cancel");
  await press("Groups");
});

test("invite: QR, text to copy, time left, and the join", { skip }, async () => {
  await press("Invite");
  await page.see("document.getElementById('invite').open", "the invite");
  const code = family().invite.code;
  assert.equal(await page.run("document.getElementById('invite-text').value"), code);
  assert.match(await page.run("document.getElementById('invite-left').textContent"), /^Works for (3:00|2:5\d)$/);
  assert.ok(await page.run("document.getElementById('qr').width") > 300);
  await page.run("document.addEventListener('copy', () => { window.copied = String(document.activeElement.value); })");
  await press("Copy invite text");
  await page.see("document.getElementById('invite-copy').textContent === 'Copied'", "Copied");
  await shot("4-invite");
  gateway.join(family().id, "Eli");
  await shows("invite-note", "Eli joined Family. The group is full now.");
  assert.equal(await page.run("document.getElementById('invite-text').value"), "");
  await page.run("document.getElementById('invite-close').click()");
  await shows("group-notes", "This group is full.");
  assert.equal(await page.run("document.querySelector('#group-tools [data-key=invite]').disabled"), true);
});

test("messages: stops at 80 bytes and shows how far a text got", { skip }, async () => {
  await press("Messages");
  await write("\u20AC".repeat(27));
  await shows("feeds", "81 of 80 used");
  assert.equal(await page.run(`columns.get(${js(family().id)}).send.disabled`), true);
  await write("Meet at the gate");
  await press("Send to Family");
  await shows("feeds", "Meet at the gate");
  await shows("feeds", "Reached");
  assert.equal(await written(), "");
  await shot("5-messages");
});

test("a text the board did not confirm says so and is not sent twice", { skip }, async () => {
  gateway.dropResults = 1;
  await write("Road closed");
  await press("Send to Family");
  await until(() => gateway.ran.some(c => c.text === "Road closed"), "the text on the board");
  await gateway.restart();
  await shows("feeds", "May have been sent");
  assert.equal(gateway.ran.filter(c => c.text === "Road closed").length, 1);
});

test("a text that never reached the server stays in the box", { skip }, async () => {
  await write("Still here");
  for (const broken of ["Promise.reject(new TypeError('no network'))", "Promise.resolve(new Response('', { status: 502 }))"]) {
    await page.run(`window.realFetch ??= window.fetch; window.fetch = (url, o) => String(url).includes('commands') ? ${broken} : realFetch(url, o)`);
    await press("Send to Family");
    await shows("notice", "The server did not answer");
    assert.equal(await written(), "Still here");
  }
  await page.run("window.fetch = window.realFetch");
  await write("");
  assert.equal(gateway.ran.some(c => c.text === "Still here"), false);
});

test("the same text is not sent twice while the page reads the news", { skip }, async () => {
  await page.run(`window.realFetch = window.fetch; window.fetch = async (url, o) => { if (String(url).endsWith('gateway/state')) await new Promise(done => { window.go = done; }); return realFetch(url, o); }`);
  await write("Only once");
  await press("Send to Family");
  await page.see("window.go && !running", "the news on its way");
  assert.equal(await written(), "", "the box is empty before Send works again");
  await page.run("window.fetch = realFetch; go()");
  assert.equal(gateway.ran.filter(c => c.text === "Only once").length, 1);
});

test("remove says what really happens", { skip }, async () => {
  await press("Groups");
  await pick("more-group-" + memberKey("Ana"), "Remove from Family");
  const body = await page.run("document.getElementById('confirm-body').textContent");
  assert.match(body, /out of range may keep sending to Ana until their radio gets the update/);
  await shot("6-remove");
  await press("Remove Ana");
  await shows("group-details", "5 of 6");
  await page.see("!document.getElementById('groups').innerText.includes('Ana')", "Ana gone from the list");
});

test("create stops at four groups", { skip }, async () => {
  for (const name of ["Hike", "Camp", "Search"]) {
    await press("Create group");
    await page.see("document.getElementById('create-dialog').open && !document.getElementById('create-go').disabled", "the form");
    assert.match(await page.run("document.getElementById('create').innerText"), /name and the location rule can't be changed after the group is created/);
    await type("create-name", name);
    await page.run("document.getElementById('create-go').click()");
    await shows("group-title", name); // it opens
    assert.equal(await page.run("document.getElementById('create-dialog').open"), false);
  }
  await press("Create group");
  await shows("create", "All 4 places are used.");
  await shows("create", "End group");
  assert.equal(await page.run("document.getElementById('create-fields').hidden && document.getElementById('create-go').hidden"), true);
  await press("Cancel");
});

test("a text the Gateway has no room for: both reasons, and the text stays", { skip }, async () => {
  await press("Messages");
  gateway.answer = m => m.command === "group.send" ? "busy" : null;
  await write("Back at noon");
  await page.run(`columns.get(${js(family().id)}).send.click()`);
  await shows("notice", "This text was not sent. Someone may be joining: try again in 3 minutes.");
  await shows("notice", 'full of "Need assistance" texts for people out of reach');
  assert.equal(await written(), "Back at noon");
  await shot("busy");
  gateway.answer = null;
  await write("");
});

test("one announcement to several groups, and who did not get it", { skip }, async () => {
  await press("Messages");
  gateway.answer = m => m.command === "group.send" && gateway.groups.get(m.group).name === "Camp" ? "busy" : null;
  await press("Announce");
  await type("announce-text", "x".repeat(81));
  assert.equal(await page.run("document.getElementById('announce-go').disabled"), true);
  await type("announce-text", "Storm at four, come back");
  await shot("announce");
  await press("Send announcement");
  await shows("notice", "Camp did not get it");
  gateway.answer = null;
  const got = () => gateway.ran.filter(c => c.text === "Storm at four, come back").map(c => gateway.groups.get(c.group).name);
  assert.deepEqual(got(), ["Family", "Hike", "Search"]);
  assert.equal(await page.run("document.getElementById('announce').open && document.getElementById('announce-text').value"), "Storm at four, come back", "the text stays");
  await shows("announce-to", "Those that missed it");
  await press("Send announcement");
  await page.see("!document.getElementById('announce').open", "sent");
  assert.deepEqual(got(), ["Family", "Hike", "Search", "Camp"], "only to the one that missed it");
  await press("Announce");
  await pick("announce-to", "Hike");
  await type("announce-text", "Only you");
  await press("Send announcement");
  await until(() => gateway.ran.some(c => c.text === "Only you"), "the second one");
  await page.see("!running && !document.getElementById('announce').open", "sent");
  assert.equal(gateway.ran.filter(c => c.text === "Only you").length, 1);
  // Which groups show is remembered; one left out has no column.
  await pick("pick-feeds", "Camp");
  await page.run("closeMenu()");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#feeds h2')].map(h => h.textContent)"), ["Family", "Hike", "Search"]);
  await press("Groups");
});

test("ending a group: told first, then cleared", { skip }, async () => {
  await openGroup("Family");
  await pick("group-more", "End group");
  await page.see("document.getElementById('confirm').open", "the question");
  await page.run("document.getElementById('confirm-yes').click()");
  await shows("group-title", "Hike"); // on to the next one
  await shows("notice", "Family has ended.");
  await press("Create group");
  await press("Open it to clear it");
  await shows("group-notes", "This group has ended.");
  await shows("group-notes", "members have been told so far");
  await shot("7-ended");
  await press("Clear without waiting");
  await press("Clear it anyway");
  await page.see("!document.getElementById('group-tabs').innerText.includes('Family')", "Family to go");
  await shows("group-title", "Hike");
});

test("only admins see people on the map, when set", { skip }, async () => {
  const hike = [...gateway.groups.values()].find(g => g.name === "Hike");
  gateway.join(hike.id, "Ana");
  await gateway.disconnect();
  gateway.positionGroups = true; // only a position that names its group can show on the open map
  await gateway.connect();
  await page.see("everyone().some(p => p.name === 'Ana' && p.places.length)", "Ana in Hike");
  await page.run(`call('settings', { method: 'PUT', body: { readOnlyMap: { group: ${js(hike.id)}, on: true } } })`);
  gateway.positionIn(hike, "Ana", 10.01, 20.01, 60);
  const open = await openPage(server.url + "/map.html");
  try {
    await open.see("document.getElementById('people').children.length > 0", "people on the read-only map");
    await press("Server");
    await page.run("showSet('backups')");
    await shows("backup", "None yet");
    await page.run("showSet('access')");
    await click("seen");
    await page.see("state.settings.positionsAdminsOnly === true", "the setting");
    await shot("settings-seen");
    await open.run("refreshPeople()");
    assert.equal(await open.run("document.getElementById('people').children.length"), 0);
    await open.see("document.getElementById('people-empty').innerText.includes('Only admins')", "why nobody shows");
    await page.run("document.getElementById('tab-live').click()");
    await page.run("document.getElementById('map-frame').contentWindow.eval('refreshPeople()')");
    await page.see("document.getElementById('map-frame').contentWindow.eval('lastData.people.length') > 0", "people on the admin's map");
    assert.deepEqual(open.errors, []);
  } finally { await open.close(); }
});

test("gateway page, and a lost gateway", { skip }, async () => {
  gateway.join([...gateway.groups.values()].find(g => g.name === "Hike").id, "Bo");
  await page.see("everyone().some(p => p.name === 'Bo' && p.places.length)", "Bo in a group");
  gateway.send({ type: "heard", id: "h-1", node: "a1b2c3d4", rssi: -96, snr: 4, member: memberKey("Bo"), name: "Bo" });
  gateway.send({ type: "heard", id: "h-2", node: "a1b2c3d5", rssi: -112, snr: 1 });
  await press("Gateways");
  await shows("gateways", "3 of 4");
  await shows("devices", "Radio id a1b2c3d5");
  await pick("devices", "Not in a group");
  assert.equal(await page.run("document.querySelectorAll('#devices tbody tr').length"), 1, "Bo's radio is in a group");
  await gateway.disconnect();
  await shows("gateways", "Not connected");
  await press("Map");
  await shows("attention", "No Gateway is connected");
  await shot("8-lost");
  assert.deepEqual(page.errors, []);
});

test("the frame: a lost Gateway in the status bar, the bell and the side menu", { skip }, async () => {
  await shows("heard", "No Gateway connected");
  await shows("side-gateways", "Not connected");
  assert.equal(await page.run("document.querySelector('#bell-box .cnt').classList.contains('bad')"), true);
  await pick("bell", "No Gateway is connected");
  assert.equal(await page.run("document.getElementById('gateway').hidden || document.getElementById('menu').matches(':popover-open')"), false, "on to the Gateways page, menu closed");
  assert.match(await page.run("document.getElementById('now').textContent"), /\d:\d\d/);
});

test("menus: a second press closes, Escape gives the focus back, arrows move", { skip }, async () => {
  const menu = "document.getElementById('menu')", open = `${menu}.matches(':popover-open')`;
  await click("account");
  assert.equal(await page.run(open), true);
  assert.equal(await page.run("byKey(document, 'account').getAttribute('aria-expanded')"), "true");
  await page.run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
  assert.equal(await page.run("document.activeElement.textContent"), "See the public view");
  await page.run(`(() => { const b = byKey(document, 'account'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); })()`);
  await page.see(`!${open}`, "closed by a second press");
  await page.see("document.activeElement.getAttribute('data-key') === 'account' && document.activeElement.getAttribute('aria-expanded') === 'false'", "the focus back on its button");
});

test("an invite that arrives after signing out does not show", { skip }, async () => {
  await gateway.connect();
  await page.see("activeGroups().some(g => g.name === 'Hike' && g.g.connected)", "the Gateway again");
  await page.run(`window.realFetch = window.fetch; window.fetch = async (url, o) => { const r = await realFetch(url, o); if (String(url).endsWith('commands')) { await new Promise(done => { window.go = done; }); window.gone = true; } return r; }; window.go = null; void inviteTo(activeGroups().find(g => g.name === 'Hike').id)`);
  await page.see("window.go", "an answer on its way");
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  await page.run("go(); window.fetch = realFetch; new Promise(done => setTimeout(done, 200))");
  assert.deepEqual(await page.run("[document.getElementById('invite').open, document.getElementById('invite-text').value, document.getElementById('invite-title').textContent, invite, running]"), [false, "", "", null, false]);
  await type("code", server.code);
  await press("Sign in");
  await page.see("state !== null", "in again");
});

test("sign out", { skip }, async () => {
  await pick("account", "Sign out");
  await page.see("document.getElementById('uptime').hidden", "no uptime that stopped counting");
  assert.deepEqual(await page.run("['heard', 'side-gateways', 'now', 'menu'].map(id => document.getElementById(id).textContent)"), ["", "", "", ""], "nor who was heard");
  assert.equal(await page.run("document.querySelector('.strip').offsetParent"), null, "no status bar before signing in");
  await page.see("!document.getElementById('signin').hidden", "the sign-in form");
  assert.deepEqual(await page.run("[document.getElementById('lat').value, document.getElementById('groups').innerHTML, document.getElementById('selected').innerHTML, state]"), ["", "", "", null], "nothing private stays in the page");
  await page.run("(async () => { const real = call; let go; call = () => new Promise(r => { go = r; }); const late = refresh(); showSignIn(); go({ serverTimeUtc: new Date().toISOString(), settings: { location: { lat: 1, lon: 2 }, units: 'km' } }); await late; call = real; return true; })()");
  assert.deepEqual(await page.run("[state, document.getElementById('lat').value, document.getElementById('signin').hidden]"), [null, "", false], "a late answer does not bring the page back");
  assert.equal(await page.run("fetch('/api/admin/v1/gateway/state', { headers: { 'X-MeshTrail-Admin': '1' } }).then(r => r.status)"), 401);
});
