// Private chats on the Messages page, in a real browser with a fake gateway.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FakeGateway, memberKey } from "./fake-gateway.mjs";
import { driver, findBrowser, openPage, sleep, startServer, until } from "./admin-test-kit.mjs";

const skip = !findBrowser() && !process.env.CI && "no Chrome or Edge on this PC";
const shots = process.env.ADMIN_SHOTS;
const js = JSON.stringify, ana = memberKey("Ana");
let server, gateway, page, home, crew;
const { text, press, pick, shows, signIn } = driver(() => page);
const COL = "columns.get(talk?.member)";
// The open private chat.
const chat = () => page.run(COL + ".list.textContent");
const says = what => page.see(`${COL}?.list.innerText.replace(/\\s+/g, ' ').includes(${js(what)})`, `"${what}" in the chat`).catch(async e => { throw new Error(e.message + "; it says: " + await chat()); });
const row = name => page.run(`(() => { const b = [...document.querySelectorAll('#chat-people button')].find(b => b.querySelector('b').textContent === ${js(name)}); if (!b) throw new Error('no chat ' + ${js(name)}); b.click(); })()`);
const type = value => page.run(`(() => { const i = ${COL}.input; i.value = ${js(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const typed = () => page.run(COL + ".input.value");
const send = name => press("Send to " + name);
const unread = () => page.run("document.getElementById('unread').hidden ? '' : document.getElementById('unread').textContent");
const openPerson = async name => { await page.run("document.getElementById('tab-people').click()"); await page.see(`[...document.querySelectorAll('#groups tr')].some(r => r.dataset.person === ${js(name)})`, name);
  await page.run(`[...document.querySelectorAll('#groups tr')].find(r => r.dataset.person === ${js(name)}).querySelector('.pn').click()`); };
const shot = async name => { if (shots) { await sleep(150); await page.screenshot(`${shots}/${name}.png`); } };

before(async () => {
  if (skip) return;
  server = await startServer();
  gateway = new FakeGateway({ ...await server.trust("Barn"), name: "Barn", directMessages: true });
  home = gateway.addGroup("Home", "optional", ["Ana", "Marko", "Lena"]);
  crew = gateway.addGroup("Trail crew", "optional", ["Ana", "Sam"]);
  await gateway.connect();
  page = await openPage(server.url + "/admin.html", { width: 1280, height: 800 });
  await signIn(server.code);
  await page.see("direct.people.length === 4", "the people");
});
after(async () => { await page?.close(); await gateway?.disconnect(); await server?.stop(); });

test("from a person to their chat, and only their device makes it Delivered", { skip }, async () => {
  gateway.text(home, { member: memberKey("Marko"), name: "Marko" }, "Back at the cabin");
  await openPerson("Ana");
  await page.see("[...document.querySelectorAll('#group-person button')].some(b => b.textContent === 'Message')", "the button");
  await shot("person");
  await press("Message");
  assert.equal(await page.run(COL + ".head.textContent"), "AnaPrivate");
  await shows("private-chats", "anyone else who can sign in here");
  await shows("chat-people", "Ana No messages yet");
  assert.equal(await page.run(`document.activeElement === ${COL}.input`), true, "ready to type");
  await type("Can you bring the spare battery?");
  await send("Ana");
  await says("Can you bring the spare battery? Sending\u2026");
  assert.equal(await typed(), "");
  await until(() => gateway.ran.some(c => c.command === "direct.send"), "on the board");
  const group = gateway.groups.get(gateway.ran.find(c => c.command === "direct.send").group);
  assert.equal((await chat()).includes("Delivered"), false);
  gateway.directState(group, "Ana", 1, "delivered");
  await says("Delivered");
  const inHome = await page.run(`columns.get(${js(home.id)}).list.textContent`);
  assert.deepEqual([inHome.includes("battery"), inHome.includes("Back at the cabin")], [false, true], "not in the group's column");
  await press("Close the chat with Ana");
  assert.equal(await page.run("document.getElementById('feeds').textContent.includes('battery')"), false);
});

test("unread marks, gone once it was on the screen", { skip }, async () => {
  const reply = gateway.directText(home, "Ana", "Yes, leaving in ten minutes");
  gateway.directText(home, "Lena", "Is the north gate open?");
  await page.see("document.getElementById('unread').textContent === '2'", "two new");
  await gateway.again(reply);
  await shot("messages-group");
  await row("Ana");
  await says("Yes, leaving in ten minutes");
  await page.see("document.getElementById('unread').textContent === '1'", "one left");
  assert.equal(await page.run(`[...${COL}.list.querySelectorAll('header b')].filter(b => b.textContent === 'Ana').length`), 1, "a repeat shows once");
  await page.run("document.getElementById('tab-gateway').click()");
  gateway.directText(home, "Ana", "At the gate now");
  await page.see("document.getElementById('unread').textContent === '2'", "not read while another page is open");
  await page.run("document.getElementById('tab-messages').click()");
  await page.see("document.getElementById('unread').textContent === '1'", "read when it shows");
});

test("what is typed stays with its chat", { skip }, async () => {
  await type("only for Ana");
  await row("Lena");
  assert.equal(await typed(), "");
  assert.equal(await page.run(`columns.get(${js(home.id)}).input.value`), "");
  await row("Ana");
  assert.equal(await typed(), "only for Ana");
  await type("");
  await page.see("privateChat?.member === talk.member", "Ana's chat, read before the next test loses answers");
});

const lose = what => page.run(`window.realFetch ??= window.fetch; window.fetch = async (url, o) => { const r = await realFetch(url, o); if (${js(what)}.some(w => String(url).endsWith(w))) throw new TypeError('lost'); return r; }`);
const times = said => gateway.ran.filter(c => c.command === "direct.send" && c.text === said).length;

test("no answer from the server: pressed again, sent once", { skip }, async () => {
  await lose(["/direct/send", "/direct/chat", "/direct"]);
  await type("Take the lower trail");
  await send("Ana");
  await shows("notice", "Press Send again; it will not be sent twice.");
  await lose(["/direct/chat", "/direct"]);
  await send("Ana");
  await page.see(`${COL}.input.value === ''`, "sent");
  await lose([]);
  await until(() => times("Take the lower trail") > 0, "on the board");
  await page.see("privateChat.texts.filter(t => t.text === 'Take the lower trail').length === 1", "there once");
  // The same, but another chat gets a text in between, and then the server's own list tells that it arrived.
  await lose(["/direct/send", "/direct/chat", "/direct"]);
  await type("Bring the long rope");
  await send("Ana");
  await shows("notice", "Press Send again");
  await lose([]);
  await row("Lena");
  await page.see("privateChat?.member === talk.member", "Lena's chat");
  await type("Hi Lena");
  await send("Lena");
  await until(() => times("Hi Lena") === 1, "Lena's text");
  await row("Ana");
  await page.see(`${COL}.input.value === ''`, "it arrived, so the box is empty");
  await sleep(500);
  assert.equal(await page.run("privateChat.texts.filter(t => t.text === 'Bring the long rope').length"), 1);
  // The list shows it while the send still waits for its answer: done, and nothing asks to press Send again.
  await page.run(`window.fetch = async (url, o) => { const r = await realFetch(url, o); if (String(url).endsWith('/direct/send')) { await new Promise(done => { window.giveUp = done; }); throw new TypeError('lost'); } return r; }`);
  await type("Close the south gate");
  await send("Ana");
  await page.see("window.giveUp", "the server has it");
  await page.run("void readDirect()");
  await page.see(`${COL}.input.value === ''`, "seen in the list");
  await page.run("giveUp()");
  await page.see("!running", "the send ended");
  assert.equal((await text("notice")).includes("Press Send"), false);
  await lose([]);
  // The same words again, on purpose, are a new text.
  await type("Bring the long rope");
  await send("Ana");
  await page.see("privateChat.texts.filter(t => t.text === 'Bring the long rope').length === 2", "a new text");
});

test("a late answer never replaces a newer one", { skip }, async () => {
  await page.run(`window.fetch = async (url, o) => { const r = await realFetch(url, o); if (String(url).endsWith('/direct/chat') && !window.held) { let free; const wait = new Promise(done => { free = done; }); window.held = free; await wait; window.landed = true; } return r; }; void readDirect();`);
  await page.see("window.held", "an answer on its way");
  const before = await page.run("privateChat.texts.length");
  await type("Newest of all");
  await send("Ana");
  await says("Newest of all");
  await page.run("held()");
  await page.see("window.landed", "the late answer");
  await sleep(100);
  assert.equal(await page.run("privateChat.texts.length"), before + 1);
  await lose([]);
});

test("many new texts: the chat opens at the first, and they are read at the end", { skip }, async () => {
  await row("Ana");
  const before = Number(await unread());
  for (let i = 1; i <= 20; i++) gateway.directText(home, "Lena", "Camera " + i + " checked");
  await page.see(`document.getElementById('unread').textContent === '${before + 20}'`, "twenty new");
  await row("Lena");
  await says("Camera 20 checked");
  await sleep(300);
  const seen = said => page.run(`(() => { const l = ${COL}.list, box = l.getBoundingClientRect(), p = [...l.querySelectorAll('p')].find(p => p.textContent.includes(${js(said)})).getBoundingClientRect(); return p.top >= box.top && p.bottom <= box.bottom; })()`);
  assert.deepEqual([await seen("Camera 1 checked"), await seen("Camera 20 checked")], [true, false]);
  assert.equal(await unread(), String(before + 20), "not read yet");
  await page.run(`${COL}.list.scrollTop = 1e6; void readDirect()`);
  await page.see("!direct.chats.find(c => c.member === talk.member).unread", "read at the end");
  // The same while the chat is open but nobody looks.
  await page.run("Object.defineProperty(document, 'hidden', { value: true, configurable: true })");
  for (let i = 21; i <= 40; i++) gateway.directText(home, "Lena", "Camera " + i + " checked");
  await sleep(500); // a hidden page asks for nothing
  await page.run("delete document.hidden; void readDirect()");
  await page.see("privateChat.texts.some(t => t.text === 'Camera 40 checked')", "twenty more");
  await sleep(300);
  assert.deepEqual([await seen("Camera 21 checked"), await seen("Camera 40 checked")], [true, false]);
  assert.equal(await page.run("direct.chats.find(c => c.member === talk.member).unread"), 20);
  await page.run(`${COL}.list.scrollTop = 1e6; void readDirect()`);
  await page.see("!direct.chats.find(c => c.member === talk.member).unread", "read at the end");
  await row("Ana");
  await says("Newest of all");
});

test("the words for each state", { skip }, async () => {
  const say = t => page.run(`privateState(${js(t)})`);
  assert.equal(await say({ theirs: false, state: "sending", retrying: true }), "Failed sending. Will retry.");
  assert.equal(await say({ theirs: false, state: "sending", retrying: false }), "Sending\u2026");
  assert.equal(await say({ theirs: false, state: "failed", reason: "something" }), "Not delivered.");
  await page.run("privateChat.texts.at(-1).retrying = true; renderMessages()");
  await says("Failed sending. Will retry.");
  await shot("messages-private");
  assert.equal(await page.run("document.documentElement.scrollWidth > innerWidth"), false);
});

test("nothing is read that is not on the screen, also on a phone", { skip }, async () => {
  await page.size(390, 844);
  await page.run("document.getElementById('feeds').scrollLeft = 1e6"); // on to the groups
  await sleep(300);
  const before = Number(await unread());
  gateway.directText(home, "Ana", "Snow on the ridge");
  await page.see(`document.getElementById('unread').textContent === '${before + 1}'`, "marked new");
  await sleep(300);
  assert.equal(await unread(), String(before + 1));
  await row("Ana");
  assert.equal(await page.run("document.getElementById('feeds').scrollLeft"), 0, "the chat comes into view");
  await page.see(`document.getElementById('unread').textContent === '${before || ""}'`, "read");
  assert.equal(await page.run("document.documentElement.scrollWidth > innerWidth"), false, "no sideways scrolling");
  await shot("phone-chat");
  await press("Close the chat with Ana");
  assert.equal(await page.run("document.activeElement.querySelector('b')?.textContent"), "Ana", "the keyboard is on the chat it came from");
  await row("Ana");
  await page.size(1280, 800);
});

test("why nothing can be sent, with the chat still there", { skip }, async () => {
  const closed = async why => { await page.see(`${COL}.foot.textContent === ${js(why)}`, why); assert.equal(await page.run(COL + ".form.hidden"), true); assert.ok((await chat()).includes("spare battery")); };
  await gateway.disconnect();
  await closed("The Gateway is not connected, so nothing can be sent now.");
  await shot("private-offline");
  await gateway.connect();
  for (const group of [home, crew]) gateway.chatOf(group, ana).direct = "off";
  await gateway.restart();
  await closed("Ana turned off private messages from this server.");
  for (const group of [home, crew]) { gateway.chatOf(group, ana).direct = "ready"; group.members = group.members.filter(m => m.member !== ana); gateway.event("member.left", group, { member: ana, name: "Ana" }); }
  await closed("Ana is no longer in a group this server runs, so nothing can be sent. You can still read this chat.");
  await shot("private-gone");
});

test("a gateway without it: no button, and the group's messages still work", { skip }, async () => {
  await gateway.disconnect();
  gateway.directMessages = false;
  await gateway.connect();
  await page.see("direct.people.length === 0", "nobody to write to");
  await openPerson("Marko");
  await shows("group-person", "Marko");
  assert.deepEqual(await page.run("[...document.querySelectorAll('#group-person footer .btn')].map(b => b.textContent)"), ["Message group"]);
  await press("Message group");
  assert.equal(await page.run(`document.activeElement === columns.get(${js(home.id)}).input`), true, "in the group's column");
  await page.run(`(() => { const i = columns.get(${js(home.id)}).input; i.value = 'Dinner at six'; i.dispatchEvent(new Event('input')); })()`);
  await press("Send to Home");
  await page.see(`columns.get(${js(home.id)}).list.textContent.includes('Dinner at six')`, "in the group");
  assert.deepEqual(page.errors, []);
});

test("signing out leaves nothing of it in the page", { skip }, async () => {
  await row("Ana");
  await type("half a thought");
  await pick("account", "Sign out");
  await page.see("!document.getElementById('signin').hidden", "signed out");
  await sleep(300);
  const left = await page.run("document.body.innerHTML + JSON.stringify([direct, talk, privateChat, [...unsent], [...columns.keys()], selected])");
  for (const word of ["Ana", "battery", "half a thought", ana]) assert.equal(left.includes(word), false, word);
});
