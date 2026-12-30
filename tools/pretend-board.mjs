// A pretend ESP32-S3 board for a test browser: a serial port that speaks the chip's install protocol, so that the
// real esptool-js on the page talks to it. It runs inside the page, so it uses nothing from outside itself.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function board(options) {
  const b = { chipId: 9, sizeId: 0x18, flags: 0, crypt: 0, security: true, unplugAt: 0, wrongByte: false, quiet: false, listed: true, busy: false, silent: false, slow: 0, deafAfterStart: false, vanish: false, stuck: false, crash: false, says: null, ...options };
  const flash = b.flash = new Uint8Array(16 * 1048576).fill(0x5a);
  Object.assign(b, { erased: 0, writes: [], blocks: 0, starts: 0, opened: 0, closed: 0, registers: { 0x60008098: 0x13255, 0x600080b4: 0x4b00000, 0x6000812c: 1 }, mode: "run", plugged: true });
  const u32 = (a, at) => (a[at] | a[at + 1] << 8 | a[at + 2] << 16 | a[at + 3] << 24) >>> 0, bytes = n => [n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255];
  const md5 = data => {
    const padded = new Uint8Array((data.length + 72 >> 6) * 64), view = new DataView(padded.buffer);
    padded.set(data); padded[data.length] = 128;
    view.setUint32(padded.length - 8, data.length * 8, true); view.setUint32(padded.length - 4, Math.floor(data.length / 536870912), true);
    const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0), R = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
    let s = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
    for (let at = 0; at < padded.length; at += 64) {
      let [A, B, C, D] = s;
      for (let i = 0; i < 64; i++) {
        const q = i >> 4, f = [B & C | ~B & D, D & B | ~D & C, B ^ C ^ D, C ^ (B | ~D)][q], g = [i, 5 * i + 1, 3 * i + 5, 7 * i][q] & 15;
        const x = A + f + K[i] + view.getInt32(at + g * 4, true) | 0, r = R[q][i & 3];
        [A, D, C, B] = [D, C, B, B + (x << r | x >>> 32 - r) | 0];
      }
      s = [s[0] + A | 0, s[1] + B | 0, s[2] + C | 0, s[3] + D | 0];
    }
    return s.flatMap(bytes);
  };
  let out = null, frame = null, escaped = false, stub = false, dtr = false, rts = false, next = "run", deflated = [], target = 0;
  const say = data => { if (out && b.plugged) out.enqueue(new Uint8Array(data)); };
  const packet = data => say([0xc0, ...data.flatMap(x => x === 0xc0 ? [0xdb, 0xdc] : x === 0xdb ? [0xdb, 0xdd] : [x]), 0xc0]);
  const reply = (op, value = 0, data = []) => packet([1, op, data.length + 2 & 255, data.length + 2 >> 8, ...bytes(value), ...data, 0, 0]);
  const refuse = op => packet([1, op, 2, 0, 0, 0, 0, 0, 1, 5]);
  const send = text => setTimeout(() => say(new TextEncoder().encode(text)), 50);
  // The timers' registers only take a value while their own lock is open.
  const LOCKS = { 0x60008098: [0x600080b0, 0x50d83aa1], 0x600080b4: [0x600080b8, 0x8f1d312a] };
  function setRegister(at, value, mask) {
    const lock = LOCKS[at];
    if (lock && b.registers[lock[0]] !== lock[1]) return;
    if (at === 0x6000812c && b.stuck) return;
    b.registers[at] = ((b.registers[at] ?? 0) & ~mask | value & mask) >>> 0;
  }
  function begin(mode) {
    b.mode = mode; stub = false; b.starts++;
    if (mode === "download") { if (b.vanish) void unplug(); return; }
    if (b.registers[0x6000812c] & 1 && flash[0] === 0xe9) { b.mode = "download"; send("ESP-ROM:esp32s3-20210327\r\nboot:0x0 (DOWNLOAD(USB/UART0))\r\nwaiting for download\r\n"); return; }
    if (b.quiet) return;
    const version = b.says ??  new TextDecoder().decode(flash.slice(0x10030, 0x10050)).split("\0")[0];
    if (u32(flash, 0x10020) === 0xabcd5432) send("ESP-ROM:esp32s3-20210327\r\nboot:0x8 (SPI_FAST_FLASH_BOOT)\r\nI (201) app_init: App version:      " + version + "\r\n");
    if (b.crash) setTimeout(() => send("assert failed: made_up main.c:1\r\n"), 1500);
  }
  async function unplug() {
    b.plugged = false;
    try { out.error(new DOMException("The device has been lost.", "NetworkError")); } catch { /* closed already */ }
    navigator.serial.dispatchEvent(Object.assign(new Event("disconnect"), { port }));
  }
  async function command(p) {
    const op = p[1], d = p.slice(8);
    if (b.slow) await new Promise(r => setTimeout(r, b.slow));
    if (b.mode !== "download" || b.silent) return;
    if (op === 0x08) { for (let i = 0; i < 8; i++) reply(op, stub ? 0 : 0x20120707); return; }
    if (op === 0x14) { if (!b.security) { refuse(op); return; } reply(op, 0, [...bytes(b.flags), b.crypt, 0, 0, 0, 0, 0, 0, 0, ...bytes(b.chipId), ...bytes(0)]); return; }
    if (op === 0x0a) { const at = u32(d, 0); reply(op, at === 0x60002058 ? b.sizeId << 16 | 0x40ef : at === 0x60002000 ? 0 : b.registers[at] ?? 0); return; }
    if (op === 0x09) { setRegister(u32(d, 0), u32(d, 4), u32(d, 8)); reply(op); return; }
    if (op === 0x05 || op === 0x07 || op === 0x0d || op === 0x0b) { reply(op); return; }
    if (op === 0x06) { reply(op); if (b.deafAfterStart) { b.silent = true; return; } stub = true; packet([0x4f, 0x48, 0x41, 0x49]); return; }
    if (op >= 0xd0 && !stub) { refuse(op); return; }
    if (op === 0xd0) { b.erased++; flash.fill(255); setTimeout(() => reply(op), b.eraseMs ?? 100); return; }
    if (op === 0x10) { deflated = []; target = u32(d, 12); b.writes.push({ address: target, size: u32(d, 0) }); reply(op); return; }
    if (op === 0x11) { if (++b.blocks === b.unplugAt) { void unplug(); return; } deflated.push(new Uint8Array(d.slice(16))); reply(op); return; }
    if (op === 0x12) {
      const plain = new Uint8Array(await new Response(new Blob(deflated).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
      flash.set(plain, target);
      if (b.wrongByte) flash[target + 5] ^= 1;
      reply(op); return;
    }
    if (op === 0x13) { reply(op, 0, md5(flash.slice(u32(d, 0), u32(d, 0) + u32(d, 4)))); return; }
    refuse(op);
  }
  let work = Promise.resolve();
  const port = {
    readable: null, writable: null,
    getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    open: async () => {
      if (b.busy || !b.plugged) throw new DOMException("Failed to execute 'open' on 'SerialPort': Failed to open serial port.", "NetworkError");
      if (port.readable) throw new DOMException("The port is already open.", "InvalidStateError");
      b.opened++;
      port.readable = new ReadableStream({ start(controller) { out = controller; } });
      port.writable = new WritableStream({ write(chunk) {
        for (const x of chunk) {
          if (x === 0xc0) { if (frame?.length) { const whole = frame; frame = null; work = work.then(() => command(whole)); } else frame = []; }
          else if (frame) { if (escaped) { frame.push(x === 0xdc ? 0xc0 : 0xdb); escaped = false; } else if (x === 0xdb) escaped = true; else frame.push(x); }
        }
      } });
    },
    close: async () => { b.closed++; port.readable = port.writable = out = null; },
    setSignals: async s => {
      if (!b.plugged) throw new DOMException("The device has been lost.", "NetworkError");
      if ("dataTerminalReady" in s) dtr = s.dataTerminalReady;
      if ("requestToSend" in s) {
        if (s.requestToSend && !rts) next = dtr ? "download" : "run";
        if (!s.requestToSend && rts) begin(next);
        rts = s.requestToSend;
      }
    },
  };
  const serial = Object.assign(new EventTarget(), { requestPort: async asked => { b.asked = asked; if (!b.listed) throw new DOMException("No port selected by the user.", "NotFoundError"); return port; } });
  Object.defineProperty(navigator, "serial", { value: serial, configurable: true });
  b.plugIn = () => { b.plugged = true; b.unplugAt = 0; port.readable = port.writable = null; frame = null; };
  b.unplug = unplug;
  b.untouched = () => b.erased === 0 && b.writes.length === 0 && flash.every(x => x === 0x5a);
  b.hash = async (address, size) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", flash.slice(address, address + size)))].map(x => x.toString(16).padStart(2, "0")).join("");
  globalThis.board = b;
}
export const pretendBoard = (options = {}) => `(${board})(${JSON.stringify(options)})`;

// A made-up build, with the few bytes that matter in the right places.
export function madeUpBuild(folder, { version = "1.0.0-dev-0abc1234", size = 90000 } = {}) {
  const noise = (length, seed) => { const parts = []; for (let i = 0; i * 32 < length; i++) parts.push(createHash("sha256").update(seed + i).digest()); return Buffer.concat(parts).subarray(0, length); };
  const app = noise(size, "app"), boot = noise(5000, "boot"), at = 0x20;
  boot.set([0xe9, 3, 2, 0x4f]);
  app.writeUInt32LE(0xabcd5432, at);
  app.fill(0, at + 16, at + 48).write(version, at + 16);
  fs.mkdirSync(path.join(folder, "bootloader"), { recursive: true });
  fs.writeFileSync(path.join(folder, "bootloader", "bootloader.bin"), boot);
  fs.writeFileSync(path.join(folder, "partitions.bin"), noise(3072, "parts"));
  fs.writeFileSync(path.join(folder, "app.bin"), app);
  fs.writeFileSync(path.join(folder, "flash_args"), "--flash_mode dio --flash_freq 80m --flash_size 16MB\n0x0 bootloader/bootloader.bin\n0x8000 partitions.bin\n0x10000 app.bin\n");
  return folder;
}
