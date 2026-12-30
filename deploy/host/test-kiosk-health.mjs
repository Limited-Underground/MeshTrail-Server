import assert from "node:assert/strict";
import fs from "node:fs";
import { setImmediate as settle } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";

const page = fs.readFileSync(new URL("./files/index.html", import.meta.url), "utf8");
const [, script] = page.match(/<script>([\s\S]+?)<\/script>/);
const health = {
  service: "MeshTrail Server", instance: "fixture", status: "host-ready", operational: false,
  database: { status: "ready", schemaVersion: 1, startupCount: 1, reason: "" },
  radio: { status: "unknown", reason: "fixture" },
};
const available = { ok: true, json: async () => health };
const unavailable = { ok: false, status: 502 };

function startPage(responses, url = "http://127.0.0.1/") {
  const document = { querySelector: selector => get(selector), createElement: () => ({}), visibilityState: "visible" };
  const frames = [];
  const elements = new Map();
  const statusText = { textContent: "" };
  const timers = new Map();
  let sequence = 0;
  let requests = 0;
  let refresh;
  const get = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        addEventListener(type, listener) {
          if (selector === "#refresh" && type === "click") refresh = listener;
        },
        querySelector: () => statusText,
        getClientRects: () => [{}],
        append(child) { this.firstElementChild = child; },
        replaceChildren() { this.firstElementChild = null; },
      });
    }
    return elements.get(selector);
  };

  vm.runInNewContext(script, {
    AbortController,
    document,
    window: {
      location: new URL(url),
      requestAnimationFrame(callback) { frames.push(callback); },
      setTimeout(callback, delay) {
        const id = ++sequence;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimeout(id) { timers.delete(id); },
    },
    async fetch(url, options) {
      assert.equal(url, "/api/health");
      assert.equal(options.cache, "no-store");
      const result = responses[requests++];
      return typeof result === "function" ? result(options.signal) : result;
    },
  });

  return {
    get status() { return statusText.textContent; },
    get requests() { return requests; },
    get pendingTimers() { return timers.size; },
    get checking() { return get("#refresh").disabled; },
    async click() { await refresh(); },
    get title() { return document.title; },
    render() { frames.shift()(); },
    async fireNextTimer(expectedDelay = 5000) {
      assert.equal(timers.size, 1, "expected a single pending timer");
      const [[id, { callback, delay }]] = timers;
      assert.equal(delay, expectedDelay);
      timers.delete(id);
      await callback();
      await settle();
    },
  };
}

test("kiosk monitors after success, renders outages and recovers without reloading", async () => {
  const kiosk = startPage([available, unavailable, available], "http://127.0.0.1/#kiosk");
  await settle();
  assert.equal(kiosk.title, undefined, "a response alone is not a rendered check");
  kiosk.render();
  assert.equal(kiosk.title, "MeshTrail Server TSK-1");
  await kiosk.fireNextTimer(15000);
  assert.equal(kiosk.status, "API unavailable");
  kiosk.render();
  assert.equal(kiosk.title, "MeshTrail Server TSK-2");
  await kiosk.fireNextTimer(15000);
  assert.equal(kiosk.status, "Live API connected");
  kiosk.render();
  assert.equal(kiosk.title, "MeshTrail Server TSK-3");
  assert.equal(kiosk.pendingTimers, 1);
});

test("kiosk switches to one slow check after startup retries and bounds a hung request", async () => {
  const pending = signal => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const kiosk = startPage([...Array(6).fill(unavailable), pending, available], "http://127.0.0.1/#kiosk");
  await settle();
  for (let i = 0; i < 5; i++) await kiosk.fireNextTimer();
  assert.equal(kiosk.requests, 6);
  const checking = kiosk.fireNextTimer(15000);
  await kiosk.click();
  assert.equal(kiosk.requests, 7);
  await kiosk.fireNextTimer();
  await checking;
  assert.equal(kiosk.status, "API unavailable");
  await kiosk.click();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.pendingTimers, 1);
});

test("kiosk behavior depends only on the exact fragment", async () => {
  const url = "https://console.example:8443/status?mode=wall";
  const kiosk = startPage([available], url + "#kiosk");
  await settle();
  assert.equal(kiosk.pendingTimers, 1);
  kiosk.render();
  assert.equal(kiosk.title, "MeshTrail Server TSK-1");

  for (const hash of ["", "#Kiosk", "#kiosk-extra"]) {
    const tab = startPage([available], url + hash);
    await settle();
    assert.equal(tab.pendingTimers, 0);
    assert.equal(tab.title, undefined);
  }
});

test("ready API renders once without a poll", async () => {
  const kiosk = startPage([available]);
  await settle();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.requests, 1);
  assert.equal(kiosk.pendingTimers, 0);
});

test("a late API recovers on the kiosk without a click", async () => {
  const kiosk = startPage([unavailable, available]);
  await settle();
  assert.equal(kiosk.status, "API unavailable");
  await kiosk.fireNextTimer();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.requests, 2);
  assert.equal(kiosk.pendingTimers, 0);
});

test("manual refresh replaces a pending retry and uses the same budget", async () => {
  const kiosk = startPage([unavailable, unavailable, available]);
  await settle();
  await kiosk.click();
  assert.equal(kiosk.requests, 2);
  assert.equal(kiosk.status, "API unavailable");
  await kiosk.fireNextTimer();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.pendingTimers, 0);
});

test("six failed startup attempts leave the manual check available", async () => {
  const kiosk = startPage([...Array(6).fill(unavailable), available]);
  await settle();
  for (let index = 0; index < 5; index++) await kiosk.fireNextTimer();
  assert.equal(kiosk.requests, 6);
  assert.equal(kiosk.status, "API unavailable");
  assert.equal(kiosk.pendingTimers, 0);
  assert.equal(kiosk.checking, false);
  await kiosk.click();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.pendingTimers, 0);
});

test("timeout and invalid response stay unavailable and remain retryable", async () => {
  const kiosk = startPage([
    (signal) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
    { ok: true, json: async () => ({ status: "host-ready" }) },
    available,
  ]);
  await kiosk.click();
  assert.equal(kiosk.requests, 1, "manual check must not overlap startup");
  await kiosk.fireNextTimer();
  assert.equal(kiosk.status, "API unavailable");
  await kiosk.fireNextTimer();
  assert.equal(kiosk.status, "API unavailable");
  await kiosk.fireNextTimer();
  assert.equal(kiosk.status, "Live API connected");
  assert.equal(kiosk.requests, 3);
});
