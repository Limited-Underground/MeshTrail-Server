import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../server/TrailServer.Api/wwwroot/map.js", import.meta.url), "utf8");

function signedInPage(fetch) {
  const button = {};
  const elements = {
    login: { hidden: true, querySelector: () => button },
    workspace: { hidden: false },
    "package-info": { textContent: "Map area" },
    password: { value: "fixture" },
    signout: {},
    status: { classList: { toggle(_, value) { elements.status.error = value; } } },
  };
  const context = vm.createContext({
    document: { getElementById: id => elements[id] },
    window: { addEventListener() {} },
    location: { protocol: "https:" },
    maplibregl: { removeProtocol(name) { elements.removed = name; } },
    fetch, AbortSignal, MAP_TEST_NO_AUTOSTART: true,
  });
  vm.runInContext(script, context);
  vm.runInContext("token = 'fixture'; map = {remove() {}}; protocol = {};", context);
  return {
    signout: elements.signout.onclick,
    status: elements.status,
    submit: button,
    assertCleared() {
      assert.equal(vm.runInContext("token === '' && !map && !protocol", context), true);
      assert.equal(elements.removed, "pmtiles");
      assert.equal(elements.password.value, "");
      assert.equal(elements.workspace.hidden, true);
      assert.equal(elements.login.hidden, false);
      assert.equal(elements["package-info"].textContent, "");
    },
  };
}

test("local access ends immediately and only HTTP 204 confirms sign-out", async () => {
  const pending = Promise.withResolvers();
  let request;
  const page = signedInPage((url, options) => {
    request = { url, ...options };
    return pending.promise;
  });
  const signingOut = page.signout();
  page.assertCleared();
  assert.notEqual(page.status.textContent, "Signed out.");
  assert.equal(page.submit.disabled, true);
  assert.equal(request.url, "/api/accounts/v1/logout");
  assert.equal(request.method, "POST");
  assert.equal(request.headers.Authorization, "Bearer fixture");
  assert.equal(request.credentials, "omit");
  assert.equal(request.redirect, "error");
  assert.ok(request.signal instanceof AbortSignal);
  pending.resolve({ ok: true, status: 204 });
  await signingOut;
  assert.equal(page.status.textContent, "Signed out.");
  assert.equal(page.status.error, false);
  assert.equal(page.submit.disabled, false);
});

for (const code of [200, 401, 403, 503, "offline", "timeout"]) {
  test("map logout warns about unconfirmed revocation on " + code, async () => {
    const page = signedInPage(async () => {
      if (code === "offline") throw new TypeError("offline");
      if (code === "timeout") throw new DOMException("timeout", "TimeoutError");
      return { ok: code === 200, status: code };
    });
    await page.signout();
    page.assertCleared();
    assert.match(page.status.textContent, /Signed out on this device/);
    assert.match(page.status.textContent, /confirm session revocation/);
    assert.equal(page.status.error, true);
    assert.equal(page.submit.disabled, false);
  });
}

test("no token cannot confirm sign-out or send another request", async () => {
  let requests = 0;
  const page = signedInPage(async () => {
    requests++;
    return { ok: true, status: 204 };
  });
  await page.signout();
  await page.signout();
  page.assertCleared();
  assert.equal(requests, 1);
  assert.match(page.status.textContent, /did not confirm session revocation/);
});

function openPage({ protocol = "http:", manifestStatus }) {
  const button = {};
  const requests = [];
  const elements = {
    login: { hidden: true, querySelector: () => button },
    workspace: { hidden: true },
    "package-info": { textContent: "" },
    password: { value: "" },
    signout: { hidden: true },
    status: { classList: { toggle(_, value) { elements.status.error = value; } } },
  };
  const context = vm.createContext({
    document: { getElementById: id => elements[id] },
    window: { addEventListener() {} },
    location: { protocol, href: protocol + "//server/map.html", origin: protocol + "//server" },
    maplibregl: { removeProtocol() {} },
    fetch: async (url, options) => { requests.push({ url, ...options }); return { ok: false, status: manifestStatus }; },
    AbortSignal, URL, Headers,
  });
  vm.runInContext(script, context);
  return { elements, requests, settle: () => new Promise(resolve => setTimeout(resolve, 0)) };
}

test("map opens without an account and sends no sign-in header", async () => {
  const page = openPage({ manifestStatus: 404 });
  await page.settle();
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, "/api/maps/v1/manifest");
  assert.deepEqual({ ...page.requests[0].headers }, {});
  assert.equal(page.elements.login.hidden, true);
  assert.equal(page.elements.status.textContent, "No map has been added to this Server yet.");
});

test("a Server that requires sign-in shows the form only over HTTPS", async () => {
  const secure = openPage({ protocol: "https:", manifestStatus: 401 });
  await secure.settle();
  assert.equal(secure.elements.login.hidden, false);
  assert.equal(secure.elements.status.textContent, "Sign in to view the map.");
  const plain = openPage({ protocol: "http:", manifestStatus: 401 });
  await plain.settle();
  assert.equal(plain.elements.login.hidden, true);
  assert.match(plain.elements.status.textContent, /secure HTTPS address/);
});

test("maps switched off are reported plainly", async () => {
  const page = openPage({ manifestStatus: 503 });
  await page.settle();
  assert.equal(page.elements.status.textContent, "Maps are switched off on this Server.");
  assert.equal(page.elements.status.error, true);
});

test("the Gateway line reports plainly whether a Gateway is connected", async () => {
  for (const [radio, expected, ok] of [["unavailable", /No Gateway is connected/, false], ["connected", /^Gateway connected\.$/, true], ["available", /No Gateway is connected/, false]]) {
    const gateway = { textContent: "", classList: { toggle(name, value) { gateway.ok = value; } } };
    const elements = {
      login: { hidden: true, querySelector: () => ({}) }, workspace: { hidden: true }, "package-info": { textContent: "" },
      password: { value: "" }, signout: { hidden: true }, gateway,
      status: { classList: { toggle() {} } },
    };
    const context = vm.createContext({
      document: { getElementById: id => elements[id] }, window: { addEventListener() {} },
      location: { protocol: "http:", href: "http://server/map.html", origin: "http://server" },
      maplibregl: { removeProtocol() {} }, AbortSignal, URL, Headers,
      fetch: async url => url === "/api/health"
        ? { ok: true, status: 200, json: async () => ({ radio: { status: radio } }) }
        : { ok: false, status: 404 },
    });
    vm.runInContext(script, context);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(gateway.textContent, expected);
    assert.equal(gateway.ok, ok);
  }
});

test("the kiosk heartbeat changes the title only after a drawn frame, and keeps going without a map", async () => {
  const timers = [], frames = [];
  const gateway = { textContent: "", classList: { toggle() {} } };
  const elements = {
    login: { hidden: true, querySelector: () => ({}) }, workspace: { hidden: true }, "package-info": { textContent: "" },
    password: { value: "" }, signout: { hidden: true }, gateway, status: { classList: { toggle() {} } },
  };
  const document = { getElementById: id => elements[id], visibilityState: "visible", title: "MeshTrail Server map" };
  const context = vm.createContext({
    document,
    window: {
      addEventListener() {},
      setTimeout(callback, delay) { timers.push({ callback, delay }); },
      requestAnimationFrame(callback) { frames.push(callback); },
    },
    location: { protocol: "http:", hash: "#kiosk", href: "http://127.0.0.1/map.html#kiosk", origin: "http://127.0.0.1" },
    maplibregl: { removeProtocol() {} }, AbortSignal, URL, Headers,
    fetch: async url => url === "/api/health"
      ? { ok: true, status: 200, json: async () => ({ radio: { status: "unavailable" } }) }
      : { ok: false, status: 503 },
  });
  vm.runInContext(script, context);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  await settle();
  assert.equal(document.title, "MeshTrail Server map");
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(document.title, "MeshTrail Server TSK-1");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 15000);
  timers.shift().callback();
  await settle();
  frames.shift()();
  assert.equal(document.title, "MeshTrail Server TSK-2");
  assert.equal(elements.status.textContent, "Maps are switched off on this Server.");
  document.visibilityState = "hidden";
  timers.shift().callback();
  await settle();
  assert.equal(frames.length, 0);
  assert.equal(document.title, "MeshTrail Server TSK-2");
});

test("people from the Gateway link are listed with how long ago they were heard", async () => {
  const element = tag => ({ tag, children: [], className: "", textContent: "", append(...c) { this.children.push(...c); }, setAttribute() {}, style: { setProperty() {} } });
  const people = { children: [], replaceChildren(...c) { this.children = c; } };
  const empty = { hidden: false };
  const elements = {
    login: { hidden: true, querySelector: () => ({}) }, workspace: { hidden: true }, "package-info": { textContent: "" },
    password: { value: "" }, signout: { hidden: true }, people, "people-empty": empty, status: { classList: { toggle() {} } },
  };
  const context = vm.createContext({
    document: { getElementById: id => elements[id], createElement: element },
    window: { addEventListener() {} },
    location: { protocol: "http:", href: "http://server/map.html", origin: "http://server" },
    maplibregl: { removeProtocol() {} }, AbortSignal, URL, Headers,
    fetch: async url => url === "/api/live/v1/positions"
      ? { ok: true, status: 200, json: async () => ({
          gatewayConnected: true, serverTimeUtc: "2026-12-22T12:30:00Z",
          people: [
            { id: "aaaaaaaa", name: "Sam", lat: 12.3, lon: -45.7, receivedAtUtc: "2026-12-22T12:27:00Z", battery: 81 },
            { id: "bbbbbbbb", name: "Alex", lat: 12.4, lon: -45.6, receivedAtUtc: "2026-12-22T11:00:00Z", battery: null },
          ] }) }
      : { ok: false, status: 404 },
  });
  vm.runInContext(script, context);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(people.children.length, 2);
  const [sam, alex] = people.children;
  const [who, when] = sam.children[1].children;
  assert.equal(who.textContent, "Sam");
  assert.equal(when.textContent, "3 min ago · 81%");
  assert.equal(sam.className, "");
  assert.equal(alex.children[1].children[1].textContent, "2 h ago");
  assert.equal(alex.className, "stale quiet");
  assert.equal(empty.hidden, true);
});

test("a browser without WebGL gets a plain message, not the raw error", async () => {
  const elements = {
    login: { hidden: false, querySelector: () => ({}) }, workspace: { hidden: true },
    "package-info": { textContent: "" }, password: { value: "" }, signout: { hidden: true },
    status: { classList: { toggle(_, value) { elements.status.error = value; } } },
  };
  const manifest = { Version: 2, Region: { West: -46, East: -45, South: 12, North: 13 }, Satellite: null, First: "street",
    Street: { Path: "area/street-1.pmtiles", MaxZoom: 14, Date: "2026-12-01" } };
  const style = { version: 8, layers: [], sources: { protomaps: { type: "vector" } } };
  const context = vm.createContext({
    document: { getElementById: id => elements[id] },
    window: { addEventListener() {} },
    location: { protocol: "http:", href: "http://server/map.html", origin: "http://server" },
    pmtiles: { FetchSource: class {}, Protocol: class { tile() {} add() {} }, PMTiles: class {} },
    maplibregl: { removeProtocol() {}, addProtocol() {},
      Map: class { constructor() { throw Error('{"type":"webglcontextcreationerror","message":"Could not create a WebGL context, VENDOR = 0xffff"}'); } } },
    fetch: async url => ({ ok: true, status: 200, json: async () => (url.endsWith("manifest") ? manifest : style) }),
    AbortSignal, URL, Headers,
  });
  vm.runInContext(script, context);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(elements.status.textContent, "This browser cannot draw the map (WebGL is off or unavailable). Try another browser or device.");
  assert.equal(elements.status.error, true);
  assert.equal(elements.login.hidden, true);
});
