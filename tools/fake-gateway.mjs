// A stand-in for the Trail gateway build that can run groups (dev-1), for trying the admin
// screen without a board. It follows Trail docs/firmware/GATEWAY_LINK_COMMANDS.md. Test use
// only: it has no radio, keys or real members. Invite codes it makes are not printed.
//
//   node tools/fake-gateway.mjs <server> [--name <label>] [--group "<name>,<rule>"]... [--member "<name>"]... [--join-after <seconds>] [--hold <seconds>]
//
// --member adds people to the first --group. --join-after lets a made-up person join that long after an invite.
import { createHash, randomBytes } from "node:crypto";
import { PinnedSocket } from "./pinned-socket.mjs";

const GROUPS = 4, MEMBERS = 6, INVITE_SECONDS = 180;
const CHANGING = new Set(["group.create", "group.remove", "group.send", "group.end", "group.forget", "direct.send"]);
const bytes = text => Buffer.byteLength(text, "utf8");
export const memberKey = name => createHash("sha256").update("fake-gateway:" + name).digest("hex");
const newBoot = () => randomBytes(4).toString("hex");

export class FakeGateway {
  // key and certificate: for the secure link, when server is an https address.
  constructor({ server, key = null, certificate = null, name = "Fake gateway", protocol = "dev-1", unsupported = [], positionGroups = false, directMessages = false, joinAfter = 0, log = () => {} }) {
    Object.assign(this, { server, key, certificate, name, protocol, positionGroups, directMessages, joinAfter, log });
    // Private texts, as in the Trail contract (Trail PR #719).
    this.chats = new Map();    // group + member -> { chat, direct, texts, nextIn }
    this.unsupported = new Set(unsupported);
    this.boot = newBoot();
    this.groups = new Map();
    this.recent = new Map();   // results of the last 8 changing commands, lost at a restart
    this.commands = [];        // every command received, for tests
    this.ran = [];             // commands actually carried out
    this.dropResults = 0;      // do the work, but lose this many answers to changing commands
    this.answer = null;        // a test may answer a command itself: return a code
    this.acks = new Set();
    this.waiting = [];
    this.nextNumber = 1;
    this.nextEvent = 1;
  }

  async connect() {
    const url = new URL("/api/gateway/link", this.server);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = this.socket = url.protocol === "wss:" ? new PinnedSocket(url, this.certificate) : new WebSocket(url);
    socket.addEventListener("message", event => this.#receive(JSON.parse(event.data)));
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not open the Gateway link at " + url)), { once: true });
    });
    const welcome = this.#next(m => m.type === "welcome" || m.type === "error");
    this.send({ type: "hello", gateway: this.name, firmware: "fake-gateway", ...(this.key ? { key: this.key } : {}),
      ...(this.protocol === "dev-1" ? { protocol: "dev-1", boot: this.boot } : {}),
      ...(this.positionGroups ? { positionGroups: true } : {}), ...(this.directMessages ? { directMessages: true } : {}) });
    this.welcome = await welcome;
    this.pinger = setInterval(() => this.send({ type: "ping" }), 30000);
    this.pinger.unref?.();
    return this.welcome;
  }

  async disconnect() {
    clearInterval(this.pinger);
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise(resolve => this.socket.addEventListener("close", resolve, { once: true }));
    this.socket.close();
    await closed;
  }

  // The board restarts: groups are kept, remembered results are not.
  async restart() {
    await this.disconnect();
    this.boot = newBoot();
    this.recent.clear();
    return this.connect();
  }

  send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  #next(match) { return new Promise(resolve => this.waiting.push({ match, resolve })); }

  #receive(message) {
    if (message.type === "ack") this.acks.add(message.id);
    this.waiting = this.waiting.filter(w => !w.match(message) || (w.resolve(message), false));
    if (message.type !== "command") return;
    this.commands.push(message);
    let result = this.recent.get(message.id);
    if (!result) {
      const { id, command, type: _type, ...fields } = message;
      const code = this.unsupported.has(command) ? "unsupported" : this.answer?.(message);
      const outcome = code ?? this.#run(command, fields);
      if (!code) this.ran.push(message);
      result = { type: "result", id, ...(typeof outcome === "string" ? { ok: false, code: outcome } : { ok: true, ...outcome }) };
      if (CHANGING.has(command)) {
        this.recent.set(id, result);
        if (this.recent.size > 8) this.recent.delete(this.recent.keys().next().value);
      }
    }
    this.log(`${message.command} -> ${result.ok ? "ok" : result.code}`);
    if (this.dropResults > 0 && CHANGING.has(message.command)) { this.dropResults--; return; }
    this.send(result);
  }

  event(event, group, person) {
    const id = `e-${this.boot}-${this.nextEvent++}`;
    this.send({ type: "event", id, event, group: group.id, version: group.version, ...(person ? { member: person.member, name: person.name } : {}) });
    return id;
  }

  // runBy: someone else's group that this board is only a member of.
  addGroup(name, rule = "optional", people = [], { runBy = null } = {}) {
    const group = { id: (randomBytes(8).readBigUInt64BE() | (1n << 62n)).toString(), name, rule, state: "active", version: 1, invite: null, texts: new Map(),
      admin: !runBy, members: [{ member: memberKey("board " + this.name), name: this.name, role: runBy ? "member" : "admin", self: true }] };
    this.groups.set(group.id, group);
    if (runBy) this.#admit(group, runBy).role = "admin";
    for (const person of people) this.#admit(group, person);
    return group;
  }

  #admit(group, person) {
    const member = { member: memberKey(person), name: person, role: "member", connected: true, heardAt: Date.now() };
    group.members.push(member);
    group.version++;
    return member;
  }

  // Like the real board: no time in it, and the last one again whenever it is called again.
  position(name, lat, lon, more = {}) {
    this.send({ type: "position", id: `p-${this.boot}-${this.nextEvent++}`, member: memberKey(name), name, lat, lon, ...more });
  }

  // With positionGroups: one per group, with its age. gone: the member stopped sharing in that group.
  positionIn(group, name, lat, lon, heardAgo = 0) { this.position(name, lat, lon, { group: group.id, heardAgo }); }
  gone(group, name, heardAgo = 0) {
    this.send({ type: "position_gone", id: `g-${this.boot}-${this.nextEvent++}`, group: group.id, member: memberKey(name), heardAgo });
  }

  // A message heard in a group. again() sends it once more, like a Gateway that missed the ack.
  text(group, person, text) {
    const message = { type: "group_text", id: `t-${group.id}-${this.nextEvent++}`, group: group.id, member: person.member, name: person.name, text };
    this.send(message);
    return message;
  }

  async again(message) {
    this.acks.delete(message.id);
    const acked = this.#next(m => m.type === "ack" && m.id === message.id);
    this.send(message);
    await acked;
  }

  // ---- private texts ----

  chatOf(group, member) {
    const key = group.id + member;
    if (!this.chats.has(key)) this.chats.set(key, { chat: randomBytes(4).toString("hex"), direct: "ready", texts: [], nextIn: 1 });
    return this.chats.get(key);
  }

  // The person joined again, or the two boards had to start over.
  newChat(group, name) { this.chats.delete(group.id + memberKey(name)); return this.chatOf(group, memberKey(name)); }

  // The person writes back. again() sends it once more.
  directText(group, name, text, more = {}) {
    const c = this.chatOf(group, memberKey(name)), number = String(c.nextIn++);
    const message = { type: "direct_text", id: `d-${c.chat}-${number}`, group: group.id, member: memberKey(name), name, chat: c.chat, number, missing: 0, text, ...more };
    this.send(message);
    return message;
  }

  // Their device confirmed a text, or the board gave it up.
  directState(group, name, number, state, reason) {
    const c = this.chatOf(group, memberKey(name));
    Object.assign(c.texts[number - 1], { state, reason });
    this.send({ type: "event", id: `e-${this.boot}-${this.nextEvent++}`, event: "direct.delivery", group: group.id, member: memberKey(name), chat: c.chat, number: String(number), state, ...(reason ? { reason } : {}) });
  }

  #direct(command, group, f) {
    if (!this.directMessages) return "unsupported";
    if (!group.members.some(m => m.member === f.member)) return "not_found";
    const c = this.chatOf(group, f.member), base = { group: group.id, member: f.member };
    if (command === "direct.status") return { ...base, direct: c.direct, chat: c.chat, lastSent: String(c.texts.length), waiting: c.texts.filter(t => t.state === "waiting").length };
    if (command === "direct.send") {
      if (!f.text || bytes(f.text) > 80) return "invalid";
      if (group.state !== "active" || c.direct !== "ready" || f.chat !== c.chat) return "refused";
      if (c.texts.filter(t => t.state === "waiting").length >= 4) return "full";
      c.texts.push({ text: f.text, state: "waiting" });
      return { ...base, chat: c.chat, number: String(c.texts.length) };
    }
    const text = f.chat === c.chat && c.texts[f.number - 1];
    return text ? { ...base, chat: c.chat, number: f.number, state: text.state, ...(text.reason ? { reason: text.reason } : {}) } : "not_found";
  }

  // Someone scanned the invite and confirmed on their phone.
  join(groupId, person) {
    const group = this.groups.get(groupId);
    if (!group || group.state !== "active" || group.members.length >= MEMBERS) return null;
    group.invite = null;
    return this.event("member.joined", group, this.#admit(group, person));
  }

  #run(command, f) {
    if (command === "group.list") return { groups: [...this.groups.values()].map(g => g.state === "left" ? { group: g.id, state: g.state }
      : { group: g.id, name: g.name, rule: g.rule, state: g.state, admin: g.admin, version: g.version, members: g.members.length }) };
    if (command === "group.create") {
      if (!f.name || bytes(f.name) > 47 || !["off", "optional", "required"].includes(f.rule)) return "invalid";
      if (this.groups.size >= GROUPS) return "full";
      const group = this.addGroup(f.name, f.rule);
      return { group: group.id, version: group.version };
    }
    const group = this.groups.get(f.group);
    if (!group) return "not_found";
    const base = { group: group.id };
    if (!group.admin && ["group.invite", "group.remove", "group.send", "group.delivery", "group.end"].includes(command)) return "not_admin";
    if (command.startsWith("direct.")) return group.admin ? this.#direct(command, group, f) : "not_admin";
    switch (command) {
      case "group.roster":
        return { ...base, name: group.name, rule: group.rule, state: group.state, version: group.version,
          members: group.members.map(m => ({ member: m.member, name: m.name, role: m.role,
            ...(m.self ? {} : { connected: m.connected }), ...(m.self || !this.directMessages || !group.admin ? {} : { direct: this.chatOf(group, m.member).direct }),
            ...(m.heardAt ? { heardAgo: Math.floor((Date.now() - m.heardAt) / 1000) } : {}),
            ...(m.signal ? { rssi: m.signal.rssi, snr: m.signal.snr, ...(m.signal.at ? { signalAgo: Math.floor((Date.now() - m.signal.at) / 1000) } : {}) } : {}) })) };
      case "group.invite": {
        if (group.state !== "active") return "refused";
        if (group.members.length >= MEMBERS) return "full";
        if (!group.invite || group.invite.until <= Date.now()) {
          group.invite = { code: "MESHTRAIL-INVITE-1:" + randomBytes(287).toString("base64url"), until: Date.now() + INVITE_SECONDS * 1000 };
          if (this.joinAfter) setTimeout(() => this.join(group.id, "Guest " + group.members.length), this.joinAfter * 1000).unref?.();
        }
        return { ...base, code: group.invite.code, expiresIn: Math.floor((group.invite.until - Date.now()) / 1000) };
      }
      case "group.remove": {
        if (group.state !== "active" || f.member === group.members[0].member) return "refused";
        const at = group.members.findIndex(m => m.member === f.member);
        if (at > 0) {
          const [gone] = group.members.splice(at, 1);
          group.version++;
          this.event("member.left", group, gone);
        }
        return { ...base, version: group.version };
      }
      case "group.send": {
        if (!f.text || bytes(f.text) > 80) return "invalid";
        if (group.state !== "active") return "refused";
        const others = group.members.filter(m => m.role !== "admin"), number = String(this.nextNumber++);
        const sentTo = others.filter(m => m.connected).length;
        group.texts.set(number, { delivered: 0, total: others.length, failed: 0, noPair: others.length - sentTo });
        return { ...base, number, sentTo, noPair: others.length - sentTo };
      }
      case "group.delivery": {
        const text = f.number === "0" ? group.ending : group.texts.get(f.number);
        if (!text) return "not_found";
        const answer = { ...base, number: f.number, ...text };
        // Each time it is asked, one more board has confirmed.
        if (text.delivered + text.noPair + text.failed < text.total) text.delivered++;
        return answer;
      }
      case "group.end":
        if (group.state === "active") {
          group.state = "ended";
          group.version++;
          group.ending = { delivered: 0, total: group.members.length - 1, failed: 0, noPair: group.members.filter(m => m.connected === false).length };
          this.event("group.ended", group);
        }
        return { ...base, version: group.version };
      case "group.forget":
        if (group.state === "active") return "refused";
        this.groups.delete(group.id);
        return base;
      default: return "unsupported";
    }
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"))) {
  const [server, ...args] = process.argv.slice(2);
  if (!server || server.startsWith("--")) {
    console.error('Usage: node tools/fake-gateway.mjs <server> [--name <label>] [--group "<name>,<rule>"]... [--member "<name>"]... [--join-after <seconds>] [--hold <seconds>]');
    process.exit(2);
  }
  const options = { server, log: line => console.log(line) }, groups = [], members = [];
  let hold = 3600;
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === "--name") options.name = value;
    else if (args[i] === "--group") groups.push(value.split(","));
    else if (args[i] === "--member") members.push(value);
    else if (args[i] === "--join-after") options.joinAfter = Number(value);
    else if (args[i] === "--hold") hold = Number(value);
    else { console.error("Unknown option " + args[i]); process.exit(2); }
  }
  const gateway = new FakeGateway(options);
  groups.forEach(([name, rule = "optional"], i) => gateway.addGroup(name, rule, i === 0 ? members : []));
  const welcome = await gateway.connect();
  console.log(`Connected as ${gateway.name}, protocol ${welcome.protocol}`);
  await new Promise(resolve => setTimeout(resolve, hold * 1000));
  await gateway.disconnect();
}
