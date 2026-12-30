// The Groups page, one group at a time, with someone else's group, and the Live warnings.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify;
let server, gateway, page;
const { press, pick, shows, openGroup, signIn, type } = driver(() => page);
// Everyone, then the groups; the open one has a star.
const LIST = "[...document.querySelectorAll('#group-tabs a')].map(t => t.title + (t.getAttribute('aria-current') ? ' *' : ''))";
const list = () => page.run(LIST);
const seeList = async (...want) => page.see(`JSON.stringify(${LIST}) === ${js(js(want))}`, "groups " + want).catch(async error => { throw new Error(error.message + ", got " + js(await list())); });
const hash = () => page.run("location.hash");
const reload = async () => {
  await page.run("window.before = true; location.reload()").catch(() => {});
  await page.see("!window.before && typeof state === 'object' && state !== null && !document.getElementById('tabs').hidden", "the page again");
};

before(async () => {
  if (skip) return;
  server = await startServer();
  gateway = new FakeGateway({ server: server.url, name: "Barn" });
  await gateway.connect();
  page = await openPage(server.url + "/admin.html#people");
  await signIn(server.code);
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); });

test("no groups: only creating one, and a new group opens", { skip }, async () => {
  await seeList("Everyone *");
  await shows("groups", "No groups yet.");
  assert.equal(await page.run("[...document.querySelectorAll('#group-tools button')].length"), 0);
  await page.run("document.querySelector('#groups button').click()");
  await type("create-name", "Family");
  await page.run("document.getElementById('create-go').click()");
  await seeList("Everyone", "Family *");
  const family = [...gateway.groups.values()][0].id;
  assert.equal(await hash(), "#people/" + family);
  await reload();
  await seeList("Everyone", "Family *");
  assert.equal(await hash(), "#people/" + family, "a refresh keeps it");
});

test("four groups: links, and one group at a time", { skip }, async () => {
  gateway.addGroup("Trail crew", "required", ["Ana", "Bo"], { runBy: "Cy" });
  gateway.addGroup("Hike", "optional", ["Ana"]);
  gateway.event("roster.changed", gateway.addGroup("Camp", "off", ["Bo"]));
  await seeList("Everyone", "Family *", "Trail crew", "Hike", "Camp");
  const [, crew, hike] = [...gateway.groups.values()].map(g => g.id);
  await page.run(`location.hash = '#people/${hike}'`);
  await seeList("Everyone", "Family", "Trail crew", "Hike *", "Camp");
  assert.equal(await page.run("document.getElementById('groups').innerText.includes('Bo')"), false, "only this group's people");
  assert.equal(await page.run(`document.querySelector('#group-tabs [title="Trail crew"]').getAttribute('href')`), "#people/" + crew);
  await openGroup("Trail crew");
  await page.run("document.getElementById('tab-messages').click()");
  assert.equal(await hash(), "#messages");
  await page.run("document.getElementById('tab-people').click()");
  assert.equal(await hash(), "#people/" + crew, "back to the same group");
  await openGroup("Everyone");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#groups tbody tr')].map(r => r.dataset.person + ': ' + r.querySelector('.c-g').textContent).sort()"),
    ["Ana: Trail crew, Hike", "Bo: Trail crew, Camp", "Cy: Trail crew"], "everyone once");
  await press("Create group");
  await shows("create", "All 4 places are used.");
  await shows("create", "End group");
  await press("Cancel");
  await reload();
  await seeList("Everyone *", "Family", "Trail crew", "Hike", "Camp");
  await page.run("location.hash = '#people/123'");
  await seeList("Everyone", "Family *", "Trail crew", "Hike", "Camp");
  // The page draws itself again just after a link was opened, before the browser has told it.
  await page.run("location.hash = '#people'; render(); keepHash(); 0");
  await seeList("Everyone *", "Family", "Trail crew", "Hike", "Camp");
  await page.run("location.hash = '#people/create'"); // an old link
  await page.see("!document.getElementById('people').hidden", "an old link still opens the page");
});

test("someone else's group: who runs it, and which row is the Gateway", { skip }, async () => {
  await openGroup("Trail crew");
  const row = name => page.run(`[...document.querySelectorAll('#groups tbody tr')].find(r => r.dataset.person === ${js(name)}).innerText.replace(/\\s+/g, ' ').trim()`);
  assert.match(await row("Cy"), /Cy Runs the group .*just now/);
  assert.match(await row("Barn"), /Barn This Gateway$/);
  await shows("group-details", "Admin Cy");
  await shows("group-notes", "Someone else runs this group");
  assert.equal(await page.run("document.querySelectorAll('#group-tools [data-key=invite], #group-tools [data-key=group-more]').length"), 0);
  await page.run("byKey(document, 'more-group-' + everyone().find(p => p.name === 'Ana').member).click()");
  assert.equal(await page.run("document.getElementById('menu').innerText.includes('Remove')"), false);
  await page.run("closeMenu()");
  await openGroup("Hike");
  assert.match(await row("Barn"), /Barn This Gateway, runs the group$/);
});

test("ages: heard in any group counts, once per person", { skip }, async () => {
  const [, crew, hike, camp] = [...gateway.groups.values()], minutes = n => Date.now() - n * 60000;
  const find = (group, name) => group.members.find(m => m.name === name);
  find(crew, "Ana").heardAt = minutes(41); // Ana was heard in Hike just now
  find(crew, "Bo").heardAt = minutes(50);
  find(camp, "Bo").heardAt = minutes(45);  // Bo in neither
  gateway.event("roster.changed", hike);
  await page.run("document.getElementById('tab-live').click()");
  await page.see("document.querySelectorAll('#attention li').length === 1", "one warning");
  await shows("attention", "Bo was last heard 45 min ago");
  await shows("attention", "In Trail crew, Camp.");
  assert.equal(await page.run("document.querySelector('#attention li').className"), "bad");
  await page.see("/^\\d+ of \\d+ heard 1 not heard$/.test([...document.getElementById('heard').children].map(n => n.textContent).join(' '))", "the same person in the status bar, once");
  await pick("bell", "Bo was last heard 45 min ago");
  await shows("selected", "Last heard 45 min ago"); // the bell opens who it is about
  await page.run("document.getElementById('tab-people').click()");
  await openGroup("Trail crew");
  await shows("group-tabs", "3 members, 1 not heard");
  await page.see("[...document.querySelectorAll('#groups tbody tr')].find(r => r.dataset.person === 'Ana').querySelector('[data-label=Heard]').innerText === 'just now'", "Ana heard just now");
  // Someone who sits still, on the map and in the details.
  gateway.position("Ana", 10.01, 20.01);
  await page.see("state.positions.length === 1", "a position");
  await page.run("(() => { const p = state.positions[0]; p.sinceKnown = true; p.sinceUtc = new Date(serverNow() - 21 * 60000).toISOString(); select(p.member); })()");
  await shows("group-person", "in the last 13 min");
  await shows("group-person", "In one place 21 min");
  await page.run("select(null)");
});

test("the open group ends or goes: on to the next one", { skip }, async () => {
  const [family, crew, hike] = [...gateway.groups.values()];
  await openGroup("Trail crew");
  crew.state = "left";
  gateway.event("roster.changed", crew);
  await seeList("Everyone", "Family", "Removed group", "Hike *", "Camp");
  await shows("notice", "The Gateway was removed from Trail crew.");
  await openGroup("Removed group");
  await press("Clear from the Gateway");
  await seeList("Everyone", "Family", "Hike *", "Camp");
  await openGroup("Camp");
  await pick("group-more", "End group");
  await page.run("document.getElementById('confirm-yes').click()");
  await seeList("Everyone", "Family", "Hike *", "Camp (ended)"); // the last one: back to the one before
  await shows("notice", "Camp has ended.");
  for (const group of [family, hike]) gateway.groups.delete(group.id);
  gateway.event("roster.changed", hike);
  await seeList("Everyone", "Camp (ended) *");
  await reload();
  await seeList("Everyone", "Camp (ended) *");
});

test("two Gateways in one group: each keeps its own line and its place", { skip }, async () => {
  const camp = [...gateway.groups.values()][0], other = new FakeGateway({ server: server.url, name: "Hill top" });
  camp.state = "active";
  other.groups.set(camp.id, { ...camp });
  gateway.event("roster.changed", camp);
  await other.connect();
  try {
    await seeList("Everyone", "Camp on Barn *", "Camp on Hill top");
    // Whichever Gateway runs the group does the sending and inviting.
    assert.deepEqual(await page.run("(() => { const copies = allGroups(), was = copies.map(c => c.group.admin), who = i => { copies.forEach((c, n) => { c.group.admin = n === i; }); return activeGroups()[0].g.name === copies[i].g.name && chatGroups()[0].g.name === copies[i].g.name; }; const right = [who(0), who(1)]; copies.forEach((c, n) => { c.group.admin = was[n]; }); return right; })()"), [true, true]);
    await openGroup("Camp on Hill top");
    assert.equal(await hash(), "#people/" + camp.id + "~Hill%20top");
    await page.run("state.gateways.reverse(); renderPeople()");
    assert.deepEqual(await list(), ["Everyone", "Camp on Barn", "Camp on Hill top *"], "the order the server lists them in does not matter");
    await reload();
    await seeList("Everyone", "Camp on Barn", "Camp on Hill top *");
    other.event("roster.changed", other.addGroup("Lake", "off", []));
    await seeList("Everyone", "Camp on Barn", "Camp on Hill top *", "Lake");
    gateway.groups.delete(camp.id);
    gateway.event("roster.changed", camp);
    await seeList("Everyone", "Camp *", "Lake"); // Barn's copy went; the open one stays
  } finally { await other.disconnect(); }
});

test("how long the server has been up, on both screens", { skip }, async () => {
  assert.deepEqual(await page.run("[5, 750, 15120, 97200, 270000].map(upText)"), ["under 1 min", "12 min", "4 h 12 min", "1 day 3 h", "3 days 3 h"]);
  await page.see("/^Server up (under 1 min|\\d+ min)$/.test(document.getElementById('uptime').textContent) && !document.getElementById('uptime').hidden", "the uptime in the header");
  assert.match(await page.run("document.getElementById('uptime').title"), /^Running since /);
  const live = await (await fetch(server.url + "/api/live/v1/positions")).json();
  assert.ok(Number.isInteger(live.upSeconds) && live.upSeconds >= 0 && live.upSeconds < 600, "counted from this start");
  const map = await openPage(server.url + "/map.html");
  try {
    await map.see("document.getElementById('uptime').textContent.startsWith('Server up ') && document.getElementById('uptime').offsetParent !== null", "the uptime on the map page");
  } finally { await map.close(); }
  await page.run("showUptime({ upSeconds: 60, serverTimeUtc: new Date().toISOString() }); showUptime(null)");
  assert.equal(await page.run("document.getElementById('uptime').hidden"), true, "nothing old while the server does not answer");
});

test("the admin page never opens inside another page", { skip }, async () => {
  await page.run("document.getElementById('tab-live').click()");
  await page.see("document.getElementById('map-frame').contentDocument?.getElementById('page-links')?.hidden", "no page links in the framed map");
  assert.equal(await page.run("document.getElementById('map-frame').contentDocument.getElementById('uptime').offsetParent"), null, "the uptime shows once");
  assert.equal((await fetch(server.url + "/admin.html")).headers.get("x-frame-options"), "DENY");
  assert.equal((await fetch(server.url + "/map.html")).headers.get("x-frame-options"), "SAMEORIGIN");
  // On a server the web front serves the page itself, without that header, so the script refuses too.
  const [html, script] = await Promise.all(["/admin.html", "/admin.js"].map(async p => (await fetch(server.url + p)).text()));
  await page.run(`(() => { const f = document.createElement('iframe'); f.id = 'inside'; document.body.append(f); f.contentDocument.write(${js(html.replace(/<script[^]*<\/script>/, ""))}); f.contentDocument.close();
    const s = f.contentDocument.createElement('script'); s.textContent = ${js(script)}; f.contentDocument.body.append(s); })()`);
  await page.see("document.getElementById('inside').contentDocument.body.innerText.includes('does not open inside another page')", "the refusal");
  assert.equal(await page.run("document.getElementById('inside').contentDocument.getElementById('signin')"), null);
  assert.deepEqual(page.errors, []);
});
