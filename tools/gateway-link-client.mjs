// Test client for the development Gateway link (docs/contracts/gateway-link-dev.md).
// It stands in for a Trail gateway build so the server side can be tried without a
// board. Test use only: it sends the positions, texts and heard devices you give it, nothing else.
//
//   node tools/gateway-link-client.mjs <server> [--name <label>] [--position "<name>,<lat>,<lon>[,<rssi>[,<snr>]]"]... [--text "<name>,<text>"]... [--heard "<node>,<rssi>[,<snr>[,<name>]]"]... [--hold <seconds>]
//
// Example: node tools/gateway-link-client.mjs http://127.0.0.1:5199 --position "Bench A,12.30,-45.70" --hold 30
import { createHash } from "node:crypto";

// A stable test radio node id (8 hex) from the name, so a named heard device matches its position.
export function nodeId(name) {
  return createHash("sha256").update("gateway-link-client-node:" + name).digest("hex").slice(0, 8);
}

export function memberId(name) {
  // A stable 32-byte test member id from the name (real ids come from Trail keys).
  return createHash("sha256").update("gateway-link-client:" + name).digest("hex");
}

export async function runClient({ server, name = "PC test client", positions = [], texts = [], heard = [], holdSeconds = 0, log = console.log }) {
  const url = new URL("/api/gateway/link", server);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  const replies = [];
  let waiting = null;
  socket.addEventListener("message", event => {
    const reply = JSON.parse(event.data);
    replies.push(reply);
    log("<- " + event.data);
    if (waiting) { const w = waiting; waiting = null; w(reply); }
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not open the Gateway link at " + url)), { once: true });
  });
  const send = message => new Promise(resolve => {
    waiting = resolve;
    const text = JSON.stringify(message);
    log("-> " + text);
    socket.send(text);
  });
  await send({ type: "hello", gateway: name, firmware: "gateway-link-client" });
  let n = 0;
  for (const p of positions) {
    const signal = Number.isFinite(p.rssi) ? { node: nodeId(p.name), rssi: p.rssi, ...(Number.isFinite(p.snr) ? { snr: p.snr } : {}) } : {};
    await send({ type: "position", id: `p-${Date.now()}-${++n}`, member: memberId(p.name), name: p.name, lat: p.lat, lon: p.lon, heardAt: new Date().toISOString(), ...signal });
  }
  for (const t of texts) {
    await send({ type: "group_text", id: `t-${Date.now()}-${++n}`, group: "1", member: memberId(t.name), name: t.name, text: t.text });
  }
  for (const h of heard) {
    const named = h.name ? { member: memberId(h.name), name: h.name } : {};
    await send({ type: "heard", id: `h-${Date.now()}-${++n}`, node: h.node, rssi: h.rssi, ...(Number.isFinite(h.snr) ? { snr: h.snr } : {}), heardAt: new Date().toISOString(), ...named });
  }
  // Ping while holding: the server closes a link that stays silent for 90 seconds.
  const holdUntil = Date.now() + holdSeconds * 1000;
  while (Date.now() < holdUntil) {
    await new Promise(resolve => setTimeout(resolve, Math.min(30000, holdUntil - Date.now())));
    if (Date.now() < holdUntil && socket.readyState === WebSocket.OPEN) await send({ type: "ping" });
  }
  socket.close();
  return replies;
}

if (import.meta.url === `file://${process.argv[1].replaceAll("\\", "/")}` || import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"))) {
  const args = process.argv.slice(2);
  if (!args[0] || args[0].startsWith("--")) {
    console.error('Usage: node tools/gateway-link-client.mjs <server> [--name <label>] [--position "<name>,<lat>,<lon>[,<rssi>[,<snr>]]"]... [--text "<name>,<text>"]... [--heard "<node>,<rssi>[,<snr>[,<name>]]"]... [--hold <seconds>]');
    process.exit(2);
  }
  const options = { server: args[0], positions: [], texts: [], heard: [] };
  for (let i = 1; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === "--name") options.name = value;
    else if (args[i] === "--hold") options.holdSeconds = Number(value);
    else if (args[i] === "--position") {
      const [name, lat, lon, rssi, snr] = value.split(",");
      options.positions.push({ name, lat: Number(lat), lon: Number(lon), rssi: rssi === undefined ? NaN : Number(rssi), snr: snr === undefined ? NaN : Number(snr) });
    } else if (args[i] === "--text") {
      const comma = value.indexOf(",");
      options.texts.push({ name: value.slice(0, comma), text: value.slice(comma + 1) });
    } else if (args[i] === "--heard") {
      const [node, rssi, snr, ...rest] = value.split(",");
      const name = rest.join(",");
      options.heard.push({ node: /^[0-9a-f]{8}$/.test(node) ? node : nodeId(node), rssi: Number(rssi), snr: snr === undefined || snr === "" ? NaN : Number(snr), name: name || undefined });
    } else { console.error("Unknown option " + args[i]); process.exit(2); }
  }
  const replies = await runClient(options);
  const failed = replies.filter(r => r.type === "error");
  process.exit(failed.length ? 1 : 0);
}
