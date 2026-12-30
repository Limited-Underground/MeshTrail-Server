// Shared by the admin screen tests: the real API on this PC with a throwaway admin code,
// and a headless browser driven over its DevTools socket. Build the API first
// (npm run test:admin does).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const api = fileURLToPath(new URL("../server/TrailServer.Api/", import.meta.url));
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(check, what, ms = Number(process.env.TEST_WAIT_MS) || 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await sleep(50);
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

async function stopped(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise(resolve => child.once("exit", resolve));
  child.kill();
  await gone;
}

// maps: {} for a server with maps, or with other places to download them from.
// Give it a folder to start again with the same settings and admin code; the folder is then yours to remove.
export async function startServer({ admin = true, folder: given, direct = true, maps = null, secure = true, web = true, env = {} } = {}) {
  const folder = given ?? fs.mkdtempSync(path.join(os.tmpdir(), "trail-admin-test-"));
  const kept = path.join(folder, "admin-token");
  const code = fs.existsSync(kept) ? fs.readFileSync(kept, "utf8").trim() : randomBytes(32).toString("hex"), tokenFile = path.join(folder, "admin-token");
  fs.writeFileSync(tokenFile, code + "\n");
  const url = "http://127.0.0.1:" + await freePort(), gatewayUrl = "https://127.0.0.1:" + await freePort(), webUrl = "https://127.0.0.1:" + await freePort();
  // On a host the server's own addresses are written here (trail-server-address). This one is made up.
  if (web && !fs.existsSync(path.join(folder, "addresses"))) fs.writeFileSync(path.join(folder, "addresses"), "192.168.1.50\n");
  let output = "";
  const child = spawn("dotnet", ["bin/Release/net10.0/TrailServer.Api.dll"], { cwd: api, env: { ...process.env, ASPNETCORE_URLS: url,
    ASPNETCORE_ENVIRONMENT: "Production", Logging__LogLevel__Default: "Debug",
    TrailServer__AdminAccess__Enabled: String(admin), TrailServer__AdminAccess__TokenFile: tokenFile,
    ...(maps ? { TrailServer__Maps__Enabled: "true", TrailServer__Maps__RootDirectory: path.join(folder, "maps"), ...Object.fromEntries(Object.entries(maps).map(([k, v]) => ["TrailServer__Maps__" + k, v])) } : {}),
    TrailServer__GatewayLink__SecureUrl: secure ? gatewayUrl : "",
    TrailServer__WebPages__SecureUrl: web ? webUrl : "", TrailServer__WebPages__PublicPort: new URL(webUrl).port,
    TrailServer__Settings__File: path.join(folder, "settings.json"),
    ...(direct ? {} : { TrailServer__GatewayLink__DirectMessages: "false" }), // on, as installed, unless a test says no
    TrailServer__GatewayLink__StateFile: path.join(folder, "live-state.json"), ...env } });
  child.stdout.on("data", d => { output += d; });
  child.stderr.on("data", d => { output += d; });
  const stop = async () => { await stopped(child); if (!given) fs.rmSync(folder, { recursive: true, force: true }); };
  try {
    await until(async () => {
      if (child.exitCode !== null) throw new Error("the API stopped:\n" + output);
      return fetch(url + "/api/health").then(r => r.ok, () => false);
    }, "the API to answer", 30000);
  } catch (error) { await stop(); throw error; }
  // What a stand-in Gateway needs for the secure link: an admin makes it a key.
  const trust = async name => {
    const json = { "X-MeshTrail-Admin": "1", "Content-Type": "application/json" };
    const session = await fetch(url + "/api/admin/v1/session", { method: "POST", headers: json, body: JSON.stringify({ code }) });
    const made = await (await fetch(url + "/api/admin/v1/gateway/key", { method: "POST", headers: { ...json, cookie: session.headers.get("set-cookie").split(";")[0] }, body: JSON.stringify({ name, fresh: true }) })).json();
    if (!made.ok) throw new Error("no key: " + made.code);
    return { server: gatewayUrl, key: made.key, certificate: made.certificate };
  };
  return { folder, url, gatewayUrl, webUrl, code, output: () => output, stop, trust };
}

// Opens a page at the server's made-up address, as another device does; the certificate itself is checked elsewhere.
export const ON_WIFI = ["--host-resolver-rules=MAP 192.168.1.50 127.0.0.1", "--ignore-certificate-errors"];
export const onWifi = url => url.replace("127.0.0.1", "192.168.1.50");

export function findBrowser() {
  return [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"]
    .find(p => p && fs.existsSync(p));
}

export async function openPage(url, { width = 1280, height = 900, args = [] } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "trail-admin-browser-"));
  const child = spawn(findBrowser(), ["--headless=new", "--mute-audio", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run",
    "--no-default-browser-check", "--disable-extensions", ...(process.platform === "linux" ? ["--no-sandbox", "--enable-unsafe-swiftshader"] : []), `--window-size=${width},${height}`, ...args, "about:blank"]);
  let output = "";
  child.stderr.on("data", d => { output += d; });
  let quit = async () => {};
  const close = async () => {
    // Asked to close, the browser ends its helper processes too; those hold the profile folder on Windows.
    const gone = new Promise(resolve => child.once("exit", resolve));
    await quit();
    await Promise.race([gone, sleep(1500)]);
    await stopped(child);
    for (let i = 0; i < 25; i++) try { fs.rmSync(profile, { recursive: true, force: true }); return; } catch { await sleep(200); }
  };
  try {
    const port = await until(() => output.match(/ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1], "the browser", 30000);
    const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"), "a page");
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const waiting = new Map(), errors = [];
    let next = 0;
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, m => m.error ? reject(new Error(m.error.message)) : resolve(m.result));
      socket.send(JSON.stringify({ id, method, params }));
    });
    const run = async expression => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    quit = async () => { void send("Browser.close").catch(() => {}); };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // copying needs a focused page
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url });
    return {
      run, errors, close,
      size: (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }),
      // A real click of the mouse; count 2: the second one of a double click.
      mouse: async (x, y, count = 1) => { for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: count }); },
      see: (expression, what = expression) => until(() => run(expression).catch(() => false), what),
      screenshot: async file => fs.writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")),
    };
  } catch (error) { await close(); throw error; }
}

// What the admin screen's tests do again and again. get: gives the page once it is open.
export function driver(get) {
  const js = JSON.stringify, run = code => get().run(code), see = (code, what) => get().see(code, what);
  const shown = label => `[...document.querySelectorAll('button')].find(b => b.offsetParent && !b.disabled && (b.textContent.trim() === ${js(label)} || b.getAttribute('aria-label') === ${js(label)}))`;
  const text = id => run(`document.getElementById(${js(id)}).textContent.replace(/\\s+/g, ' ').trim()`);
  const press = async label => { await see(`Boolean(${shown(label)})`, "the button " + label); await run(shown(label) + ".click()"); };
  const at = key => `[...document.querySelectorAll('[data-key]')].find(b => b.offsetParent && b.getAttribute('data-key') === ${js(key)})`;
  return {
    text, press, at,
    // Opens a menu by its key and picks from it.
    pick: async (key, item) => {
      const option = `[...document.querySelectorAll('#menu .opt')].find(o => (o.querySelector('span').firstChild.textContent) === ${js(item)})`;
      await see(`Boolean(${at(key)})`, "the menu " + key);
      await run(`closeMenu(); ${at(key)}.click()`);
      await see(`Boolean(${option}) && !${option}.disabled`, `"${item}" in the menu ${key}`);
      await run(option + ".click()");
    },
    click: key => run(`${at(key)}.click()`),
    shows: (id, what) => see(`document.getElementById(${js(id)}).innerText.replace(/\\s+/g, ' ').includes(${js(what)})`, `"${what}" in ${id}`).catch(async e => { throw new Error(e.message + "; it says: " + await text(id)); }),
    type: (id, value) => run(`(() => { const i = document.getElementById(${js(id)}); i.value = ${js(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`),
    openGroup: name => run(`(() => { const t = [...document.querySelectorAll('#group-tabs a')].find(t => t.title === ${js(name)}); if (!t) throw new Error('no group ' + ${js(name)}); t.click(); })()`),
    signIn: async code => {
      await see("!document.getElementById('signin').hidden", "the sign-in form");
      await run(`document.getElementById('code').value = ${js(code)}; document.querySelector('#signin button').click()`);
      await see("state !== null && !document.getElementById('tabs').hidden", "the pages");
    },
  };
}
