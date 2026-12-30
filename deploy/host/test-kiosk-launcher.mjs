// Runs the real kiosk launcher with stub curl, chromium, logger, sleep and
// pgrep commands. The chromium stub stops the launcher after a set number of
// starts, so each case ends without timers or a display.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const launcher = fileURLToPath(new URL("./files/trail-server-kiosk", import.meta.url)).replaceAll("\\", "/");
const bash = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" });
const skip = bash.stdout?.trim() === "ok" ? false : "bash is not available";
const hasFlock = !skip && spawnSync("bash", ["-c", "command -v flock"]).status === 0;

// Generous limits so a loaded machine cannot change what a case observes.
const RUN_TIMEOUT_MS = 600000;
const STUB_BROWSER_LIFE_LIMIT = 6000; // 0.05 s steps: 300 s

function stub(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

function run({ pageFailures = 0, browserRuns = 1, monitoredRuns = 1, browserExit = 0, browserRunning = false, profileLock = false, frames, offlineProbe = false, ignoreTerm = false, env = {}, wrap } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kiosk-launcher-"));
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  const runtime = path.join(root, "run");
  const state = path.join(root, "state");
  for (const dir of [bin, home, runtime, state]) fs.mkdirSync(dir);
  const profile = path.join(home, ".config", "chromium");
  fs.mkdirSync(profile, { recursive: true });
  if (profileLock) {
    for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
      fs.writeFileSync(path.join(profile, name), "other-host-123");
    }
  }

  const counter = (name) => `n=$(cat "${state}/${name}" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "${state}/${name}"`;
  stub(bin, "curl", [
    counter("curl"),
    `(( n > ${pageFailures} )) || exit 1`,
    offlineProbe ? "(( n != 2 )) || exit 1" : ":",
    "echo 'MeshTrail Server TSK-'",
  ].join("\n"));
  stub(bin, "logger", `shift 3; printf '%s\\n' "$*" >> "${state}/log"`);
  // Model Linux uptime without waiting for real cooldowns. Count completed
  // samples and retry delays, not the cancellable TERM grace timer.
  fs.writeFileSync(path.join(state, "uptime"), "0.00 0.00\n");
  stub(bin, "sleep", [
    `printf '%s\\n' "$1" >> "${state}/sleeps"`,
    frames ? "/bin/sleep 0.1" : ":",
    'if (( $1 != 5 )); then',
    `  read -r now _ < "${state}/uptime"`,
    `  echo "$(( \${now%%.*} + $1 )).00 0.00" > "${state}/uptime"`,
    'fi',
  ].join("\n"));
  if (frames) {
    stub(bin, "xprop", [
      'if [[ "$1" == -root ]]; then echo "_NET_ACTIVE_WINDOW(WINDOW): window id # 0xabc"; exit 0; fi',
      '[[ "$2" == 0xabc ]] || exit 1',
      `pid=$(cat "${state}/owner") || exit 1`,
      counter("samples"),
      `frames=(${frames.join(" ")})`,
      `if (( n > ${frames.length} )); then echo done > "${state}/end"; exit 1; fi`,
      'frame=${frames[n-1]}',
      'if [[ "$frame" == foreign ]]; then pid=0; fi',
      'echo "_NET_WM_PID(CARDINAL) = $pid"',
      'echo "_NET_WM_NAME(UTF8_STRING) = MeshTrail Server TSK-$frame - Chromium"',
    ].join("\n"));
  }
  stub(bin, "pgrep", browserRunning ? "exit 0" : "exit 1");
  stub(bin, "chromium", [
    counter("chromium"),
    `if [[ -e "${profile}/SingletonLock" ]]; then echo locked >> "${state}/starts"; else echo clear >> "${state}/starts"; fi`,
    ...(frames ? [
      '[[ "$1" == --app=http://127.0.0.1/#kiosk ]] || exit 2',
      `if (( n <= ${monitoredRuns} )); then`,
      ignoreTerm ? "trap '' TERM" : `trap 'echo stopped >> "${state}/term"; exit 0' TERM`,
      `echo "$$" > "${state}/owner"`,
      // Stay alive until the launcher stops it or the frames run out, not for a
      // fixed wall-clock time: on a busy machine sampling can take far longer
      // than the 15 s the old cap allowed. The limit only stops a stray child.
      `for ((i=0; i<${STUB_BROWSER_LIFE_LIMIT}; i++)); do [[ ! -e "${state}/end" ]] || break; /bin/sleep 0.05; done`,
      'fi',
    ] : []),
    `if (( n >= ${browserRuns} )); then kill -TERM "$PPID"; fi`,
    `exit ${browserExit}`,
  ].join("\n"));

  const script = wrap ? wrap(launcher, runtime) : `exec bash "${launcher}"`;
  const result = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: home,
      DISPLAY: frames ? ":kiosk-fixture" : "",
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_RUNTIME_DIR: runtime,
      TRAIL_KIOSK_UPTIME_FILE: path.join(state, "uptime"),
      ...env,
    },
  });
  const read = (name) => (fs.existsSync(path.join(state, name)) ? fs.readFileSync(path.join(state, name), "utf8").trim().split("\n") : []);
  const output = {
    status: result.status,
    error: result.error,
    log: read("log"),
    samples: Number(read("samples")[0]),
    term: read("term"),
    sleeps: read("sleeps"),
    starts: read("starts"),
    lockLeft: fs.existsSync(path.join(profile, "SingletonLock")),
  };
  fs.rmSync(root, { recursive: true, force: true });
  return output;
}

test("waits for the page, reports a long wait, then starts Chromium", { skip }, () => {
  const r = run({ pageFailures: 3, env: { TRAIL_KIOSK_PAGE_WAIT_FIRST_REPORT: "0", TRAIL_KIOSK_PAGE_WAIT_REPORT_INTERVAL: "0" } });
  assert.equal(r.error, undefined);
  assert.equal(r.log[0], "Waiting for the local kiosk page.");
  assert.equal(r.log.filter((line) => line.startsWith("Still waiting for the local kiosk page after")).length, 3);
  assert.ok(r.log.includes("Local kiosk page reachable. Starting Chromium."));
  assert.deepEqual(r.starts, ["clear"]);
});

test("does not report a short page wait", { skip }, () => {
  const r = run({ pageFailures: 2 });
  assert.ok(!r.log.some((line) => line.startsWith("Still waiting")));
  assert.deepEqual(r.sleeps, ["2", "2"]);
});

test("removes a stale profile lock before the first start", { skip }, () => {
  const r = run({ profileLock: true });
  assert.deepEqual(r.starts, ["clear"]);
  assert.ok(r.log.includes("Removed stale Chromium profile lock (start)."));
});

test("keeps the profile lock while a Chromium of this user runs", { skip }, () => {
  const r = run({ profileLock: true, browserRunning: true });
  assert.deepEqual(r.starts, ["locked"]);
  assert.ok(r.lockLeft);
  assert.ok(!r.log.some((line) => line.startsWith("Removed stale")));
});

test("backs off and reports repeated quick exits", { skip }, () => {
  const r = run({ browserRuns: 11, browserExit: 21 });
  assert.equal(r.starts.length, 11);
  assert.equal(r.log.filter((line) => line === "Chromium exited with status 21. Retrying.").length, 1);
  assert.ok(r.log.includes("Chromium exited quickly 3 times in a row."));
  assert.ok(r.log.includes("Chromium exited quickly 10 times in a row."));
  // Retry starts at 2, 4 and 14 seconds. The next waits until exactly
  // 602 seconds, when the first restart leaves the rolling window.
  assert.deepEqual(r.sleeps, ["2", "2", "10", "10", "578", "10", "10", "10", "570", "10", "10", "30", "550"]);
  assert.equal(r.log.filter(line => line.includes("restart limit")).length, 3);
});

test("a normal run resets the quick-exit count", { skip }, () => {
  const r = run({ browserRuns: 4, env: { TRAIL_KIOSK_QUICK_EXIT_SECONDS: "0" } });
  assert.deepEqual(r.sleeps, ["2", "2", "2"]);
  assert.ok(!r.log.some((line) => line.startsWith("Chromium exited quickly")));
});

test("a live Chromium with a frozen page restarts only after three missed frames", { skip }, () => {
  const r = run({ browserRuns: 2, frames: [1, 2, 2, 2, 2] });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 5);
  assert.deepEqual(r.term, ["stopped"]);
  assert.equal(r.starts.length, 2);
  assert.ok(r.log.includes("Kiosk heartbeat stale. Restarting the kiosk browser."));
});

test("a blank window waits for Caddy and an unresponsive child has a bounded shutdown", { skip }, () => {
  const r = run({ browserRuns: 2, frames: Array(6).fill("blank"), offlineProbe: true, ignoreTerm: true });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 6);
  assert.ok(r.log.includes("Kiosk heartbeat stale. Waiting for the local kiosk page."));
  assert.equal(r.sleeps.filter(value => value === "5").length, 1);
  assert.ok(r.log.includes("Chromium exited with status 137. Retrying."));
  assert.equal(r.starts.length, 2);
});

test("a persistent mismatch keeps the browser open until restart capacity returns", { skip }, () => {
  // Restarts at 92, 184, 276 seconds. Keep sampling through repeated
  // stale checks, then allow another restart after the first one expires.
  const r = run({ browserRuns: 5, monitoredRuns: 4, frames: Array(24).fill("blank") });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 24);
  assert.equal(r.starts.length, 5);
  assert.equal(r.term.length, 4);
  assert.equal(r.log.filter(line => line.includes("restart limit")).length, 1);
  assert.equal(r.log.filter(line => line.includes("Restarting the kiosk browser")).length, 4);
});

test("a recovered frame or unrelated active window breaks the miss streak", { skip }, () => {
  const r = run({ browserRuns: 1, frames: [1, 1, 1, 2, 2, 2, "foreign", "foreign", "foreign", 3] });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 11);
  assert.deepEqual(r.term, []);
  assert.ok(!r.log.some(line => line.includes("heartbeat stale")));
});

test("a Chromium whose window never becomes active restarts after six samples", { skip }, () => {
  const r = run({ browserRuns: 2, frames: Array(6).fill("foreign") });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 6);
  assert.deepEqual(r.term, ["stopped"]);
  assert.equal(r.starts.length, 2);
  assert.ok(r.log.includes("Kiosk browser window never became active. Restarting the kiosk browser."));
});

test("a window that becomes active within six samples is not restarted", { skip }, () => {
  const r = run({ browserRuns: 1, frames: [...Array(5).fill("foreign"), 1, "foreign", "foreign", "foreign", "foreign", "foreign", "foreign", 2] });
  assert.equal(r.error, undefined);
  assert.equal(r.samples, 14);
  assert.deepEqual(r.term, []);
  assert.ok(!r.log.some(line => line.includes("never became active") || line.includes("heartbeat stale")));
});

test("a never-active window waits for Caddy before restarting", { skip }, () => {
  const r = run({ browserRuns: 1, frames: Array(6).fill("foreign"), offlineProbe: true });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.term, []);
  assert.ok(r.log.includes("Kiosk browser window never became active. Waiting for the local kiosk page."));
});

test("a second launcher in the same session exits", { skip: skip || (!hasFlock && "flock is not available") }, () => {
  const r = run({
    // "; exit $?" stops bash from exec-ing the launcher, which would drop the held lock.
    wrap: (script, runtime) => `exec 9>"${runtime}/trail-server-kiosk.lock"; flock --nonblock 9 || exit 3; bash "${script}"; exit $?`,
  });
  assert.equal(r.status, 0);
  assert.deepEqual(r.log, ["Another kiosk launcher is running. Exiting."]);
  assert.deepEqual(r.starts, []);
});
