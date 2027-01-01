// A call for assistance and its ready-made answers, the quick messages, "Ready check" and the quick demo, in a real
// browser with a fake gateway.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, sleep, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const js = JSON.stringify;
let server, gateway, page, open, home, crew, folder, back;
const { press, shows, signIn, text, click, at, openGroup, type } = driver(() => page);
const say = (group, name, words) => gateway.text(group, { member: memberKey(name), name }, words);
const live = async () => (await fetch(server.url + "/api/live/v1/positions")).json();
const titles = () => page.run("[...document.querySelectorAll('#bars .bar b')].map(b => b.textContent)");
const openBar = async () => { await open.run("refreshPeople()"); return open.run("(b => b ? b.className + ': ' + b.textContent : '')(document.querySelector('#bars .bar'))"); };
const sentTexts = () => gateway.ran.filter(c => c.type === "group.send" || c.command === "group.send").map(c => c.text);
const answer = (name, label) => page.run(`(() => { const bar = [...document.querySelectorAll('#bars .bar')].find(b => b.querySelector('b').textContent.includes(${js(name)})); [...bar.querySelectorAll('button')].find(b => b.textContent === ${js(label)}).click(); })()`);
const clear = async name => { await answer(name, "Clear"); await page.see("document.getElementById('confirm').open", "the question"); await page.run("document.getElementById('confirm-yes').click()"); };
const sounds = () => page.run("sounding().length");

before(async () => {
  if (skip) return;
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-urgent-"));
  server = await startServer({ folder });
  gateway = new FakeGateway({ ...await server.trust("Barn"), name: "Barn", positionGroups: true, directMessages: true });
  home = gateway.addGroup("Home", "optional", ["Ana", "Quillon"]);
  crew = gateway.addGroup("Trail crew", "optional", ["Luke", "Zephyrine", "Owen"]);
  await gateway.connect();
  gateway.positionIn(crew, "Zephyrine", 10.017, 20.022, 240);
  page = await openPage(server.url + "/admin.html", { width: 1440, height: 900 });
  open = await openPage(server.url + "/map.html", { width: 1000, height: 700 });
  await signIn(server.code);
  await page.see("activeGroups().length === 2 && direct.people.some(p => !p.why)", "the groups");
});
after(async () => { await page?.close(); await open?.close(); await gateway?.disconnect(); await server?.stop(); if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

test("the quick demo is offered once, and nothing it does reaches the server", { skip }, async () => {
  await press("Start the demo");
  await page.see("document.getElementById('demo')?.contentDocument?.querySelector('[data-key^=answer0]')", "the demo");
  const inside = code => page.run(`((w, document) => { const byId = id => document.getElementById(id); return ${code}; })(document.getElementById('demo').contentWindow, document.getElementById('demo').contentDocument)`); // not eval: the page refuses that too
  const before = gateway.ran.length;
  assert.equal(await inside("document.querySelector('.tape span').textContent"), "Quick demo. Nothing here is sent, and the people are made up.");
  for (const way of ["w.fetch('/api/health').then(() => 'sent', () => 'refused')", "new Promise(r => { const x = new w.XMLHttpRequest(); x.onload = () => r('sent'); x.onerror = () => r('refused'); try { x.open('GET', '/api/health'); x.send(); } catch { r('refused'); } })"])
    assert.equal(await inside(way), "refused", way);
  await inside("byId('next').click()");
  await inside("document.querySelector('[data-key^=answer3]').click()");
  assert.equal(await inside("document.querySelector('#bars .bar').classList.contains('calm')"), false, "a question does not calm it");
  await inside("document.querySelector('[data-key^=answer1]').click()");
  assert.equal(await inside("document.querySelector('#bars .calm b').textContent"), "Help is on the way to Megan");
  await inside("document.querySelector('[data-key^=alarm-clear]').click()");
  assert.equal(await inside("document.querySelectorAll('#bars .bar').length"), 0);
  await inside("document.querySelector('#quick .na').click(), [...document.querySelectorAll('#quick .chip')][1].click()");
  assert.deepEqual(await inside("[...document.querySelectorAll('#lines li.me p')].slice(-2).map(p => p.textContent)"), ["Need assistance", "Stopping here"]);
  await inside("byId('next').click(), byId('ready').click()");
  await page.see("document.getElementById('demo').contentDocument.querySelector('.rdy b').textContent === 'Ready check: 2 of 3 ready'", "the answers");
  await inside("byId('next').click(), byId('next').click()");
  await page.see("!document.getElementById('demo')", "closed");
  assert.deepEqual(gateway.ran.slice(before).filter(c => /send|create|invite/.test(c.command ?? c.type)), [], "nothing was sent");
  assert.equal(await page.run("document.activeElement !== document.body"), true, "the keyboard is somewhere on the page");
  await page.run("location.reload()");
  await page.see("state !== null", "back");
  assert.equal(await page.run("document.getElementById('offer').hidden"), true, "offered once");
});

test("a real call closes the demo at once", { skip }, async () => {
  await page.run("showTab('settings'); showSet('messages')");
  await press("Start the demo");
  await page.see("document.getElementById('demo')", "the demo");
  say(crew, "Zephyrine", "Need assistance");
  await page.see("!document.getElementById('demo')", "gone");
  await shows("bars", "Zephyrine needs assistance");
  await press("Start the demo");
  await shows("notice", "Somebody needs attention now");
  assert.equal(await page.run("Boolean(document.getElementById('demo'))"), false);
});

test("what members write is shown, but never calms or ends a call", { skip }, async () => {
  say(crew, "Luke", "On my way");
  say(crew, "Zephyrine", "I'm OK");
  await shows("bars", "Luke: On my way");
  await shows("bars", "Zephyrine: I'm OK");
  await shows("bars", "May be from before the call: ask before you clear it");
  assert.deepEqual([await titles(), await sounds()], [["Zephyrine needs assistance"], 1]);
  assert.match(await openBar(), /^bar help: Someone needs assistance\./);
});

test("answers go out with one press: a question stops the sound, help on the way turns it green", { skip }, async () => {
  assert.deepEqual(await page.run("[...document.querySelectorAll('#bars .ans button')].map(b => b.textContent)"), ["On my way", "Help is on the way", "I got your message", "Where are you?", "Clear"]);
  await press("Where are you?");
  await shows("bars", "Server: Where are you?");
  assert.deepEqual([await titles(), await sounds(), sentTexts()], [["Zephyrine needs assistance"], 0, ["Where are you?"]]);
  assert.match(await openBar(), /^bar help: Someone needs assistance\./, "nobody is coming yet");
  await press("Help is on the way");
  await page.see("document.querySelector('#bars .calm b')?.textContent === 'Help is on the way to Zephyrine'", "green");
  assert.equal(await page.run("document.title"), "MeshTrail Server admin");
  assert.equal(await openBar(), "bar help calm: Someone needs assistance. Help is on the way.");
  assert.equal(await page.run("isCalling(state.alarms[0].member)"), true, "still on top of every list until it is cleared");
  const open1 = await live();
  assert.equal(open1.help, "coming");
  for (const secret of ["Where are you", "Luke", "I'm OK", "Server"]) assert.equal(js(open1).includes(secret), false, secret);
  await shows("bars", "Delivered to ");
});

test("asked again: red again, and it sounds", { skip }, async () => {
  say(crew, "Zephyrine", "Need assistance");
  await shows("bars", "asked 2 times since");
  assert.deepEqual([await titles(), await sounds()], [["Zephyrine needs assistance"], 1]);
  assert.equal((await text("bars")).includes("Where are you?Server"), false);
  const late = await page.run(`call('alarms/answer', { method: 'POST', body: { id: state.alarms[0].id, count: 1, text: 'On my way', key: textKey(), gateway: 'Barn' } })`);
  assert.deepEqual([late, sentTexts().length], [{ ok: false, code: "asked_again" }, 2], "an old page's answer is not even sent");
  for (const bad of [{ text: "Anything" }, { key: "x" }, { count: null }]) assert.equal(await page.run(`call('alarms/answer', { method: 'POST', body: { id: state.alarms[0].id, count: 2, text: 'On my way', key: textKey(), gateway: 'Barn', ...${js(bad)} } }).then(() => 200, e => e.status)`), 400);
  await press("On my way");
  await page.see("document.querySelector('#bars .calm b')?.textContent === 'Server is on the way to Zephyrine'", "green");
});

test("a message the Gateway does not take is no answer", { skip }, async () => {
  say(home, "Ana", "Need assistance");
  await shows("bars", "Ana needs assistance");
  gateway.answer = m => (m.command ?? m.type) === "group.send" ? "busy" : null;
  await press("On my way");
  await shows("notice", "Your answer was not sent.");
  assert.deepEqual([await titles(), await sounds()], [["Ana needs assistance", "Server is on the way to Zephyrine"], 1]);
  gateway.answer = null;
});

test("three or more: one bar that can be opened", { skip }, async () => {
  gateway.directText(home, "Quillon", "Need assistance");
  await shows("bars", "3 people need assistance");
  assert.deepEqual(await titles(), ["3 people need assistance"]);
  await shows("bars", "2 without help on the way, first at");
  await press("Show all");
  assert.equal((await titles()).length, 4);
  // The private one is answered to them alone.
  await answer("Quillon", "Answer");
  await answer("Quillon", "I got your message");
  await until(() => gateway.ran.some(c => c.text === "I got your message" && (c.command ?? c.type) === "direct.send"), "the private text");
  await shows("bars", "Server: I got your message");
  await clear("Quillon");
  await clear("Ana");
  await page.see("document.querySelectorAll('#bars .bar').length === 1", "one left");
  await shows("lately", "Ana needed assistance at");
});

test("without a Gateway it says that nothing can be sent, and somebody can still take it", { skip }, async () => {
  say(crew, "Luke", "Need assistance");
  await shows("bars", "Luke needs assistance");
  await gateway.disconnect();
  await shows("bars", "Nothing can be sent: the Gateway is not connected. Reach them another way.");
  await answer("Luke", "I've got this");
  await shows("bars", "Server: Taking care of it. Nothing was sent.");
  assert.equal(await sounds(), 0);
  assert.equal(await openBar(), "bar help calm: Someone needs assistance. Somebody is taking care of it.");
  await gateway.connect();
  back = Date.now();
  await page.see("reachable().length === 2", "the Gateway is back");
  await clear("Luke");
  await clear("Zephyrine");
  await page.see("document.querySelectorAll('#bars .bar.help').length === 0", "no bar");
  assert.equal(await openBar(), "");
});

test("quick messages: one press sends, and what is in the box stays", { skip }, async () => {
  await page.run(`openFeed(${js(home.id)})`);
  await page.run(`(() => { const i = columns.get(${js(home.id)}).input; i.value = 'half a sent'; i.dispatchEvent(new Event('input')); })()`);
  const column = `document.querySelector('[data-chat="${home.id}"]')`;
  await page.run(`[...${column}.querySelectorAll('.quick .chip')].find(c => c.textContent === 'Please check in').click()`);
  await until(() => sentTexts().at(-1) === "Please check in", "it went out");
  await page.see(`${column}.textContent.includes('Please check in')`, "in the chat");
  assert.equal(await page.run(`columns.get(${js(home.id)}).input.value`), "half a sent");
  await page.see(`!running && !${column}.querySelector('.na').disabled`, "ready for the next");
  await page.run(`${column}.querySelector('.na').click()`);
  await until(() => sentTexts().at(-1) === "Need assistance", "the call");
  await page.see(`${column}.querySelector('li.urgent')`, "it stands out in the chat");
  // Should it need a short hold after all: one number.
  const before = sentTexts().length;
  await page.see("!running", "done");
  const held = await page.run(`(async () => { needHoldMs = 120; render(); const b = () => ${column}.querySelector('.na'), go = type => b().dispatchEvent(new PointerEvent(type)), wait = ms => new Promise(r => setTimeout(r, ms));
    b().click(); go('pointerdown'); await wait(40); go('pointerup'); await wait(150); const short = running; go('pointerdown'); await wait(180); needHoldMs = 0; render(); return short; })()`);
  assert.equal(held, false);
  await until(() => sentTexts().length === before + 1, "only the long one");
});

test("their list can be changed, for everyone", { skip }, async () => {
  await page.see("!running", "done");
  await page.run(`${at("quick-edit")}.click()`);
  await page.see("document.getElementById('quick-dialog').open", "the list");
  const list = () => page.run("[...document.querySelectorAll('#quick-list li > span:first-child')].map(s => s.firstChild.textContent)");
  assert.deepEqual(await list(), ["Need assistance", "I'm OK", "Stopping here", "On my way", "Please check in"]);
  assert.equal(await page.run("document.querySelector('#quick-list li').querySelectorAll('button').length"), 0, "the first one cannot be changed");
  const add = async words => { await type("quick-new", words); await page.run("document.getElementById('quick-form').requestSubmit()"); };
  await add("Come back to camp now");
  await shows("quick-list", "Come back to camp now");
  await add("need assistance");
  await shows("quick-note", "is there already, always first");
  await type("quick-new", "");
  await click("Move up Come back to camp now");
  await page.see("quickTexts()[3] === 'Come back to camp now'", "moved");
  await click("Remove Stopping here");
  await page.see("quickTexts().length === 4", "removed");
  await click("Edit Come back to camp now");
  await page.run("(() => { const b = document.querySelector('[data-key=quick-box]'); b.value = 'Come back now'; })()");
  await click("quick-done");
  await page.see("quickTexts().join() === \"I'm OK,On my way,Come back now,Please check in\" || quickTexts().join() === \"I'm OK,Come back now,On my way,Please check in\"", "changed");
  assert.equal(await page.run("document.activeElement.getAttribute('data-key')"), "Edit Come back now", "the keyboard stays there");
  // Somebody else adds one while this list is open; the state has it, the open list does not.
  await page.run("call('quick', { method: 'POST', body: { version: state.quick.version, texts: [...quickTexts(), 'Bring water'] } }).then(() => refresh())");
  await page.see("quickTexts().includes('Bring water')", "the other one's change");
  await click("Remove On my way");
  await shows("quick-note", "Somebody else changed the list just now");
  assert.equal(await page.run("quickTexts().includes('Bring water') && quickTexts().includes('On my way')"), true, "nothing of it is lost");
  await shows("quick-list", "Bring water");
  await page.run("document.getElementById('quick-dialog').close()");
});

test("\"Need assistance\" and \"Edit\" are whole at every width, and nothing in that row scrolls", { skip }, async () => {
  await page.run(`saveQuick([...state.quick.builtIn, 'Come back to camp now', 'Dinner at six', 'Bring water to the gate', 'Radio check please', 'The ford is flooded, take the long way round by the old mill'])`);
  await page.run(`openChat({ member: ${js(memberKey("Ana"))}, name: 'Ana' })`);
  await page.see("privateChat !== null && !running", "the private chat");
  for (const width of [1920, 1440, 1180, 1024, 900, 761, 390, 320]) {
    await page.size(width, 844);
    await page.run("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))");
    const wrong = await page.run(`[...document.querySelectorAll('.feeds section')].flatMap(s => {
      const q = s.querySelector('.quick'), box = q.getBoundingClientRect(), style = getComputedStyle(q), out = [];
      if (q.scrollWidth > q.clientWidth || q.scrollHeight > q.clientHeight || /auto|scroll/.test(style.overflowX + style.overflowY)) out.push('scrolls');
      for (const b of q.querySelectorAll('.na, .ed, .chip:not([hidden]), .chip-more:not([hidden])')) { const r = b.getBoundingClientRect(); if (r.left < box.left || r.right > box.right + .5 || r.top < box.top || r.bottom > box.bottom + .5) out.push('cut: ' + b.textContent); if (b.matches('.na, .ed') && b.scrollWidth > b.clientWidth) out.push('squeezed: ' + b.textContent); }
      if (!q.querySelector('.na') || !q.querySelector('.ed')) out.push('missing');
      if (box.height > 140) out.push('tall ' + box.height);
      const all = document.querySelector('.feeds').getBoundingClientRect(), na = q.querySelector('.na').getBoundingClientRect();
      if (getComputedStyle(q).visibility !== 'hidden' && na.right > all.left && na.left < all.right && (na.left < all.left - .5 || na.right > all.right + .5)) out.push('cut at the edge');
      return out.map(o => ${width} + ' ' + o);
    })`);
    assert.deepEqual(wrong, []);
    assert.equal(await page.run("document.querySelectorAll('.feeds .quick .na').length"), 3, "the private chat and two groups");
  }
  await page.size(1440, 900);
  await page.see(`document.querySelector('.feeds section .chip-more:not([hidden])')`, "the rest is under More");
  await page.run("document.querySelector('.feeds section:last-child .chip-more').click()");
  await page.see("[...document.querySelectorAll('#menu .opt')].some(o => o.textContent.startsWith('The ford is flooded'))", "the rest");
  await page.run("closeMenu(); closeChat()");
});

test("\"Ready check\": who answered and when", { skip }, async () => {
  await page.run("showTab('people')");
  await openGroup("Trail crew");
  await press("Ready check");
  await page.run("document.getElementById('confirm-yes').click()");
  await until(() => sentTexts().at(-1)?.startsWith("Ready check:"), "the question");
  await shows("group-notes", "Ready check: 0 of 3 ready");
  say(crew, "Luke", "I'm ready");
  await shows("group-notes", "Wrote \"I'm ready\", maybe before you asked"); // the Gateway was away until a moment ago
  await shows("group-notes", "0 of 3 ready");
  await sleep(Math.max(0, back + 20500 - Date.now()));
  say(crew, "Luke", "I'm ready");
  await shows("group-notes", "Ready check: 1 of 3 ready");
  await shows("group-notes", "No answer yet");
  await press("Ask again");
  await shows("group-notes", ", again at ");
  say(crew, "Owen", "I\u2019m ready");
  say(crew, "Zephyrine", "i'm ready.");
  await shows("group-notes", "Ready check: everyone is ready");
  assert.equal(await page.run(`Boolean(${at("ready-again")})`), false);
  await click("ready-close");
  await page.see("!document.querySelector('.rdy')", "closed");
});

test("an answer that waits here is none until the Gateway has it, and the buttons stay with the one they are for", { skip }, async () => {
  gateway.answer = m => (m.command ?? m.type) === "direct.send" ? "busy" : null;
  gateway.directText(home, "Ana", "Need assistance");
  await shows("bars", "Ana needs assistance");
  await page.run("document.querySelector('#bars [data-key^=answer0]').focus()");
  await press("Help is on the way");
  await shows("notice", "The Gateway has not taken your answer yet.");
  await shows("bars", "Not sent yet");
  assert.deepEqual([await titles(), await sounds()], [["Ana needs assistance"], 1], "still red, and it sounds");
  await page.see("document.activeElement?.closest('#bars') !== null", "the keyboard is still in the bar");
  say(crew, "Luke", "Need assistance");
  await shows("bars", "Luke needs assistance");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#bars .bar')].filter(b => b.querySelector('.ans')).map(b => b.querySelector('b').textContent)"), ["Ana needs assistance"]);
  gateway.answer = null;
  await until(() => page.run("state.alarms.some(a => a.name === 'Ana' && !a.confirmedAtUtc && a.help === 'coming')"), "green once it went out", 30000);
  await clear("Luke");
  await clear("Ana");
  await page.see("document.querySelectorAll('#bars .bar.help').length === 0", "no bar");
});

test("another message on its way does not hold up an answer, a call, or the buttons for them", { skip }, async () => {
  gateway.dropResults = 1; // the board is slow: the first answer is lost, and it is asked again after 10 s
  await page.run("void act('', 'Barn', 'group.send', { group: " + js(crew.id) + ", text: 'Slow one' })");
  await page.see("running", "it is on its way");
  say(home, "Ana", "Need assistance");
  await shows("bars", "Ana needs assistance");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#bars .ans button')].map(b => b.disabled)"), [false, false, false, false, false]);
  await openGroup("Trail crew");
  assert.deepEqual(await page.run("(c => [c.querySelector('.na').disabled, c.querySelector('.chip').disabled])(columns.get(" + js(crew.id) + ").quick)"), [false, true]);
  await press("On my way");
  await page.see("answeringNow.size === 1 && running", "both at once");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#bars .ans button')].map(b => b.disabled)"), [true, true, true, true, true], "the same call waits for its answer");
  await page.see("document.querySelector('#bars .calm b')?.textContent === 'Server is on the way to Ana' && !running && answeringNow.size === 0", "green", 30000);
});

test("when the open call goes away, a press that was meant for it does not answer the next", { skip }, async () => {
  say(home, "Ana", "Need assistance");
  await shows("bars", "Ana needs assistance");
  say(crew, "Luke", "Need assistance");
  await shows("bars", "Luke needs assistance");
  await answer("Luke", "Answer");
  const before = sentTexts().length;
  const went = await page.run(`(async () => {
    const luke = openAlarms().find(a => a.name === 'Luke');
    await call('alarms/confirm', { method: 'POST', body: { id: String(luke.id), count: String(luke.count) } });
    await refresh();
    const button = document.querySelector('#bars [data-key^=answer0]');
    button.click();
    return [button.dataset.key === 'answer0-' + openAlarms().find(a => a.name === 'Ana').id, answeringNow.size];
  })()`);
  assert.deepEqual([went, sentTexts().length], [[true, 0], before]);
  await sleep(800);
  assert.equal(await page.run("(() => { const own = notices; notice('Your answer was not sent.', true); noticeAfter(own, ''); const kept = byId('notice').textContent; noticeAfter(notices, ''); return kept + '|' + byId('notice').textContent; })()"),
    "Your answer was not sent.|", "what went well elsewhere does not take away this warning");
  await press("On my way");
  await page.see("document.querySelector('#bars .calm b')?.textContent === 'Server is on the way to Ana'", "green");
  await clear("Ana");
  await page.see("document.querySelectorAll('#bars .bar.help').length === 0", "no bar");
});

test("a question that opens right after another does not lose its answer", { skip }, async () => {
  const both = page.run("(() => { const first = confirmed('One?', '', 'Yes'); byId('confirm-yes').click(); const second = confirmed('Two?', '', 'Yes'); byId('confirm-no').click(); return Promise.race([Promise.all([first, second]), new Promise(r => setTimeout(r, 2000, 'lost'))]); })()");
  assert.deepEqual(await both, [true, false]);
  assert.equal(await page.run("byId('confirm').open"), false);
  await page.run("globalThis.third = confirmed('Three?', '', 'Yes').then(x => 'closed: ' + x); byId('confirm').close()");
  assert.equal(await page.run("third"), "closed: false", "closed with Escape");
});

test("answers are kept over a restart, and nothing of them is in the log", { skip }, async () => {
  say(crew, "Zephyrine", "Need assistance");
  await shows("bars", "Zephyrine needs assistance");
  await press("Help is on the way");
  await page.see("document.querySelector('#bars .calm')", "green");
  const log = server.output();
  await gateway.disconnect();
  await server.stop();
  server = await startServer({ folder });
  gateway.server = server.gatewayUrl;
  await gateway.connect();
  await Promise.all([page.close(), open.close()]);
  page = await openPage(server.url + "/admin.html", { width: 390, height: 844 });
  await signIn(server.code);
  await page.see("document.querySelector('#bars .calm b')?.textContent === 'Help is on the way to Zephyrine'", "still green");
  assert.equal(await page.run("quickTexts().length"), 9);
  for (const secret of ["Zephyrine", "Help is on the way", "Come back to camp", memberKey("Zephyrine")]) assert.equal((log + server.output()).includes(secret), false, "the log has " + secret);
  assert.deepEqual(page.errors, []);
  await page.run("signOut()");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  await shows("bars", "Help is on the way.");
  assert.equal(await page.run("(document.body.innerText + document.getElementById('quick-list').textContent).includes('Zephyrine')"), false);
});
