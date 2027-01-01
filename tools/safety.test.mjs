// What must not be missed, in a real browser with a fake gateway: "Need assistance" on every screen until
// someone has it, no radio, and a wrong clock. And what the open pages may not say.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const CALL = "Need assistance", js = JSON.stringify;
let server, gateway, page, open, crew, home, folder;
const { press, shows, signIn, text } = driver(() => page);
const say = (group, name, words = CALL) => gateway.text(group, { member: memberKey(name), name }, words);
const bars = () => text("bars");
const openList = () => open.run("[...document.querySelectorAll('#people li')].map(li => li.className.split(' ')[0].replace('stale', '') + ' ' + li.querySelector('.who').textContent)");
const openBar = async () => { await open.run("refreshPeople()"); return open.run("document.getElementById('bars').textContent"); };
// The server's answer with something changed in it, instead of waiting for it to happen.
const pretend = change => page.run(`(() => { window.real ??= call; call = async (path, options) => { const answer = await real(path, options); if (path === 'gateway/state') (${change})(answer); return answer; }; return refresh(); })()`);

before(async () => {
  if (skip) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-safety-"));
  fs.writeFileSync(path.join(folder, "alarms.json"), "{"); // damaged before the start
  server = await startServer({ folder });
  gateway = new FakeGateway({ ...await server.trust("Barn"), name: "Barn", positionGroups: true, directMessages: true });
  home = gateway.addGroup("Home", "optional", ["Ana", "Quillon"]);
  crew = gateway.addGroup("Trail crew", "optional", ["Sam", "Zephyrine"]);
  crew.members.find(m => m.name === "Sam").heardAt = Date.now() - 50 * 60000;
  await gateway.connect();
  gateway.positionIn(crew, "Zephyrine", 10.017, 20.022, 240);
  gateway.positionIn(home, "Ana", 10.002, 20.003, 60);
  page = await openPage(server.url + "/admin.html", { width: 1280, height: 800 });
  open = await openPage(server.url + "/map.html", { width: 1000, height: 700 });
  await open.see("document.getElementById('gateway').textContent === 'Gateway connected.'", "the map page");
});
after(async () => { await page?.close(); await open?.close(); await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("signed out, and on the open pages: that someone does, and on the map who it is when it shows them anyway", { skip }, async () => {
  assert.equal(await openBar(), "");
  const sent = say(crew, "Zephyrine");
  await until(() => gateway.acks.has(sent.id), "the ack");
  const only = "Someone needs assistance. Sign in to see who and where.";
  assert.equal(await openBar(), "Someone needs assistance. Shown in red on this page. Sign in to see every call and to answer.");
  assert.deepEqual(await openList(), ["call Zephyrine", " Ana"], "on top of the list");
  await page.run("watchOpen()");
  assert.equal(await bars(), only);
  for (const at of ["positions"]) {
    const answer = await (await fetch(server.url + "/api/live/v1/" + at)).json();
    assert.equal(answer.assistance, true);
    assert.deepEqual(Object.keys(answer.radio), ["lostUtc", "sinceStart", "partUtc"]);
    delete answer.people; // the one on the map is there anyway
    assert.equal(/zephyrine|trail crew|barn"?:/i.test(js(answer)) || js(answer).includes(memberKey("Zephyrine").slice(0, 8)) || js(answer).includes(crew.id), false, at + ": " + js(answer));
  }
  assert.equal((await fetch(server.url + "/api/admin/v1/alarms/confirm", { method: "POST", headers: { "Content-Type": "application/json", "X-MeshTrail-Admin": "1" }, body: js({ id: "1", count: "1" }) })).status, 401);
});

test("signed in: who, where and since when, on every page, with a sound that can be muted", { skip }, async () => {
  await signIn(server.code);
  await shows("bars", "Zephyrine needs assistance In Trail crew at");
  await shows("bars", "Last place 4 min ago.");
  assert.match(await page.run("document.title"), /Zephyrine needs assistance$/);
  assert.equal(await text("say"), "Zephyrine needs assistance");
  for (const tab of ["people", "messages", "gateway", "settings", "live"]) {
    await page.run(`showTab(${js(tab)})`);
    assert.equal(await page.run("(r => r.height > 30 && r.top === 0 && r.width === innerWidth)(document.getElementById('bars').getBoundingClientRect())"), true, tab);
  }
  await page.run("ring()");
  await page.see("audio?.state === 'running'", "the sound");
  await press("Mute here");
  await press("Turn on sound");
  await press("Mute here");
  assert.equal(await page.run("(() => { let n = 0; const real = audio.createOscillator; audio.createOscillator = function () { n++; return real.call(this); }; ring(); audio.createOscillator = real; return n; })()"), 0, "quiet here");
  await press("Show on map");
  await shows("selected", "Zephyrine");
  // On a phone too it is the map that shows, not only their card below it.
  await page.size(390, 844);
  await page.run("select(null); showTab('messages')");
  await press("Show on map");
  assert.equal(await page.run("(() => { const map = document.getElementById('map-frame').getBoundingClientRect(), y = (map.top + map.bottom) / 2; return document.elementFromPoint(map.left + map.width / 2, y)?.id; })()"), "map-frame", "the middle of the map, where they are, is in view");
  // A warning in the top bar has the room to itself; how long the server is up is on the Server page too.
  const bar = "(() => { const box = n => n.getBoundingClientRect(), up = document.getElementById('uptime'); return !up.offsetWidth || box(document.getElementById('heard').lastElementChild ?? document.getElementById('heard')).right <= box(up).left; })()";
  assert.equal(await page.run("put('heard', el('button', { className: 'bad' }, 'No Gateway connected')); " + bar), true, "nothing in the top bar is drawn over something else");
  await page.run("render()");
  await page.size(1280, 800);
});

test("whoever needs assistance is on top of every list, however it is sorted", { skip }, async () => {
  const rows = id => page.run(`[...document.querySelectorAll('#${id} tbody tr')].map(r => (r.classList.contains('call') ? '! ' : '') + r.dataset.person)`);
  await page.run("select(null); showTab('live')");
  for (const by of ["need", "group", "far", "name"]) {
    await page.run(`sort = ${js(by)}; render()`);
    const list = await rows("live-table");
    assert.deepEqual([list[0], list.length, list.filter(x => x.startsWith("!")).length], ["! Zephyrine", 4, 1], by);
  }
  // Also when only another group is chosen for the map; the map in it is told the same.
  const told = () => page.run("(() => { const w = document.getElementById('map-frame').contentWindow; return { calls: w.eval('groups').calls, people: w.eval('shown').people.map(p => (p.call ? '! ' : '') + p.name) }; })()");
  await page.run(`without.map.add(${js(crew.id)}); render()`);
  assert.deepEqual(await rows("live-table"), ["! Zephyrine", "Ana", "Quillon"]);
  await page.see("document.getElementById('map-frame').contentWindow.eval('groups')?.show.length === 1", "the map knows the choice");
  assert.deepEqual(await told(), { calls: [memberKey("Zephyrine").slice(0, 8)], people: ["! Zephyrine", "Ana"] });
  await page.run("without.map.clear(); sort = 'need'; showTab('people'); openGroupTab(EVERYONE)");
  assert.equal((await rows("groups"))[0], "! Zephyrine");
  await page.run("showTab('live'); direct = { people: [], chats: [{ member: state.positions.find(p => p.name === 'Ana').member, last: 'Hi', theirs: true, unread: 0 }, { member: state.alarms[0].member, last: 'Hello', theirs: true, unread: 0 }] }; renderMessages()");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#chat-people > button')].map(b => b.className + ' ' + b.querySelector('b').textContent + ': ' + b.querySelector('small').textContent)"), ["call Zephyrine: Needs assistance", " Ana: Hi"]);
});

test("on the map they cannot be missed: first, large, named, and brought into view once", { skip }, async () => {
  const seen = await open.run(`(() => {
    const moves = [];
    let view = () => true;
    window.view = () => view;
    map = { remove() {}, project: ([x, y]) => ({ x, y }), getZoom: () => 11, getBounds: () => ({ contains: at => view(at) }), fitBounds: (box, options) => moves.push([box, options.maxZoom]) };
    window.realMarker = maplibregl.Marker;
    maplibregl.Marker = class { constructor({ element }) { this.element = element; } setLngLat() { return this; } addTo() { document.body.append(this.element); return this; } getElement() { return this.element; } remove() { this.element.remove(); } };
    const draw = (...calling) => drawPeople({ people: Array.from({ length: 40 }, (_, i) => ({ id: "p" + i, name: "P" + String(i).padStart(2, "0"), lat: 300, lon: 300 + i % 3, assistance: calling.includes(i) })) });
    const top = () => document.querySelector(".spot .person");
    draw();
    const before = [top().className, moves.length];
    draw(33);
    const first = [top().className, top().querySelector("span").textContent, document.querySelectorAll(".person.call").length, moves.length];
    const mark = top().querySelector(".av").getBoundingClientRect(), other = document.querySelector(".person:not(.call) .av").getBoundingClientRect();
    const size = [mark.width > other.width, getComputedStyle(top().querySelector(".av")).backgroundColor, getComputedStyle(top().closest(".spot")).zIndex, getComputedStyle(top().querySelector(".av"), ":before").pointerEvents];
    view = () => false;
    draw(33); draw(33);
    const old = moves.length;
    draw(33, 7); draw(33, 7);
    const second = moves.slice();
    // Others all around, so there is no room for a name: theirs shows anyway.
    const ring = [[0, 0, true], [45, 0], [-45, 0], [90, 0], [-90, 0]].map(([x, y, call], i) => ({ id: "r" + i, name: "Someone " + i, x: 400 + x, y: 400 + y, call: Boolean(call), groups: [] }));
    const lay = list => layOut(list.map(([name, x, y, call]) => ({ id: name, name, x, y, call: Boolean(call), groups: [] })));
    const said = list => lay(list).filter(s => s.people.some(p => p.call)).map(s => s.people.map(p => p.name).join("+") + " " + s.side).sort();
    const side = [said(ring.map(p => [p.name, p.x, p.y, p.call])), said([["Ana", 300, 300, 1], ["Bo", 350, 300, 1], ["Cy", 255, 300], ["Di", 395, 300]]), said([["Ana", 300, 300, 1], ["Bo", 395, 300, 1], ["Cy", 490, 300, 1]])];
    // Seven who need assistance at one place, among others: all seven by name.
    drawPeople({ people: Array.from({ length: 12 }, (_, i) => ({ id: "z" + i, name: "Z" + i, lat: 300, lon: 300, assistance: i > 4 })) });
    const seven = [document.querySelectorAll(".person.call").length, document.querySelector(".more").textContent];
    // Anywhere on the map: named and inside it, and hardly ever touching when three are close together.
    map.getContainer = () => ({ clientWidth: 1000, clientHeight: 700 });
    window.realWidth = textWidth; textWidth = text => text.length * 8; // the same on every computer, whatever its letters
    let seed = 11, wrong = 0, touch = 0; const next = n => (seed = seed * 16807 % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const spots = lay(Array.from({ length: 3 + next(30) }, (_, i) => ["Q" + i, 60 + next(880), 80 + next(540), i < 3])).filter(s => s.people.some(p => p.call));
      const boxes = spots.map(s => boxOf(s, s.side));
      if (spots.some(s => !s.side) || boxes.some(b => b.left < 0 || b.right > 1000 || b.top < 0 || b.bottom > 700)) wrong++;
      if (boxes.some((a, i) => boxes.some((b, j) => i < j && meet(a, b)))) touch++;
    }
    // In the corners, alone and with others: the side of which most can be read.
    const corners = [[980, 20], [20, 20], [980, 690], [20, 690], [970, 90]].map(([x, y], i) => said([["Ana", x, y, 1], ...(i < 4 ? [] : ["Bo", "Cy", "Di", "Ed", "Flo"].map(n => [n, x, y]))]).map(s => s.split(" ")[1]).join());
    delete map.getContainer; textWidth = window.realWidth;
    // Had: the map goes back to everyone, but not when somebody moved it; the server's own screen to the whole area.
    const back = [];
    window.realFit = fitPeople; fitPeople = again => again && back.push("everyone"); whole = "whole";
    draw(3); draw(); draw(3); lookedAround = true; draw(); lookedAround = false;
    const at = moves.length; history.replaceState(null, "", "#kiosk"); draw(3); draw(); back.push(moves.at(-1)[0], moves.length - at); history.replaceState(null, "", location.pathname);
    fitPeople = window.realFit;
    draw();
    const after = document.querySelectorAll(".person.call").length;
    clearMarks();
    return { before, first, size, old, second, side, seven, wrong, touches: touch > 15, corners, back, after };
    function clearMarks() { for (const m of markers.values()) m.remove(); markers.clear(); maplibregl.Marker = window.realMarker; map = null; }
  })()`);
  assert.deepEqual(seen, { before: ["person", 0], first: ["person call", "P33Needs assistance", 1, 0], size: [true, "rgb(201, 40, 26)", "4", "none"],
    old: 0, second: [[[[300, 300], [301, 300]], 13]], side: [["Someone 0+Someone 1+Someone 2 right"], ["Ana+Bo+Di right"], ["Ana left", "Bo over", "Cy right"]],
    seven: [7, "and 5 more"], wrong: 0, touches: false, corners: ["left", "right", "left", "right", "left"], back: ["everyone", "whole", 2], after: 0 });
  await open.run("refreshPeople()");
});

test("asked again: it sounds again, and an answer to the first one does not count", { skip }, async () => {
  const id = await page.run("state.alarms[0].id");
  say(crew, "Zephyrine");
  await shows("bars", "asked 2 times since");
  await page.see("[...document.querySelectorAll('#bars button')].some(b => b.textContent === 'Mute here')", "it sounds again");
  await page.run(`confirmAlarm(${id}, 1)`);
  await shows("notice", "They asked again just now");
  assert.match(await bars(), /Zephyrine/);
});

test("the open map does not say who when their group is kept from it, or everyone is", { skip }, async () => {
  const has = async () => { const answer = await (await fetch(server.url + "/api/live/v1/positions")).json(); return [answer.assistance, answer.people.filter(p => p.assistance).map(p => p.name), js(answer).includes("Zephyrine")]; };
  const settings = body => page.run(`call('settings', { method: 'PUT', body: ${js(body)} })`);
  assert.deepEqual(await has(), [true, ["Zephyrine"], true]);
  // Also shared in a group that the open map shows, but asked in the other.
  gateway.positionIn(home, "Zephyrine", 10.018, 20.021, 5);
  await settings({ readOnlyMap: { group: crew.id, on: false } });
  assert.deepEqual((await has()).slice(0, 2), [true, []]);
  assert.equal(await openBar(), "Someone needs assistance. Sign in to see who and where.");
  gateway.gone(home, "Zephyrine");
  await until(async () => !(await has())[2], "their place is gone");
  await settings({ readOnlyMap: { group: crew.id, on: true } });
  assert.deepEqual(await has(), [true, ["Zephyrine"], true]);
});

test("it is still there after a restart, until someone has it", { skip }, async () => {
  await gateway.disconnect();
  await server.stop();
  await open.run("refreshPeople()");
  await open.run("refreshPeople()");
  assert.match(await open.run("document.getElementById('bars').textContent"), /^Someone needs assistance\..*This page lost the server at .* Places are old\.$/, "the server is gone; nobody said they have it");
  server = await startServer({ folder });
  gateway.server = server.gatewayUrl;
  await gateway.connect();
  await Promise.all([page.close(), open.close()]);
  page = await openPage(server.url + "/admin.html", { width: 1280, height: 800 });
  open = await openPage(server.url + "/map.html", { width: 1000, height: 700 });
  await signIn(server.code);
  await shows("bars", "Zephyrine needs assistance");
  await press("Clear");
  await page.run("document.getElementById('confirm-yes').click()");
  await page.see("document.getElementById('bars').textContent === ''", "no bar");
  await shows("lately", "Zephyrine needed assistance at");
  assert.equal(await page.run("document.title"), "MeshTrail Server admin");
  assert.equal(await openBar(), "");
  assert.equal(await page.run("openAlarms().length"), 0);
});

test("asked in a private text: an alarm for admins, and not a word on the open pages", { skip }, async () => {
  const before = await (await fetch(server.url + "/api/live/v1/positions")).json();
  const sent = gateway.directText(home, "Quillon", CALL);
  await until(() => gateway.acks.has(sent.id), "the ack");
  await shows("bars", "Quillon needs assistance In a private message at");
  await shows("bars", "No place known.");
  const now = await (await fetch(server.url + "/api/live/v1/positions")).json();
  assert.deepEqual([now.assistance, now.people, Object.keys(now)], [false, before.people, Object.keys(before)]);
  assert.equal(await openBar(), "");
  for (const secret of ["Quillon", memberKey("Quillon"), CALL]) assert.equal(server.output().includes(secret), false, "the log has " + secret);
  await press("Message");
  await page.see("talk?.name === 'Quillon'", "their chat");
  await press("Clear");
  await page.run("document.getElementById('confirm-yes').click()");
  await page.see("document.getElementById('bars').textContent === ''", "no bar");
  await page.run("closeChat(); showTab('live')");
});

test("no radio: a bar says since when, and nobody is called not heard", { skip }, async () => {
  assert.equal(await page.run("state.gateways[0].hears"), false, "the server just started, so the Gateway needs time to hear everyone");
  assert.equal(await page.run("state.positions[0].hears"), false);
  assert.equal((await (await fetch(server.url + "/api/live/v1/positions")).json()).people[0].hears, false, "the map too");
  await pretend("s => { for (const g of s.gateways) g.hears = true; }");
  await page.see("/Sam was last heard 5[0-2] min ago/.test(document.getElementById('attention').innerText.replace(/\\s+/g, ' '))", "Sam was last heard 50 min ago");
  await shows("heard", "1 not heard");
  const alone = hears => page.run(`(() => { state.positions.push({ member: "f".repeat(64), hears: ${hears} }); const missing = isMissing("f".repeat(64), new Date(serverNow() - 3600000).toISOString()); state.positions.pop(); return missing; })()`);
  assert.deepEqual([await alone(true), await alone(false)], [true, false], "in no known group: the Gateway that sent their place counts");
  const since = "new Date(Date.now() - 3600000).toISOString()";
  await pretend(`s => { s.radio = { lostUtc: ${since}, sinceStart: false, part: [] }; for (const g of s.gateways) g.connected = g.hears = false; }`);
  await shows("bars", "No radio since ");
  await shows("bars", "Places are old, and no messages come in.");
  assert.equal(await page.run("document.getElementById('attention').textContent.includes('last heard')"), false, "nobody can be heard now");
  await pretend(`s => { s.radio.part = [{ name: "Ridge", sinceUtc: ${since} }]; }`);
  await shows("bars", "Ridge has been off since");
  await pretend("s => { for (const g of s.gateways) g.hears = false; }");
  await page.see("document.getElementById('bars').textContent === ''", "no bar");
  assert.equal(await page.run("document.getElementById('attention').textContent.includes('last heard')"), false, "just back: it needs time to hear everyone");
  await pretend("s => { for (const g of s.gateways) g.hears = true; }");
  await page.see("/Sam was last heard 5[0-2] min ago/.test(document.getElementById('attention').innerText.replace(/\\s+/g, ' '))", "Sam was last heard 50 min ago");
  const marked = hears => open.run(`(() => { const now = Date.now(), at = new Date(now - 3600000).toISOString(); drawPeople({ serverTimeUtc: new Date(now).toISOString(), people: [{ id: "aaaaaaaa", name: "Old", lat: 1, lon: 2, receivedAtUtc: at, heardUtc: at, hears: ${hears} }] }); return document.querySelector('#people li').className; })()`);
  assert.deepEqual([await marked(true), await marked(false)], ["stale quiet", "stale"], "the map says the same");
  const bar = data => open.run(`(() => { showBars(${js(data)}); return document.getElementById('bars').textContent; })()`);
  const at = new Date(Date.now() - 1000).toISOString();
  assert.match(await bar({ radio: { lostUtc: at, sinceStart: false, partUtc: null } }), /^No radio since .*\. Places are old, and no messages come in\.$/);
  assert.match(await bar({ radio: { lostUtc: at, sinceStart: true, partUtc: null } }), /^No radio since the server started at /);
  assert.match(await bar({ radio: { lostUtc: null, partUtc: at } }), /^Part of the radio has been off since .*\. Some places are old\.$/);
});

test("alarms that may have been lost are said", { skip }, async () => {
  await pretend("s => {}");
  await shows("attention", "Calls for assistance may have been lost");
});

test("a clock that cannot be right is said", { skip }, async () => {
  await pretend("s => {}");
  await shows("health", "same as this device");
  await pretend("s => { s.serverTimeUtc = new Date(Date.now() + 7 * 60000).toISOString(); }");
  await shows("attention", "The server's clock and this device's clock differ by 7 min");
  await shows("health", "differs from this device");
  await pretend("s => { s.clock.behindUtc = new Date(Date.now() + 3600000).toISOString(); s.clock.jumped = { atUtc: s.serverTimeUtc, seconds: -7200 }; }");
  await shows("attention", "The server's clock may be behind");
  await shows("attention", "The server's clock moved back by 2 h");
  await pretend("s => { s.clock.jumped = { atUtc: s.serverTimeUtc, seconds: 300 }; }");
  await shows("attention", "The server's clock moved ahead by 5 min");
  assert.deepEqual([page.errors, open.errors], [[], []]);
});

test("signing out takes the names off the page", { skip }, async () => {
  say(crew, "Zephyrine");
  await shows("bars", "Zephyrine");
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  await shows("bars", "Someone needs assistance");
  assert.equal(await page.run("(document.body.innerText + document.title + document.getElementById('say').textContent).includes('Zephyrine')"), false);
});
