// The board of who is out, in a real browser with a fake gateway: signing out with and without a radio, late and
// what to do, "Out" and "Back" by message, and that nobody sees any of it without signing in.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify, MIN = 60000;
let server, gateway, page, crew, folder;
const { press, shows, signIn, text, type, pick, click } = driver(() => page);
const say = (name, words) => gateway.text(crew, { member: memberKey(name), name }, words);
const rows = () => page.run("[...document.querySelectorAll('#board-list tr[data-trip]')].map(r => [r.className.trim(), r.dataset.trip, r.querySelector('.when').innerText.replace(/\\s+/g, ' ')].filter(Boolean).join(' | '))");
const row = async name => (await rows()).find(r => r.includes(name)) ?? "";
const gone = (name, what) => page.see(`!document.getElementById('bars').textContent.includes(${js(name)})`, what ?? "no bar for " + name);
const kept = () => JSON.parse(fs.readFileSync(path.join(folder, "trips.json"), "utf8")).Trips;
const post = (at, body, headers = {}) => fetch(server.url + "/api/admin/v1/trips/" + at, { method: "POST", headers: { "Content-Type": "application/json", "X-MeshTrail-Admin": "1", ...headers }, body: js(body) });

before(async () => {
  if (skip) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-board-"));
  // Already late when the server starts: nobody was there to see it.
  const ago = minutes => new Date(Date.now() - minutes * MIN).toISOString();
  const trip = (Id, more) => ({ Id, Key: "", Activity: "general", Members: [], Others: "", Where: "", OutUtc: ago(200), BackByUtc: ago(20), EveryMinutes: 0, ConfirmedUtc: ago(200), Confirmed: "out",
    Log: [{ AtUtc: ago(200), What: "out", Detail: "screen", ForUtc: ago(20) }], TakenUtc: null, Away: null, Hint: null, BackUtc: null, ...more });
  fs.writeFileSync(path.join(folder, "trips.json"), js({ Version: 1, NextId: 4, Setup: { UsualMinutes: 120, Steps: ["Call the ranch.", "Go and look."] }, Trips: [
    trip(1, { Members: [{ Member: memberKey("Dana"), Name: "Dana" }], Where: "Quarry road" }),
    trip(2, { Others: "Pilar Voss", Where: "Old mill", BackByUtc: ago(3) }),
    trip(3, { Others: "Marko Ruiz", BackByUtc: ago(60), BackUtc: ago(70), Log: [{ AtUtc: ago(200), What: "out" }, { AtUtc: ago(70), What: "back", Detail: "screen" }] })] }));
  server = await startServer({ folder });
  gateway = new FakeGateway({ server: server.url, name: "Barn", positionGroups: true });
  crew = gateway.addGroup("Trail crew", "optional", ["Dana", "Sam", "Tess"]);
  await gateway.connect();
  gateway.positionIn(crew, "Dana", 10.02, 20.02, 240);
  gateway.positionIn(crew, "Sam", 10.01, 20.01, 60);
  page = await openPage(server.url + "/admin.html", { width: 1280, height: 860 });
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("nobody sees the board, or changes it, without signing in", { skip }, async () => {
  await until(() => kept()[0].Log.some(e => e.What === "late"), "the server noticed by itself");
  for (const at of ["/api/live/v1/positions", "/api/live/v1/texts", "/api/health"]) {
    const answer = await (await fetch(server.url + at)).text();
    assert.equal(/Pilar|Quarry|Old mill|trips|board/i.test(answer), false, at + ": " + answer);
  }
  assert.equal((await fetch(server.url + "/api/admin/v1/trips", { headers: { "X-MeshTrail-Admin": "1" } })).status, 401);
  assert.equal((await post("back", { id: 1 })).status, 401);
  assert.equal(kept()[0].BackUtc, null);
  assert.equal(await text("bars"), "", "the sign-in page says nothing of it");
});

test("late: on every page, with a sound, until somebody has it", { skip }, async () => {
  await signIn(server.code);
  await shows("bars", "Dana is late Due back at");
  await shows("bars", "from Quarry road.");
  await shows("bars", "Last place 4 min ago");
  assert.equal((await text("bars")).includes("Pilar"), false, "only due is no alarm");
  await shows("heard", "2 out 1 late");
  await shows("attention", "Dana is late");
  await shows("attention", "Pilar Voss: due back");
  assert.match(await page.run("document.title"), /Dana is late$/);
  await page.run("ring()");
  await page.see("audio?.state === 'running'", "the sound");
  const tones = () => page.run("(() => { let n = 0; const real = audio.createOscillator; audio.createOscillator = function () { n++; return real.call(this); }; ring(); audio.createOscillator = real; return n; })()");
  assert.equal(await tones(), 2);
  await press("Mute here");
  assert.equal(await tones(), 0);
  await press("What to do");
  await shows("board-trip", "What to do now Call the ranch. Go and look.");
  const [first, second] = await rows();
  assert.match(first, /^is-late sel \| Dana \| .* 2\d min late$/);
  assert.match(second, /^is-due \| Pilar Voss \| .* due \d min ago$/);
  await page.see("document.getElementById('board-map').contentWindow.eval('shown').people.map(p => p.name).join() === 'Dana'", "the map beside it shows only who is out");
  await press("I've got this");
  await gone("Dana");
  await shows("board-trip", "Somebody took it on");
  assert.match(await row("Dana"), /^is-late/, "and still late");
  assert.equal(await tones(), 0);
});

test("a call for assistance comes before who is late", { skip }, async () => {
  say("Tess", "Need assistance");
  await shows("bars", "Tess needs assistance");
  await page.run("trips().find(t => t.others === 'Pilar Voss').alarmUtc = new Date().toISOString(); renderBars()");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#bars .bar b')].map(b => b.textContent)"), ["Tess needs assistance", "Pilar Voss: late"]);
  await page.run("refresh()");
  await press("Clear");
  await page.run("document.getElementById('confirm-yes').click()");
  await gone("Tess");
});

test("signing out: with a radio, without one, and what is missing is said", { skip }, async () => {
  await press("Sign someone out");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#out-people .chip')].map(c => c.textContent)"), ["Sam", "Tess"], "Dana is out already");
  assert.equal(await page.run("document.querySelector('#out-quick [aria-pressed=true]').textContent"), "2 h", "the usual time");
  await press("Sign them out");
  await shows("out-note", "Choose who goes out, or type a name.");
  await press("Sam");
  await type("out-others", "Ivy, no radio");
  await type("out-where", "Creek <b>loop</b>");
  await press("1 h");
  await page.run("document.getElementById('out-every').value = '120'");
  // Its answer is lost and it is pressed again: once on the board.
  await page.run("(() => { const real = call; call = async (path, options) => { const answer = await real(path, options); if (path === 'trips/out') { call = real; throw new Error('lost'); } return answer; }; })()");
  await press("Sign them out");
  await shows("out-note", "The server did not answer. Press it again; it will not count twice.");
  // Changed in between: what is on the board is the first one, and that is said.
  await type("out-others", "Ivy and Bo");
  await press("Sign them out");
  await shows("out-note", "It is on the board already, as you first sent it.");
  await type("out-others", "Ivy, no radio");
  await press("Sign them out");
  await page.see("!document.getElementById('out-dialog').open", "done");
  await page.see("trips().filter(t => t.others === 'Ivy, no radio').length === 1", "once on the board");
  await shows("board-list", "Creek <b>loop</b>");
  assert.match(await row("Sam, Ivy"), /in (1 h|1 h [1-5] min|59 min|58 min)$/, "and no check-in that would be after they are due back");
  assert.equal(kept().at(-1).EveryMinutes, 120);
  await press("Sign someone out");
  await type("out-others", "Joe");
  await press("No set time");
  await shows("out-by-note", "Without a time, nobody is told when they are late.");
  await press("Sign them out");
  await page.see("[...document.querySelectorAll('#board-list tr')].at(-3)?.dataset.trip !== undefined && trips().some(t => t.others === 'Joe')", "Joe");
  assert.match(await row("Joe"), /No set time$/);
  assert.deepEqual((await rows()).map(r => r.match(/(Dana|Pilar|Sam|Joe|Marko)/)[1]), ["Dana", "Pilar", "Sam", "Joe", "Marko"], "late, due, next, no time, and who is back");
  // The map beside it stays with the card, also when that goes back to the one who is late.
  const onMap = (name, what) => page.see(`document.getElementById('board-map').contentWindow.eval('selected')?.startsWith?.(${js(memberKey(name).slice(0, 8))})`, what);
  await page.run("openTrip(trips().find(t => t.others === 'Ivy, no radio').id)");
  await onMap("Sam", "the map shows the one that was chosen");
  await click("close-trip");
  await onMap("Dana", "and the one who is late again");
});

test("more time, heard from, back, and not back after all", { skip }, async () => {
  await page.run("openTrip(1)");
  await pick("time-1", "1 hour");
  await page.see("trips().find(t => t.id === 1).stage === 'out'", "not late with more time");
  await shows("board-trip", "New time: back by");
  await press("Heard from them");
  await shows("board-trip", "Last confirmed just now, marked here");
  await click("back-1");
  await shows("notice", 'Dana is back. Press "Not back" in the list if that was wrong.');
  assert.match(await page.run("document.querySelector('#board-list .done').innerText"), /Dana/);
  // Pilar is late now. The card stays Dana's: another name under the same button could mark the wrong one back.
  await page.run("tripOpen = 1; tripBySelf = true; trips().find(t => t.others === 'Pilar Voss').stage = 'late'; render()");
  await shows("board-trip", "Dana");
  await page.run("refresh()");
  await click("row-undo-1");
  await shows("board-trip", "Not back after all");
  assert.match(await row("Dana"), /in (59|1)/);
});

test('"Out" and "Back" by message', { skip }, async () => {
  say("Tess", "out");
  await page.see("trips().some(t => t.members[0]?.name === 'Tess' && !t.backUtc)", "Tess is out");
  assert.match(await row("Tess"), /in (2 h|1 h 59 min)$/, "with the usual time");
  await page.run("openTrip(tripOf(state.board.trips.find(t => t.members[0]?.name === 'Tess').members[0].member).id)");
  await shows("board-trip", "Out, by message, back by");
  say("Tess", "Back.");
  await page.see("trips().some(t => t.members[0]?.name === 'Tess' && t.backUtc)", "Tess is back");
  // One of a party says so: the others may still be out there.
  say("Sam", "Back");
  await shows("attention", "Sam, Ivy, no radio: back?");
  await page.run("openTrip(tripOf(" + js(memberKey("Sam")) + ").id)");
  await shows("board-trip", 'Sam sent "Back"'); // which question it is depends on how long the Gateway is there: TripChecks.cs
  await press("Not yet");
  await page.see("!document.getElementById('board-trip').textContent.includes('Not yet')", "asked no more");
  assert.match(await row("Sam"), /^sel/);
});

test('"Out" on a line that is late asks for a new time', { skip }, async () => {
  await page.see("trips().some(t => t.others === 'Pilar Voss')", "the board");
  const line = `trips().find(t => t.members[0]?.name === 'Dana')`;
  say("Dana", "Out");
  await shows("board-list", "Dana");
  assert.equal(await page.run(line + ".hint"), null, "not late: only heard from");
  await page.run(`(() => { const t = ${line}; t.hint = 'out ' + t.members[0].member; t.stage = 'late'; t.why = 'return'; openTrip(t.id); })()`);
  await shows("board-trip", 'Out again? Dana sent "Out", and was due back already. Give a new time');
  await shows("board-list", "Out again?");
  assert.equal(await page.run(`(() => { const t = ${line}, before = tripKey(t); t.log.push({ what: 'said-out', atUtc: new Date().toISOString() }); return before !== tripKey(t); })()`), true, "it sounds also where the first was muted");
  await page.run("refresh()");
});

test("from a person: their card says they are out, and their menu signs them out", { skip }, async () => {
  await page.run("showTab('live'); select(" + js(memberKey("Dana")) + ")");
  await shows("selected", "Out back by");
  await pick("more-card-live" + memberKey("Dana"), "Is out: open");
  await shows("board-trip", "Quarry road");
  await page.run("showTab('live')");
  await pick("more-live-" + memberKey("Tess"), "Sign Tess out");
  assert.equal(await page.run("document.querySelector('#out-people [aria-pressed=true]').textContent"), "Tess");
  await press("Cancel");
});

test("the record and the paper", { skip }, async () => {
  await page.run("showTab('board')");
  await press("Record");
  await shows("record-list", "Marko Ruiz");
  await shows("record-list", "Was late");
  assert.equal(await page.run("document.querySelectorAll('#record-list details').length"), 6);
  await page.run("document.getElementById('record').close(); window.print = () => { window.printed = document.getElementById('paper').textContent; }");
  await press("Print today");
  const paper = await page.run("window.printed");
  await page.run("dispatchEvent(new Event('afterprint'))");
  assert.equal(await page.run("document.body.className + document.getElementById('paper').textContent"), "", "nothing stays behind");
  await page.run("dispatchEvent(new Event('beforeprint'))");
  assert.equal(await page.run("document.getElementById('paper').textContent.includes('Pilar Voss')"), true, "Ctrl+P prints the list as it is now");
  await page.run("dispatchEvent(new Event('afterprint')); showTab('live'); dispatchEvent(new Event('beforeprint'))");
  assert.equal(await page.run("document.body.classList.contains('on-paper')"), false, "on another page it prints that page");
  await page.run("showTab('board')");
  for (const part of ["Pilar Voss", "Old mill", "Call the ranch.", "4 out."]) assert.ok(paper.includes(part), part + ": " + paper);
});

test("the steps and the usual time are the owner's own", { skip }, async () => {
  await page.run("showTab('settings'); showSet('board')");
  await type("steps", Array(9).fill("x").join("\n"));
  await press("Save steps");
  await shows("steps-note", "At most 8 lines.");
  await type("steps", "Ring the bell.\n\n  Drive the loop. ");
  await page.run("refresh()");
  assert.match(await page.run("document.getElementById('steps').value"), /Ring the bell/, "a refresh leaves what is being typed");
  await press("Save steps");
  await shows("steps-note", "Saved.");
  await pick("usual", "3 hours");
  await page.see("state.board.usualMinutes === 180", "the usual time");
  assert.deepEqual(await page.run("state.board.steps"), ["Ring the bell.", "Drive the loop."]);
});

test("on a phone nothing is cut off, and it works by its own link", { skip }, async () => {
  await page.size(390, 844);
  await page.run("location.hash = '#board'");
  await page.see("!document.getElementById('board').hidden", "the board");
  assert.equal(await page.run("document.documentElement.scrollWidth <= innerWidth && document.getElementById('board-list').scrollWidth <= document.getElementById('board-list').clientWidth"), true);
  await page.size(1280, 860);
});

test("a restart keeps it, refuses what is not whole, and signing out leaves no name", { skip }, async () => {
  const cookie = (await fetch(server.url + "/api/admin/v1/session", { method: "POST", headers: { "Content-Type": "application/json", "X-MeshTrail-Admin": "1" }, body: js({ code: server.code }) })).headers.get("set-cookie").split(";")[0];
  const good = { key: "0".repeat(32), members: [], others: "A", where: "", backByUtc: null, everyMinutes: 0 };
  for (const bad of [{}, { ...good, extra: 1 }, { ...good, members: null }, { ...good, members: [null] }, { ...good, members: [{ member: "x" }] }, { ...good, key: "1" }, { ...good, others: 5 }, { ...good, backByUtc: "soon" }])
    assert.equal((await post("out", bad, { Cookie: cookie })).status, 400, js(bad));
  assert.equal((await fetch(server.url + "/api/admin/v1/trips/back", { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: '{"id":1}' })).status, 400, "only from the admin page");
  assert.deepEqual(await (await post("back", { id: 999 }, { Cookie: cookie })).json(), { ok: false, code: "not_found" });
  const before = await (await fetch(server.url + "/api/admin/v1/trips", { headers: { "X-MeshTrail-Admin": "1", Cookie: cookie } })).json();
  assert.deepEqual(before.trips.map(t => t.activity), Array(6).fill("general"));
  assert.equal(/Pilar|Quarry|Dana/.test(server.output()), false, "nothing of it is logged");
  await page.run("showTab('board'); openOut(); document.getElementById('out-dialog').close(); signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  assert.equal(await page.run("/Pilar|Quarry|Dana|Ring the bell/.test(document.body.textContent + document.title + document.getElementById('steps').value)"), false);
  assert.equal(await text("signin-error"), "", "no warning for who signed out by hand");
  await signIn(server.code);
  await page.see("state !== null", "signed in");
  await page.run("fetch('/api/admin/v1/session', { method: 'DELETE', headers: { 'X-MeshTrail-Admin': '1' } })");
  await shows("signin-error", "Your sign-in ended. Until you sign in again, this page shows and sounds no alarms.");
  assert.deepEqual(page.errors, []);
  const left = kept();
  await gateway.disconnect();
  await server.stop();
  server = await startServer({ folder });
  assert.deepEqual(kept().map(t => [t.Id, t.BackUtc]), left.map(t => [t.Id, t.BackUtc]));
});
