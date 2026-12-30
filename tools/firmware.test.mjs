// Server > Install firmware: the real page and the real esptool-js, with a pretend board on a pretend USB port.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { driver, findBrowser, openPage, startServer } from "./admin-test-kit.mjs";
import { makeFirmwareFolder } from "./new-firmware-folder.mjs";
import { madeUpBuild, pretendBoard } from "./pretend-board.mjs";

const FACTS = { board: "heltec-v4.2", version: "1.0.0-dev", build: "0abc1234", name: "MeshTrail for Heltec V4.2" };
const skip = !findBrowser() && "no browser on this computer";
let folder, shelf, server, page, manifest;
before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "trail-firmware-test-"));
  shelf = path.join(folder, "shelf");
  fs.mkdirSync(shelf);
  manifest = makeFirmwareFolder(madeUpBuild(path.join(folder, "build")), path.join(shelf, "example"), FACTS);
  server = await startServer({ env: { TrailServer__Firmware__RootDirectory: shelf } });
  if (!skip) page = await openPage(server.url + "/admin.html#settings/firmware");
});
after(async () => { await page?.close(); await server?.stop(); fs.rmSync(folder, { recursive: true, force: true }); });
const { press, shows, signIn } = driver(() => page);
const run = code => page.run(code), see = (code, what) => page.see(code, what);

async function open(options) {
  await run("window.before = true; location.reload()").catch(() => {});
  await see("!window.before && document.readyState === 'complete' && typeof signedIn !== 'undefined'", "the page again");
  await run(pretendBoard(options));
  if (await run("state === null && !document.getElementById('signin').hidden")) await signIn(server.code);
  await see("state !== null && !document.getElementById('panel-firmware').hidden", "the firmware page");
  await shows("fw-body", "MeshTrail for Heltec V4.2");
  await run("listenMs = 1500");
}
const choose = async model => { await see(`Boolean(document.querySelector('input[value="${model}"]:not(:disabled)'))`, "the choice " + model); await run(`document.querySelector('input[value="${model}"]').click()`); };
const connect = async (label = "Connect the board") => { await choose("heltec-v4.2"); await press(label); };
const asked = () => shows("fw-work", "Erase this board and install?");
const agree = async () => { await asked(); await press("Erase and install"); };
const ended = async what => { await shows("fw-work", what); await see("!install.busy && (!board.opened || board.closed === board.opened)", "the port to be closed"); };
const untouched = async () => { assert.equal(await run("board.untouched()"), true, "nothing on the board changed"); await shows("fw-work", "Nothing was changed on the board."); };
const asAdmin = async () => {
  const json = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };
  const session = await fetch(server.url + "/api/admin/v1/session", { method: "POST", headers: json, body: JSON.stringify({ code: server.code }) });
  return { ...json, cookie: session.headers.get("set-cookie").split(";")[0] };
};

test("only a signed-in admin gets the firmware, and only sound folders are offered", async () => {
  const at = server.url + "/api/admin/v1/firmware";
  for (const what of ["", "/example/0"]) assert.equal((await fetch(at + what, { headers: { "X-MeshTrail-Admin": "1" } })).status, 401);
  const headers = await asAdmin(), list = async () => (await fetch(at, { headers })).json();
  assert.deepEqual(await list(), { firmware: [manifest], unusable: 0 });
  const got = Buffer.from(await (await fetch(at + "/example/2", { headers })).arrayBuffer());
  assert.deepEqual(got, fs.readFileSync(path.join(shelf, "example", "app.bin")));
  for (const bad of ["/example/3", "/example/-1", "/..%2Fshelf%2Fexample/0", "/none/0", "/example/manifest.json"]) assert.equal((await fetch(at + bad, { headers })).status, 404, bad);
  const broken = path.join(shelf, "broken"), wrong = change => {
    fs.cpSync(path.join(shelf, "example"), broken, { recursive: true });
    const m = { ...structuredClone(manifest), id: "broken" };
    change(m);
    fs.writeFileSync(path.join(broken, "manifest.json"), JSON.stringify(m));
  };
  try {
    wrong(() => {});
    assert.equal((await list()).firmware.length, 2, "the copy itself is sound");
    for (const [why, change] of Object.entries({
      "another id": m => { m.id = "example"; }, "a path": m => { m.parts[0].file = "../example/app.bin"; }, "a missing file": m => { m.parts[0].file = "none.bin"; }, "another size": m => { m.parts[1].size--; },
      "an overlap": m => { m.parts[2].address = 0x1000; }, "beyond the flash": m => { m.parts[2].address = 0xfff000; }, "beside a sector": m => { m.parts[2].address += 4; }, "no parts": m => { m.parts = []; }, "an empty part": m => { m.parts[0] = null; }, "another model": m => { m.board = "heltec-v4.3"; }, "another chip": m => { m.chip = "ESP32-C3"; }, "no checksum": m => { m.parts[0].sha256 = "x"; } })) {
      wrong(change);
      const now = await list();
      assert.deepEqual([now.firmware.length, now.unusable], [1, 1], why);
    }
    fs.writeFileSync(path.join(broken, "manifest.json"), "{");
    assert.equal((await list()).unusable, 1);
  } finally { fs.rmSync(broken, { recursive: true, force: true }); }
  assert.throws(() => makeFirmwareFolder(path.join(folder, "build"), path.join(folder, "other"), { ...FACTS, megabytes: 8 }), /not for 8 MB/);
  assert.throws(() => makeFirmwareFolder(path.join(folder, "build"), path.join(folder, "other"), { ...FACTS, build: "0abc1235" }), /says it is version 1\.0\.0-dev-0abc1234/);
});

test("a full install: every part at its address, checked, and the board starts", { skip }, async () => {
  await open({});
  assert.equal(await run("location.hash"), "#settings/firmware");
  assert.equal(await run("[...document.querySelectorAll('#fw-body button')].at(-1).disabled"), true, "not before the model is chosen");
  await shows("fw-body", "A first install erases the board");
  await connect();
  await asked();
  assert.equal(await run("board.untouched()"), true, "nothing changes before the OK");
  await agree();
  await ended("Done. The board started with the new firmware.");
  await shows("fw-work", "It reports version 1.0.0-dev-0abc1234.");
  assert.deepEqual(await run("board.asked"), { filters: [{ usbVendorId: 0x303a }] });
  assert.equal(await run("board.erased"), 1);
  for (const p of manifest.parts) assert.equal(await run(`board.hash(${p.address}, ${p.size})`), p.sha256, p.file);
  assert.deepEqual(await run("board.writes.map(w => w.address)"), [0, 0x8000, 0x10000]);
  // The chip's own timers were off during the write, and locked again.
  assert.deepEqual(await run("[board.registers[0x60008098], board.registers[0x600080b4], board.registers[0x600080b0], board.registers[0x600080b8]]"), [0, 0x84b00000, 0, 0]);
  assert.equal(await run("board.mode"), "run");
  assert.equal(await run("pickedModel"), null, "the next board is asked about again");
  assert.deepEqual(page.errors, []);
});

test("the wrong board, or one nobody looked at, gets nothing", { skip }, async () => {
  await open({});
  for (const [model, why] of [["heltec-v4.3", "This firmware is not for V4.3."], ["unseen", "Don't install until you've seen the print."]]) {
    await choose(model);
    await shows("fw-body", why);
    assert.equal(await run("[...document.querySelectorAll('#fw-body button')].at(-1).disabled"), true);
    await run("installFirmware()");
    assert.equal(await run("board.opened"), 0);
  }
  for (const [options, why] of [[{ chipId: 5 }, "Its chip is ESP32-C3, and this firmware needs ESP32-S3."], [{ chipId: 77 }, "Its chip is one this page does not know."], [{ sizeId: 0x17 }, "It has 8 MB of storage, and a V4.2 has 16 MB."]]) {
    await open(options);
    await connect();
    await ended("This is not a Heltec V4.2.");
    await shows("fw-work", why);
    await untouched();
  }
});

test("a board with security on, or that doesn't tell, is left alone", { skip }, async () => {
  for (const options of [{ flags: 1 }, { flags: 4 }, { flags: 8 }, { crypt: 1 }]) {
    await open(options);
    await connect();
    await ended("Security is switched on");
    await untouched();
  }
  await open({ security: false });
  await connect();
  await ended("This is not a Heltec V4.2.");
  await untouched();
});

test("no board picked, a busy port, a cancel and a damaged download change nothing", { skip }, async () => {
  await open({ listed: false });
  await connect();
  await shows("fw-work", "No board was picked. Nothing was changed.");
  await open({ busy: true });
  await connect();
  await ended("The board is in use by another program.");
  await open({});
  await connect();
  await asked();
  await press("Cancel");
  await ended("Cancelled.");
  await untouched();
  assert.equal(await run("board.mode"), "run", "it runs its own firmware again");
  const file = path.join(shelf, "example", "app.bin"), good = fs.readFileSync(file), bad = Buffer.from(good);
  bad[70000] ^= 1;
  try {
    fs.writeFileSync(file, bad);
    await connect("Connect the board again");
    await ended("The firmware on the server is damaged.");
    await untouched();
  } finally { fs.writeFileSync(file, good); }
});

test("unplugged halfway: it says what to do, and a second try works", { skip }, async () => {
  await open({ unplugAt: 3 });
  await connect();
  await agree();
  await ended("The connection to the board was lost. The board is now empty or only half written, so it won’t start. It isn’t broken: just install again.");
  await shows("fw-work", "Hold the PRG button, press RST once, then let go of PRG.");
  await run("board.plugIn()");
  await connect("Connect the board again");
  await agree();
  await ended("Done. The board started with the new firmware.");
  for (const p of manifest.parts) assert.equal(await run(`board.hash(${p.address}, ${p.size})`), p.sha256, p.file);
  await open({});
  await connect();
  await asked();
  await run("board.unplug()");
  await ended("The connection to the board was lost. Nothing was changed on the board.");
});

test("a wrong byte is found, and a board that stays silent is told apart from one that starts", { skip }, async () => {
  await open({ wrongByte: true });
  await connect();
  await agree();
  await ended("What is on the board is not what was sent.");
  await open({ quiet: true });
  await connect();
  await agree();
  await ended("The firmware is on the board, and every byte was checked. The board didn't say anything after its restart, so look at its screen.");
});

test("it says Done only when the new firmware runs", { skip }, async () => {
  for (const [options, listen, says] of [[{ crash: true }, 3000, "it stops or restarts by itself."], [{ stuck: true }, 1500, "still waiting in install mode."], [{ says: "0.9.0-old" }, 1500, "The board started, but with another version. It reports 0.9.0-old instead of 0abc1234."]]) {
    await open(options);
    await run("listenMs = " + listen);
    await connect();
    await agree();
    await ended(says);
  }
});

test("a board that vanishes or goes silent early is started again, and the page says how to go on", { skip }, async () => {
  await open({ vanish: true });
  await connect();
  await ended("The connection to the board was lost. Nothing was changed on the board.");
  await shows("fw-work", "Hold the PRG button");
  await open({ deafAfterStart: true });
  await connect();
  await ended("The connection to the board stopped. Nothing was changed on the board.");
  assert.equal(await run("board.mode"), "run");
  await open({ chipId: 77 });
  await connect();
  await ended("This is not a Heltec V4.2.");
  assert.equal(await run("board.mode"), "run", "also when its chip is not known");
  await shows("fw-work", "press the RST button once");
});

test("two starts at once are one, and another open question stays what it was", { skip }, async () => {
  await open({});
  await choose("heltec-v4.2");
  await run("void installFirmware(); void installFirmware(); void 0");
  await run("window.other = confirmed('Remove Bob?', 'Made up.', 'Remove'); void 0");
  await asked();
  assert.equal(await run("document.getElementById('confirm-title').textContent"), "Remove Bob?");
  await run("document.getElementById('confirm-yes').click()");
  assert.equal(await run("window.other"), true);
  assert.equal(await run("board.erased"), 0);
  await agree();
  await ended("Done.");
  assert.equal(await run("board.opened"), 1);
});

test("signing out during an install does not stop it", { skip }, async () => {
  await open({ slow: 25 });
  await connect();
  await agree();
  await see("install.changed && board.blocks > 1", "the write to be under way");
  await run("showSignIn('', true)");
  await see("!install.busy", "the end of the install");
  assert.equal(await run("board.hash(65536, " + manifest.parts[2].size + ")"), manifest.parts[2].sha256);
  assert.equal(await run("document.getElementById('fw-body').textContent"), "");
  await signIn(server.code);
  await shows("fw-work", "Done.");
});

test("without a way to reach USB the page says what to do", { skip }, async () => {
  await open({});
  await run("Object.defineProperty(navigator, 'serial', { value: undefined, configurable: true }); renderFirmware()");
  await shows("fw-body", "Open this page in Chrome or Edge on a computer.");
  await run("Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true }); renderFirmware()");
  await shows("fw-body", "open this page through a localhost address");
  await choose("heltec-v4.2");
  assert.equal(await run("[...document.querySelectorAll('#fw-body button')].at(-1).disabled"), true);
  await page.size(390, 844);
  assert.ok(await run("document.documentElement.scrollWidth <= innerWidth"), "it fits a phone");
  assert.deepEqual(page.errors, []);
});
