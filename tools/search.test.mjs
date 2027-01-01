// Search and rescue in a real browser with a fake gateway: a whole search, from the first sign-in to the paper, and
// what must never be quiet: a missed call, a call for assistance, and ending while people are still signed in.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, sleep, startServer } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify;
let server, gateway, page, crew, folder, connectedAt;
const { shows, signIn, text, type, click } = driver(() => page);
const tap = what => page.run(`document.querySelector(${js(what)}).click()`);
const say = (name, words) => gateway.text(crew, { member: memberKey(name), name }, words);
const file = () => path.join(folder, "searches.json");
const kept = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const post = (at, body, headers = {}) => fetch(server.url + "/api/admin/v1/" + at, { method: "POST", headers: { "Content-Type": "application/json", "X-MeshTrail-Admin": "1", ...headers }, body: js(body) });
const rowShows = (kind, name, words) => page.see(`(document.querySelector('#board tr[data-${kind}=${js(name)}]')?.innerText ?? '').replace(/\\s+/g, ' ').includes(${js(words)})`, name + ": " + words);
const closed = id => page.see(`!document.getElementById('${id}').open`, id + " is closed");
const rows = () => page.run("[...document.querySelectorAll('#board-list tr[data-team]')].map(r => r.dataset.team).join()");
const button = (kind, name, words) => page.run(`[...document.querySelectorAll('#board tr[data-${kind}=${js(name)}] button')].find(b => b.textContent === ${js(words)}).click()`);
const inMenu = words => page.run(`[...document.querySelectorAll('#menu .opt')].find(b => b.querySelector('span').firstChild.textContent === ${js(words)}).click()`);

// The server starts again with every clock of the search this much older.
async function older(minutes) {
  await gateway.disconnect();
  await server.stop();
  const data = kept(), back = utc => utc && new Date(Date.parse(utc) - minutes * 60000).toISOString();
  for (const s of data.Searches) if (!s.EndedUtc) {
    s.StartedUtc = back(s.StartedUtc);
    for (const p of s.People) p.InUtc = back(p.InUtc);
    for (const t of s.Teams) for (const at of ["OutUtc", "BackUtc", "ContactUtc", "TakenUtc", "WasUtc"]) t[at] = back(t[at]);
    for (const e of s.Log) e.AtUtc = back(e.AtUtc);
  }
  fs.writeFileSync(file(), js(data));
  server = await startServer({ folder });
  gateway.server = server.url;
  await gateway.connect();
  connectedAt = Date.now();
  assert.deepEqual(page.errors, []);
  await page.close();
  page = await openPage(server.url + "/admin.html", { width: 1440, height: 900 });
  await signIn(server.code);
}
async function arrive(name, radio = "") {
  await type("arrive-name", name);
  if (radio) await page.run(`document.getElementById('arrive-radio').value = ${js(memberKey(radio))}`);
  await tap("#arrive-go");
  await shows("arrive-done", name + " is signed in.");
}

before(async () => {
  if (skip) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-search-"));
  server = await startServer({ folder });
  gateway = new FakeGateway({ server: server.url, name: "Command", positionGroups: true });
  crew = gateway.addGroup("Search", "optional", ["Ana", "Jonah"]);
  crew.members.find(m => m.name === "Jonah").heardAt = Date.now() - 3 * 3600000;
  await gateway.connect();
  page = await openPage(server.url + "/admin.html", { width: 1440, height: 900 });
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("nobody sees or changes a search without signing in", { skip }, async () => {
  for (const [at, body] of [["search/start", { key: "0".repeat(32), name: "X" }], ["search/calls", { minutes: 15 }], ["search/delete", { id: 1 }], ["home/setup", { setup: "rescue", people: null, evening: null, open: false }]]) assert.equal((await post(at, body)).status, 401, at);
  assert.equal((await fetch(server.url + "/api/admin/v1/search/1")).status, 401);
  await signIn(server.code);
});

test("setting it up says that it is a trial, and closes the open map unless somebody says otherwise", { skip }, async () => {
  await page.run("showTab('settings')");
  await shows("uses", "Trial");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#uses .soon')].map(u => [u.querySelector('h3').textContent, u.querySelector('.when').textContent, u.querySelectorAll('button, a, input').length])"),
    ["Hunting club", "Off-road park", "Race or event"].map(name => [name, "In a future release", 0]), "planned, and not to be chosen");
  await click("use-rescue");
  await shows("rescue-dialog", "No rescue team has checked it yet");
  assert.equal(await page.run("document.querySelector('[name=rescue-open]:checked').value"), "no");
  await page.run("document.getElementById('rescue-calls').value = '15'");
  await tap("#rescue-go");
  await page.see("!document.getElementById('board').hidden && document.getElementById('tab-board').textContent.trim() === 'Search'", "the search page first");
  assert.deepEqual(await page.run("[state.setup, state.settings.positionsAdminsOnly, state.search.callMinutes]"), ["rescue", true, 15]);
  assert.deepEqual((await (await fetch(server.url + "/api/live/v1/positions")).json()).people, [], "the open map shows nobody");
  assert.equal(await page.run("attention().some(i => i.title.includes('Jonah was last heard'))"), false, "a radio that is quiet is no report by itself");
});

test("a search starts with a name, and people sign in one after the other", { skip }, async () => {
  await type("start-name", "Miller, Creek loop");
  await tap("#start-form button");
  await shows("board-title", "Miller, Creek loop");
  await page.see("document.getElementById('start-form').hidden", "it is running");
  assert.deepEqual(kept().Searches.map(s => s.Name), ["Miller, Creek loop"], "saved at once, before anything else is done in it");
  await click("arrive");
  await type("arrive-unit", "Valley SAR");
  await arrive("Ana Ruiz", "Ana");
  assert.equal(await page.run("document.getElementById('arrive-unit').value"), "Valley SAR", "the unit stays for the next one");
  assert.equal(await page.run(`[...document.getElementById('arrive-radio').options].some(o => o.value === ${js(memberKey("Ana"))})`), false, "her radio is taken");
  await type("arrive-phone", "555-0101");
  await arrive("Cy");
  await arrive("Dee");
  await page.run("document.getElementById('arrive-dialog').close()");
  await rowShows("person", "Cy", "Not in a team");
  assert.deepEqual(kept().Searches[0].People.map(p => [p.Name, p.Unit, p.Phone, Boolean(p.Member)]), [["Ana Ruiz", "Valley SAR", "", true], ["Cy", "Valley SAR", "555-0101", false], ["Dee", "Valley SAR", "", false]]);
});

test("teams are made and sent out; whoever is in one is not free", { skip }, async () => {
  await click("team-new");
  await tap("#team-go");
  await shows("team-note", "Choose who is in it.");
  await click("in-team-1"); await click("in-team-2");
  await page.run("document.getElementById('team-leader').value = '1'");
  await type("team-task", "North ridge");
  await tap("#team-go");
  await closed("team-dialog");
  await rowShows("team", "Team 1", "Team lead Ana Ruiz and 1 more");
  await rowShows("person", "Ana Ruiz", "Team 1, team lead");
  await rowShows("person", "Cy", "Team 1");
  await rowShows("team", "Team 1", "when they left");
  await click("team-new");
  assert.equal(await page.run("document.getElementById('team-name').value"), "Team 2");
  assert.equal(await text("team-people"), "Dee");
  await click("in-team-3");
  await tap("#team-later");
  await closed("team-dialog");
  await rowShows("team", "Team 2", "Not out yet");
  await button("team", "Team 2", "Send out");
  await rowShows("team", "Team 2", "when they left");
  await button("person", "Cy", "Sign out");
  await shows("notice", "Their team is still out.");
  await page.see("document.querySelector('#heard').innerText.replace(/\\s+/g, ' ').includes('2 teams out')", "in the strip on every page");
});

test("a missed call sounds until somebody has it, and one tap logs a call", { skip }, async () => {
  await older(12);
  await rowShows("team", "Team 1", "due in 3 min");
  assert.equal(await page.run("sounding().length"), 0);
  await older(5);
  await shows("bars", "Team 1 missed a call");
  assert.equal(await page.run("sounding().length"), 2);
  assert.match(await text("bars"), /Call Ana Ruiz, team lead, or Cy, 555-0101\./);
  assert.doesNotMatch(await text("bars"), /lost/);
  await page.run("document.querySelector('[data-key=\"missed-ok-4\"]').click()");
  await page.see("sounding().length === 1", "one is taken on");
  await rowShows("team", "Team 1", "somebody has it");
  await page.run("document.querySelector('[data-key=\"missed-call-5\"]').click()");
  await page.see("sounding().length === 0", "the other one called");
  await rowShows("team", "Team 2", "by voice");
  assert.equal(await rows(), "Team 1,Team 2", "the longest silence first");
});

test("a text counts as contact, and Back from a phone brings nobody back", { skip }, async () => {
  say("Ana", "Leaving the car");
  await shows("search-lines", 'Ana Ruiz, Team 1: "Leaving the car"');
  await rowShows("team", "Team 1", "when they left"); // just after a Gateway came back a text may be an old one
  await sleep(connectedAt + 20500 - Date.now());
  say("Ana", "At the creek");
  await rowShows("team", "Team 1", "by message");
  assert.equal(await rows(), "Team 2,Team 1");
  say("Ana", "Back");
  await shows("search-lines", 'Ana Ruiz, Team 1: "Back"');
  await rowShows("team", "Team 1", "by message");
  assert.equal(await page.run("trips().length"), 0, "not on the board of who is out");
});

test("who needs assistance is on top", { skip }, async () => {
  say("Ana", "Need assistance");
  await rowShows("team", "Team 1", "Ana Ruiz needs assistance");
  assert.equal(await rows(), "Team 1,Team 2");
  assert.equal(await page.run("document.querySelector('#search-people tbody tr').dataset.person"), "Ana Ruiz");
  await shows("search-lines", "Ana Ruiz, Team 1, needs assistance");
  await shows("bars", "Leads Team 1. Also call Cy, 555-0101.");
  await page.run("document.querySelector('[data-key^=alarm-clear]').click(); document.getElementById('confirm-yes').click()");
  await page.see("!openAlarms().length", "somebody has it");
});

test("what is typed in the log stays while the page refreshes", { skip }, async () => {
  await type("search-note", "Weather is tur");
  await page.run("refresh()");
  assert.equal(await page.run("document.getElementById('search-note').value"), "Weather is tur");
  await type("search-note", "Weather is turning");
  await tap("#search-form button");
  await shows("search-lines", "Weather is turning");
  assert.equal(await page.run("document.getElementById('search-note').value"), "");
});

test("a team comes back with a count and what they covered, and not back after all", { skip }, async () => {
  await click("team-4");
  await shows("board-trip", "North ridge");
  await click("team-back");
  await shows("note-dialog", "Count them: 2 people, Ana Ruiz and Cy.");
  await type("note-text", "Ridge done, not the gully");
  await tap("#note-go");
  await closed("note-dialog");
  await rowShows("team", "Team 1", "Back");
  await shows("board-trip", "is back: Ridge done, not the gully");
  await click("team-undo");
  await rowShows("team", "Team 1", "by message");
  await click("team-back");
  await tap("#note-go");
  await rowShows("team", "Team 1", "Back");
});

test("the setup cannot change under a running search, and it does not end with people signed in without a reason", { skip }, async () => {
  await page.run("showTab('settings')");
  await click("use-general");
  await tap("#confirm-yes");
  await shows("notice", "A search is running.");
  assert.equal(await page.run("state.setup"), "rescue");
  await page.run("showTab('board')");
  await click("search-more"); await inMenu("End the search");
  await shows("note-body", "3 people are still signed in: Ana Ruiz, Cy and Dee.");
  await tap("#note-go");
  await shows("note-why", "write why");
  assert.equal(kept().Searches[0].EndedUtc, null);
  await page.run("document.getElementById('note-dialog').close()");
});

test("the paper has the check-in list, the teams and the whole log", { skip }, async () => {
  for (let i = 0; i < 90; i++) assert.equal((await page.run(`call('search/note', { method: 'POST', body: { id: 1, note: 'Line ${i}' } })`)).ok, true);
  await page.run("window.print = () => { window.printed = document.getElementById('paper').innerText || document.getElementById('paper').textContent; }");
  await click("search-more"); await inMenu("Print");
  await page.see("Boolean(window.printed)", "printed");
  const paper = await page.run("window.printed");
  for (const words of ["Miller, Creek loop", "not the official forms", "555-0101", "North ridge", "Ana Ruiz signed in", "Line 0", "Line 89"]) assert.ok(paper.includes(words), words);
  await page.run("dispatchEvent(new Event('afterprint'))");
  assert.equal(await text("paper"), "");
});

test("ended, opened again, and deleted only after a yes", { skip }, async () => {
  await button("team", "Team 2", "Log a call");
  await click("search-more"); await inMenu("End the search");
  await type("note-text", "Found, team 2 walks out");
  await tap("#note-go");
  await rowShows("past", "Miller, Creek loop", "3 people, 2 teams");
  assert.equal(await page.run("sounding().length + document.querySelectorAll('#heard button').length"), 0);
  await click("past-more-1"); await inMenu("Open it again");
  await rowShows("team", "Team 2", "by voice");
  await click("search-more"); await inMenu("End the search");
  await type("note-text", "Found");
  await tap("#note-go");
  await rowShows("past", "Miller, Creek loop", "3 people");
  await click("past-more-1"); await inMenu("Delete");
  await tap("#confirm-yes");
  await page.see("!state.search.past.length", "deleted");
  assert.ok(!fs.readFileSync(file(), "utf8").includes("555-0101"), "phone numbers are gone from the file");
});

// What happens when an answer is lost or late, or two people press at once.
test("a double click logs one call, not also one for the team that moved up", { skip }, async () => {
  await type("start-name", "Drill");
  await tap("#start-form button");
  await shows("board-title", "Drill");
  const add = async (at, body) => assert.equal((await page.run(`call('search/${at}', { method: 'POST', body: ${js({ id: 2, ...body })} })`)).ok, true, at);
  for (const [i, name] of ["Ana", "Bo", "Cy", "Dee"].entries()) await add("in", { key: String(i).repeat(32), name, unit: "", phone: "", member: null });
  for (const [i, name] of ["Team 1", "Team 2"].entries()) await add("team", { team: 0, version: 0, key: String(i + 5).repeat(32), name, leader: i + 1, people: [i + 1], task: "", send: true });
  await older(8);
  await rowShows("team", "Team 2", "8 min ago");
  const calls = () => kept().Searches.at(-1).Log.filter(e => e.What === "voice").map(e => e.Team).join();
  await page.run("notice('Something earlier.')"); // its place is taken already, so the list does not move for that
  const spot = await page.run("(() => { const b = document.querySelector('#board-list tr[data-team] .ac button').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()");
  const first = (await rows()).split(",")[0];
  await page.mouse(...spot);
  await page.see(`!document.querySelector('#board-list tr[data-team]').dataset.team.includes(${js(first)})`, "the next team is under the mouse");
  await page.mouse(spot[0] + 24, spot[1] + 8, 2); // a finger is not exact
  await sleep(300);
  assert.equal(calls(), first);
  await sleep(700);
  await page.mouse(...spot);
  await rowShows("team", first === "Team 1" ? "Team 2" : "Team 1", "by voice");
  assert.equal(calls(), "Team 1,Team 2");
});

test("a team goes out as it is on the server, not as the list was drawn", { skip }, async () => {
  await page.run(`call('search/team', { method: 'POST', body: ${js({ id: 2, team: 0, version: 0, key: "7".repeat(32), name: "Team 3", leader: 3, people: [3, 4], task: "", send: false })} })`);
  await rowShows("team", "Team 3", "Cy and 1 more");
  await page.run("document.querySelector('[data-key^=\"left-\"]') && call('search/in', { method: 'POST', body: { id: 2, key: '8'.repeat(32), name: 'Eli', unit: '', phone: '', member: null } })");
  await page.run("refresh()");
  const team = await page.run("(({ id, version }) => ({ id, version }))(state.search.running.teams.at(-1))"), eli = await page.run("state.search.running.people.at(-1).id");
  await page.run(`call('search/team', { method: 'POST', body: ${js({ id: 2, team: team.id, version: team.version, key: "", name: "Team 3", leader: 3, people: [3, eli], task: "", send: false })} })`);
  await page.run("refresh()");
  await button("team", "Team 3", "Send out");
  await rowShows("team", "Team 3", "when they left");
  assert.deepEqual(kept().Searches.at(-1).Teams.at(-1).People, [3, eli]);
  await shows("search-lines", "Team 3 went out with Cy, Eli");
});

test("another team lead: whom to call changes, and the log says it", { skip }, async () => {
  const id = await page.run("state.search.running.teams.at(-1).id");
  const changes = async () => (await text("search-lines")).split("Team 3 was changed").length;
  const before = await changes();
  await click("team-" + id);
  await click("team-edit");
  await page.run("const box = document.getElementById('team-leader'); box.value = [...box.options].find(o => o.text === 'Eli').value; 0");
  await tap("#team-go");
  await closed("team-dialog");
  await rowShows("team", "Team 3", "Team lead Eli and 1 more");
  await shows("search-lines", "Eli leads Team 3 now");
  assert.equal(await changes(), before, "nothing else changed");
  await page.run(`call('search/team', { method: 'POST', body: { id: 2, team: ${id}, version: teamNow(${id}).version, key: '', name: 'Team 3', leader: 3, people: teamNow(${id}).people, task: '', send: false } })`);
  await rowShows("team", "Team 3", "Team lead Cy and 1 more");
});

test("two people change a team: the second one is told", { skip }, async () => {
  const id = await page.run("state.search.running.teams.at(-1).id");
  await click("team-" + id);
  await click("team-edit");
  await type("team-task", "Mine");
  await page.run(`call('search/team', { method: 'POST', body: { id: 2, team: ${id}, version: teamNow(${id}).version, key: '', name: 'Team 3', leader: 3, people: teamNow(${id}).people, task: 'Theirs', send: false } })`);
  await tap("#team-go");
  await shows("team-note", "Somebody changed this team");
  assert.equal(kept().Searches.at(-1).Teams.at(-1).Task, "Theirs");
  await page.run("document.getElementById('team-dialog').close()");
});

test("what did not arrive is told, also when its dialog is closed", { skip }, async () => {
  await page.run("window.goodCall = call; window.call = (path, options) => options?.method === 'POST' ? sleepThen(400).then(() => { throw new Error('lost'); }) : goodCall(path, options); window.sleepThen = ms => new Promise(done => setTimeout(done, ms));");
  await click("team-back");
  await tap("#note-go");
  await page.run("document.getElementById('note-dialog').close()");
  await shows("notice", "Team 3 is back?: The server did not answer");
  await click("arrive"); await type("arrive-name", "Finn"); await tap("#arrive-go");
  await page.run("document.getElementById('arrive-dialog').close()");
  await shows("notice", "Finn is not signed in: The server did not answer");
  await click("team-new"); await tap("#team-people button"); await tap("#team-go");
  await page.run("document.getElementById('team-dialog').close()");
  await shows("notice", "Team 4 is not saved and not sent out: The server did not answer");
  await page.run("window.call = async () => { throw new Error('lost'); }; refresh()");
  await shows("notice", "What you see may be out of date");
  await shows("notice", "Team 4 is not saved and not sent out");
  await page.run("window.call = goodCall; refresh()");
  await page.see("!document.getElementById('notice').textContent.includes('out of date')", "the server is back");
  await shows("notice", "Team 4 is not saved and not sent out");
});

test("an answer that was lost: another name is not told as signed in, and what is typed early stays", { skip }, async () => {
  await page.run("window.call = (path, options) => goodCall(path, options).then(answer => { if (options?.method === 'POST') throw new Error('lost'); return answer; })");
  await click("arrive"); await type("arrive-name", "Finn"); await tap("#arrive-go");
  await shows("arrive-note", "Press it again");
  await page.run("window.call = goodCall");
  await type("arrive-name", "Gina"); await tap("#arrive-go");
  await shows("arrive-note", "as you first sent it");
  assert.equal(kept().Searches.at(-1).People.at(-1).Name, "Finn");
  await page.run("document.getElementById('arrive-dialog').close()");
  await click("arrive");
  await page.run("window.call = (path, options) => options?.method === 'POST' ? sleepThen(300).then(() => goodCall(path, options)) : goodCall(path, options)");
  await type("arrive-name", "Gina"); await tap("#arrive-go"); await type("arrive-name", "Hal");
  await shows("arrive-done", "Gina is signed in.");
  assert.equal(await page.run("document.getElementById('arrive-name').value"), "Hal");
  await page.run("window.call = goodCall; document.getElementById('arrive-dialog').close()");
});

test("nobody is told as not heard on the open map either", { skip }, async () => {
  gateway.positionIn(crew, "Ana", 10.01, 20.01, 2400);
  await page.see("call('positions').then(p => p.people.length > 0)", "a place, 40 minutes old");
  await page.run("saveSettings({ positionsAdminsOnly: false })");
  await page.run(`call('settings', { method: 'PUT', body: { readOnlyMap: { group: ${js(crew.id)}, on: true } } })`);
  const { people } = await (await fetch(server.url + "/api/live/v1/positions")).json();
  assert.ok(people.length && people.every(p => p.hears === false));
  await page.run("saveSettings({ positionsAdminsOnly: true })");
});

test("a damaged file is not quiet: teams may be out", { skip }, async () => {
  assert.deepEqual(page.errors, []);
  await gateway.disconnect(); await server.stop(); await page.close();
  const good = fs.readFileSync(file());
  fs.writeFileSync(file(), "{");
  server = await startServer({ folder });
  gateway.server = server.url; await gateway.connect();
  page = await openPage(server.url + "/admin.html", { width: 1440, height: 900 });
  await signIn(server.code);
  await shows("bars", "The searches were lost");
  assert.equal(await page.run("sounding().length"), 1);
  await click("lost-ok");
  await page.see("!sounding().length && !document.getElementById('bars').innerText.includes('lost')", "somebody knows");
  assert.ok(good.length > 100);
});

test("after signing out nothing of a search stays in the page", { skip }, async () => {
  await type("start-name", "Second");
  await tap("#start-form button");
  await shows("board-title", "Second");
  await click("arrive");
  await type("arrive-phone", "555-0199");
  await arrive("Eli Stone");
  await page.run("document.getElementById('arrive-dialog').close()");
  await rowShows("person", "Eli Stone", "Not in a team");
  await click("team-new"); await click("in-team-1");
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  assert.equal(await page.run("/Eli Stone|555-01|Second/.test(document.body.innerHTML) || [...document.querySelectorAll('input,textarea')].some(i => /Eli|555-01|Second/.test(i.value))"), false);
  assert.deepEqual(page.errors, []);
});
