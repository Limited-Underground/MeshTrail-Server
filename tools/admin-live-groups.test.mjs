// The live map with several groups: the picker, one row per person, the marks, and the read-only switch.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify;
const frame = "document.getElementById('map-frame').contentWindow";
let server, gateway, page, home, crew;

// Stands in for the drawn map, which needs a map package: it only holds the marks.
const fakeMap = `(() => { const w = ${frame}; w.eval(\`map = { remove() {} }; maplibregl.Marker = class { constructor({ element }) { this.element = element; }
  setLngLat() { return this; } addTo() { document.body.append(this.element); return this; } getElement() { return this.element; } remove() { this.element.remove(); } }; refreshPeople()\`); return true; })()`;
const { pick, shows, openGroup, signIn } = driver(() => page);
// The table, and the marks on the map: name, colors, hollow or not.
const people = () => page.run("[...document.querySelectorAll('#live-table tbody tr')].map(r => r.dataset.person + ' | ' + r.querySelector('.c-g').textContent).sort()");
const marks = () => page.run(`[...${frame}.document.querySelectorAll('.person')].map(e => { const a = e.querySelector('.av'); return e.querySelector('span').firstChild.textContent + ' ' + ['--c', '--c2'].map(p => a.style.getPropertyValue(p).replace(/var\\(--|\\)/g, '')).filter(Boolean).join('+') + (a.classList.contains('old') ? ' old' : ''); }).sort()`);
const same = async (read, want, what) => {
  await page.run(`${frame}.eval('refreshPeople()')`);
  for (let i = 0; i < 100; i++) { if (js(await read()) === js(want)) return; await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual(await read(), want, what);
};
const picked = () => page.run("document.getElementById('map-pick').textContent");

before(async () => {
  if (skip) return;
  server = await startServer();
  gateway = new FakeGateway({ server: server.url, name: "Barn" });
  home = gateway.addGroup("Home", "optional", ["Ana", "Marko"]);
  await gateway.connect();
  page = await openPage(server.url + "/admin.html");
  await signIn(server.code);
  await page.see(`${frame}?.document.readyState === 'complete' && ${frame}.document.getElementById('people') && state?.gateways[0]?.groups?.length === 1`, "the map and the group");
  await page.see(`${frame}.eval("busy") === false`, "the page to find that there is no map"); // its clean-up would take the stand-in away
  await page.run(fakeMap);
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); });

test("an older board: it does not say the group, so everyone who shares shows", { skip }, async () => {
  crew = gateway.addGroup("Trail crew", "optional", ["Marko", "Sam"]);
  gateway.event("roster.changed", crew);
  gateway.position("Ana", 1, 1);
  gateway.position("Sam", 2, 2);
  await page.see("allGroups().length === 2 && state.positions.length === 2", "groups and positions");
  await same(people, ["Ana | Home", "Marko | Home, Trail crew", "Sam | Trail crew"], "everyone once");
  await same(marks, ["Ana g0", "Sam g1"], "in the color of the group they are in");
  await page.run(`location.hash = '#people/${crew.id}'`);
  await shows("group-details", "doesn't say which group a position is for");
  await shows("group-details", "nobody it hears shows on the public map");
  assert.equal(await page.run("document.querySelector('#group-details .sw')"), null, "no switch that would do nothing");
  await page.run("document.getElementById('tab-live').click()");
});

test("several groups: which to show, one row for someone in two", { skip }, async () => {
  gateway.groups.delete(crew.id);
  await gateway.disconnect();
  gateway.positionGroups = true;
  await gateway.connect();
  gateway.positionIn(home, "Ana", 1, 1);
  await page.see("allGroups().length === 1 && state.positions.length === 1 && state.gateways[0].positionGroups", "the new firmware");
  await same(marks, ["Ana g0"], "one group");
  gateway.groups.set(crew.id, crew);
  gateway.event("roster.changed", crew);
  gateway.positionIn(home, "Marko", 1, 2, 300);
  gateway.positionIn(crew, "Marko", 3, 3, 0);
  gateway.positionIn(crew, "Sam", 2, 2, 1200);
  await page.see("activeGroups().length === 2 && state.positions.length === 4", "both groups");
  assert.equal(await picked(), "All groups");
  await same(people, ["Ana | Home", "Marko | Home, Trail crew", "Sam | Trail crew"], "everyone once");
  await same(marks, ["Ana g0", "Marko g0+g1", "Sam g1 old"], "each group's color; hollow when old");
  await pick("pick-map", "Home");
  await page.run("closeMenu()");
  assert.equal(await picked(), "Trail crew");
  await same(people, ["Marko | Home, Trail crew", "Sam | Trail crew"], "only this group");
  await same(marks, ["Marko g1", "Sam g1 old"], "only this group's marks");
  await pick("pick-map", "Trail crew");
  await page.run("closeMenu()");
  assert.equal(await picked(), "No groups");
  await same(marks, [], "nobody");
  await shows("live-table", "No groups are shown.");
  await pick("pick-map", "Home");
  await page.run("closeMenu()");
  await same(marks, ["Ana g0", "Marko g0"], "the other group");
  // Remembered on this device.
  await page.run("window.before = true; location.reload()").catch(() => {});
  await page.see(`!window.before && typeof state === 'object' && state !== null && ${frame}?.document.readyState === 'complete' && ${frame}.eval("busy") === false`, "the page again");
  await page.run(fakeMap);
  assert.equal(await picked(), "Home");
  await same(marks, ["Ana g0", "Marko g0"], "still Home");
});

test("chosen in the table, marked on the map, and the other way", { skip }, async () => {
  const chosen = () => page.run(`[...${frame}.document.querySelectorAll('.person.selected span')].map(n => n.firstChild.textContent).join()`);
  await page.run("[...document.querySelectorAll('#live-table .pn')].find(b => b.textContent.endsWith('Ana')).click()");
  await page.see(`${frame}.document.querySelector('.person.selected')`, "a mark");
  assert.equal(await chosen(), "Ana");
  await page.run(`[...${frame}.document.querySelectorAll('.person')].find(n => n.textContent.includes('Marko')).click()`);
  await shows("selected", "Marko Home, Trail crew");
  await page.run("select(null)");
  await page.see(`!${frame}.document.querySelector('.person.selected')`, "no mark");
});

test("the public map switch of a group", { skip }, async () => {
  const open = async () => (await (await fetch(server.url + "/api/live/v1/positions")).json()).people.map(p => p.name);
  assert.deepEqual(await open(), ["Ana", "Marko"]);
  await page.run("document.getElementById('tab-people').click()");
  await openGroup("Trail crew");
  await shows("group-details", "Only admins see where the people in this group are.");
  const key = "public-" + crew.id, on = "document.querySelector('#group-details .sw input').checked";
  assert.equal(await page.run(on), false);
  await page.run(`byKey(document, ${js(key)}).click()`);
  await page.see(`!saving && ${on} && !document.querySelector('#group-details .sw input').disabled`, "switched on");
  assert.deepEqual((await open()).sort(), ["Ana", "Marko", "Sam"]);
  await shows("group-details", "Anyone on the Wi-Fi sees who shares a position in this group.");
  // The same on the Server page.
  await page.run("document.getElementById('tab-settings').click(); showSet('access')");
  await shows("public-groups", "All groups");
  await pick("public-groups", "Trail crew");
  await page.see("!saving && document.getElementById('public-groups').textContent === 'Home'", "switched off there");
  assert.deepEqual(await page.run("[[...document.querySelectorAll('#menu .opt')].some(o => o.disabled), document.activeElement.textContent]"), [false, "Trail crew"], "the list can be used again, from the same place");
  await page.run("closeMenu(); document.getElementById('tab-live').click()");
  assert.deepEqual(await open(), ["Ana", "Marko"]);
});

test("stopped sharing, and a group that ends", { skip }, async () => {
  await pick("pick-map", "Trail crew");
  await page.run("closeMenu()");
  gateway.gone(home, "Marko");
  await page.see("state.positions.length === 3", "one position less");
  await same(marks, ["Ana g0", "Marko g1", "Sam g1 old"], "Marko shares in one group now");
  crew.state = "ended";
  gateway.event("group.ended", crew);
  await page.see("activeGroups().length === 1 && state.positions.length === 1", "one group left");
  await same(people, ["Ana | Home", "Marko | Home"], "its people went");
  await same(marks, ["Ana g0"], "and their marks");
  assert.deepEqual(page.errors, []);
});

test("people close together: every name can be read, at any zoom", { skip }, async () => {
  const lay = list => page.run(`${frame}.layOut(${js(list.map(([name, x, y]) => ({ id: name, name, x, y, groups: [] })))}).map(s => [s.people.map(p => p.name).join('+'), s.side].join(' ')).sort()`);
  assert.deepEqual(await lay([["Ana", 100, 100], ["Marko", 105, 103]]), ["Ana+Marko right"], "one spot, names one under the other");
  assert.deepEqual(await lay([["Ana", 100, 100], ["Marko", 145, 100]]), ["Ana left", "Marko right"], "side by side: names to the outside");
  assert.deepEqual(await lay([["Ana", 100, 100], ["Marko", 100, 145]]), ["Ana right", "Marko right"], "far enough");
  assert.deepEqual(await lay([["Ana", 100, 100], ["Bo", 145, 100], ["Cy", 190, 100]]), ["Ana+Bo right", "Cy right"], "no room in the middle: shares the next spot");
  assert.deepEqual(await lay([]), []);
  // Any crowd, up to the server's limit: everyone is there once, near their place, no spot is tall, no two overlap, and it is quick.
  const crowds = await page.run(`(() => { const w = ${frame}, meet = w.eval("meet"); let seed = 7, slowest = 0; const next = n => (seed = seed * 16807 % 2147483647) % n;
    for (let run = 0; run < 90; run++) {
      const count = run < 60 ? 1 + next(20) : run < 80 ? 20 + next(80) : 256, wide = run < 60 ? 260 : 1000, high = run < 60 ? 200 : 700;
      const people = Array.from({ length: count }, (_, i) => ({ id: 'p' + i, name: ['P', 'W', 'Mi'][i % 3].repeat(1 + next(9)) + i, x: next(wide), y: next(high), groups: [] }));
      const start = performance.now(), spots = w.layOut(people), boxes = spots.map(s => w.boxOf(s, s.side));
      slowest = Math.max(slowest, performance.now() - start);
      if (new Set(spots.flatMap(s => s.people)).size !== count || spots.flatMap(s => s.people).length !== count) return 'someone is missing or twice';
      if (spots.some(s => s.people.some(p => Math.hypot(p.x - s.x, p.y - s.y) > 66))) return 'someone is far from their place';
      if (boxes.some(b => b.bottom - b.top > 192)) return 'a tall spot';
      if (boxes.some((a, i) => boxes.some((b, j) => i < j && meet(a, b)))) return 'overlap in run ' + run;
    } return slowest < 150 ? 'clear' : 'slow: ' + slowest + ' ms'; })()`);
  assert.equal(crowds, "clear");
  // As drawn, also with wide letters: what is on the screen stays inside the room kept for it.
  const drawn = await page.run(`(() => { const w = ${frame}; w.eval("map = { remove() {}, project: ([x, y]) => ({ x, y }) }; groups = null;");
    const names = ['WWWWWWWW', 'MAMMA MWANGI', '\u7530\u4e2d\u592a\u90ce\u3055\u3093', 'il'];
    w.drawPeople({ people: names.map((name, i) => ({ id: 'n' + i, name, lat: 100 * i, lon: 50 })) });
    const wrong = names.filter((name, i) => { const row = w.document.querySelector('.person[data-id=n' + i + ']').getBoundingClientRect();
      const box = w.boxOf({ x: 0, y: 0, people: [{ name, groups: [] }] }, 'right'); return row.width > box.right - box.left; });
    // Forty at one place: five names, and how many more; two places too close for names: how many.
    w.drawPeople({ people: Array.from({ length: 40 }, (_, i) => ({ id: 'q' + i, name: 'Q' + String(i).padStart(2, '0'), lat: 50, lon: 50 })) });
    return [wrong, w.document.querySelectorAll('.person').length, w.document.querySelector('.more').textContent]; })()`);
  assert.deepEqual(drawn, [[], 5, "and 35 more"]);
  await page.run(`${frame}.eval("select('q30')")`);
  assert.equal(await page.run(`${frame}.document.querySelector('.person.selected span').textContent`), "Q30", "the chosen person is among the names");
  // Many with the same few names: everyone is drawn or counted, a crowd's button stays in its room, and the chosen one always shows.
  const alike = await page.run(`(() => { const w = ${frame}, d = w.document;
    const list = Array.from({ length: 196 }, (_, i) => ({ id: 's' + i, name: i % 2 ? 'Phone' : 'Radio', lat: Math.floor(i / 14) * 45, lon: Math.floor(i % 14 / 2) * 45 }));
    w.drawPeople({ people: list });
    const drawn = [...d.querySelectorAll('.spot')].reduce((n, s) => n + s.querySelectorAll('.person').length + [...s.querySelectorAll('.many')].reduce((m, b) => m + Number(b.textContent), 0), 0);
    let shown = 0; for (const p of list) { w.select(p.id); if (d.querySelectorAll('.selected').length === 1) shown++; }
    w.select(null);
    w.drawPeople({ people: Array.from({ length: 7 }, (_, i) => ({ id: 'm' + i, name: 'i' + i, lat: 50, lon: 50 })) });
    const more = d.querySelector('.more').getBoundingClientRect(), left = d.querySelector('.person').getBoundingClientRect().left;
    const box = w.boxOf({ x: 0, y: 0, people: Array.from({ length: 7 }, (_, i) => ({ name: 'i' + i, groups: [] })) }, 'right');
    return [drawn, shown, more.right - left <= box.right - box.left]; })()`);
  assert.deepEqual(alike, [196, 196, true]);
  // Drawn: two people a few pixels apart, and choosing one marks only that one.
  await page.run(`${frame}.eval("map = { remove() {}, project: ([x, y]) => ({ x, y }) }; groups = null; drawPeople({ people: [{ id: 'a1', name: 'Ana', lat: 50, lon: 50 }, { id: 'b1', name: 'Bo', lat: 52, lon: 55 }] })")`);
  assert.equal(await page.run(`${frame}.document.querySelectorAll('.spot').length`), 1);
  await page.run(`${frame}.eval("select('b1')")`);
  assert.deepEqual(await page.run(`[...${frame}.document.querySelectorAll('.person')].map(e => e.querySelector('span').textContent + (e.classList.contains('selected') ? '*' : ''))`), ["Ana", "Bo*"]);
});
