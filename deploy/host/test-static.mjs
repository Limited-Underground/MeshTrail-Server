import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const checksum = "65273beed27b2df543b68b65630ba525cfbad8df2b12035732b2dff87d6664e7";

const requiredFiles = [
  "deploy/host/README.md",
  "deploy/host/profile.env.example",
  "deploy/host/install-host.sh",
  "deploy/host/verify-host.sh",
  "deploy/host/New-TrailServerHyperVVm.ps1",
  "deploy/host/files/Caddyfile",
  "deploy/host/files/index.html",
  "deploy/host/files/trail-server-kiosk",
  "deploy/host/files/trail-server-kiosk-capture",
  "deploy/host/files/openbox-autostart",
  "deploy/host/files/50-trail-server.conf.template",
  "deploy/host/files/nftables.conf.template",
];

for (const file of requiredFiles) {
  assert.ok(fs.existsSync(path.join(root, file)), `missing ${file}`);
}

const guide = read("deploy/host/README.md");
const install = read("deploy/host/install-host.sh");
const verify = read("deploy/host/verify-host.sh");
const firewall = read("deploy/host/files/nftables.conf.template");
const placeholder = read("deploy/host/files/index.html");
const hyperV = read("deploy/host/New-TrailServerHyperVVm.ps1");

for (const content of [guide, install, verify]) {
  assert.ok(content.includes("debian-13.6.0-amd64-netinst.iso"), "missing frozen ISO identity");
  assert.ok(content.includes(checksum), "missing frozen ISO checksum");
}

for (const script of [install, verify]) {
  assert.ok(script.startsWith("#!/usr/bin/env bash\nset -Eeuo pipefail"), "shell script is not fail-closed");
}

for (const packageName of ["caddy", "chromium", "docker-compose", "docker.io", "lightdm", "nftables", "openbox", "openssh-server", "x11-utils", "xserver-xorg"]) {
  assert.ok(install.includes(packageName), `provisioner missing ${packageName}`);
  assert.ok(verify.includes(packageName), `verifier missing ${packageName}`);
}

assert.ok(firewall.includes("policy drop"), "firewall must default deny inbound traffic");
assert.ok(firewall.includes("__TRAIL_LAN_CIDR__"), "firewall must require the site LAN CIDR");
assert.match(firewall, /tcp dport \{ 22, 80, 443, 8443 \}/, "firewall must limit the LAN TCP surface");
assert.ok(!firewall.match(/tcp dport.*\b(5432|3000|5000|8080)\b/), "firewall exposes an unaccepted TCP port");

assert.ok(placeholder.includes("This is not an operational Trail Server"), "placeholder must reject an operational claim");
assert.ok(placeholder.includes('fetch("/api/health"'), "development console must query the same-origin API health route");
assert.ok(placeholder.includes('if (window.location.hash !== "#console") window.location.replace(window.location.hash === "#kiosk" ? "/map.html#kiosk" : "/map.html");'), "the front page must send browsers and the kiosk to the map while #console keeps the console");
assert.ok(read("server/TrailServer.Api/wwwroot/map.js").includes("'MeshTrail Server TSK-' + ++kioskFrames"), "the map page must keep the kiosk launcher's title heartbeat");
assert.ok(placeholder.indexOf('window.location.replace(') < placeholder.indexOf("<body"), "the map redirect must run before the console renders");
assert.ok(read("server/TrailServer.Api/wwwroot/map.html").includes('href="/#console"'), "the map page must link back to the server console");
assert.ok(placeholder.includes("TEST MODE · NOT OPERATIONAL"), "development console must show its non-operational boundary");
assert.ok(placeholder.includes("API unavailable"), "development console must expose an unavailable failure state");
assert.ok(placeholder.includes("Malformed health response"), "development console must reject malformed health data");
assert.ok(placeholder.includes("Health request timed out"), "development console must bound the health request");
assert.ok(placeholder.includes("Stored on this server. Not transmitted to Trail devices."), "operator notes must state their local-only boundary");
assert.ok(placeholder.includes('fetch("/api/admin/v1/operator-notes"'), "development console must submit notes through the versioned same-origin API");
assert.ok(placeholder.includes("Authorization: `Bearer ${adminToken}`"), "development console must authenticate administrator requests");
assert.ok(placeholder.includes("let adminToken = null"), "administrator token must default absent in page memory");
assert.ok(!placeholder.includes("localStorage") && !placeholder.includes("sessionStorage"), "development console must not persist the administrator token in browser storage");
assert.ok(placeholder.includes("does not protect credentials from network interception"), "HTTP console must disclose its credential-confidentiality limit");
assert.ok(placeholder.includes('"X-Trail-Prototype-Request": "1"'), "operator note writes must include the non-simple prototype header");
assert.ok(placeholder.includes("function createIdempotencyKey()"), "development console must define an HTTP-compatible idempotency-key generator");
assert.ok(placeholder.includes("crypto.getRandomValues(bytes)"), "idempotency keys must use browser cryptographic randomness on the HTTP development origin");
assert.ok(placeholder.includes("bytes[6] = (bytes[6] & 0x0f) | 0x40"), "idempotency keys must set the UUID-v4 version bits");
assert.ok(placeholder.includes("bytes[8] = (bytes[8] & 0x3f) | 0x80"), "idempotency keys must set the UUID variant bits");
assert.ok(!placeholder.includes("crypto.randomUUID()"), "development console must not rely on the secure-context-only randomUUID API");
assert.ok(placeholder.includes("pendingIdempotencyKey ||= createIdempotencyKey()"), "ambiguous note retries must retain one idempotency key");
assert.ok(placeholder.includes("The note was not sent."), "idempotency-key generation failures must be visible and distinguishable from ambiguous requests");
assert.ok(placeholder.includes("The result is uncertain. Use Store note again to retry safely with the same key."), "UI must explain safe ambiguous retry behavior");
assert.ok(placeholder.includes("textContent = typeof note.summary"), "stored note summaries must render as text");
assert.ok(!placeholder.includes("innerHTML"), "development console must never inject note HTML");
assert.ok(!placeholder.match(/192\.168\.\d{1,3}\.\d{1,3}/), "development console must not hard-code a private host address");
assert.ok(hyperV.includes("SupportsShouldProcess"), "Hyper-V helper must support WhatIf and confirmation");
assert.ok(hyperV.includes("-Generation 2"), "Hyper-V helper must use Generation 2");
assert.ok(hyperV.includes("MicrosoftUEFICertificateAuthority"), "Hyper-V helper must use the Linux Secure Boot template");

const updater = read("deploy/host/update-release.sh");
const packager = read("tools/New-HostUpdatePackage.ps1");
assert.ok(updater.startsWith("#!/usr/bin/env bash\nset -Eeuo pipefail"), "host updater is not fail-closed");
assert.ok(!updater.includes("\r"), "host updater must keep Unix line endings");
assert.ok(updater.includes("sha256sum --check --strict SHA256SUMS"), "host updater must check the package first");
assert.ok(updater.includes('running_backup="${running}/deploy/app/backup-database.sh"'), "pre-update backup must use the running release's script");
assert.ok(updater.includes("com.docker.compose.project.working_dir"), "host updater must find the running release from the API container");
assert.ok(updater.includes("select_app_profile /etc/trail-server/host-profile.env /etc/caddy/Caddyfile"), "host updater must check the live profile before the backup");
assert.ok(updater.includes("$'\\r'"), "host updater must refuse an archive with Windows line endings");
assert.ok(updater.includes("--filter label=com.docker.compose.service=trail-server-api"), "after a power cut the service can have a temporary name");
assert.ok(updater.indexOf('undo_notes > "${HOSTBACKUP}/undo-${COMMIT}.txt"') < updater.indexOf("./deploy/app/install-app.sh)"), "the steps to undo are kept before the application changes");
const steps = ["not the usual one", 'bash "${running_backup}"', '(cd -- "${RELEASE}" && ./deploy/app/install-app.sh)', "nft --check --file /etc/nftables.conf.new", "nft --file /etc/nftables.conf\n"].map(step => updater.indexOf(step));
assert.ok(steps.every((at, i) => at > (steps[i - 1] ?? 0)), "the firewall file is looked at first, the backup runs before the install, and the new firewall file is checked before it is used");
assert.ok(updater.indexOf("verify-host.sh") < updater.indexOf("systemctl reboot"), "reboot only after the host verifier");
assert.ok(packager.includes("-c core.autocrlf=false -c core.eol=lf archive"), "package archive must be built with Unix line endings");
assert.ok(!packager.match(/192\.168\.\d{1,3}\.\d{1,3}/), "package builder must not hard-code a private host address");

console.log(`Host static profile checks passed (${requiredFiles.length} files).`);
