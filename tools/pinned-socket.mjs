// The Gateway's end of the secure link, for tests: a WebSocket over TLS 1.2 that trusts one certificate and nothing else,
// sends no server name and checks neither name nor dates, as the boards do. Only what the stand-in Gateway needs.
import { randomBytes, X509Certificate } from "node:crypto";
import tls from "node:tls";

export class PinnedSocket extends EventTarget {
  // certificate: PEM. When the server shows another one, the link closes before anything is sent.
  constructor(url, certificate) {
    super();
    this.readyState = WebSocket.CONNECTING;
    let rest = Buffer.alloc(0), upgraded = false;
    const { hostname, port, pathname, host } = new URL(url), socket = this.socket = tls.connect({ host: hostname, port, rejectUnauthorized: false, maxVersion: "TLSv1.2" });
    socket.on("secureConnect", () => {
      this.protocol = socket.getProtocol();
      if (!certificate || !socket.getPeerX509Certificate().raw.equals(new X509Certificate(certificate).raw)) { this.wrongCertificate = true; socket.destroy(); return; }
      socket.write(`GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`);
    });
    socket.on("data", data => {
      rest = Buffer.concat([rest, data]);
      if (!upgraded) {
        const end = rest.indexOf("\r\n\r\n");
        if (end < 0) return;
        if (!rest.toString("latin1").startsWith("HTTP/1.1 101")) { socket.destroy(); return; }
        rest = rest.subarray(end + 4);
        upgraded = true;
        this.readyState = WebSocket.OPEN;
        this.dispatchEvent(new Event("open"));
      }
      for (;;) {
        if (rest.length < 2) return;
        let length = rest[1] & 127, at = 2;
        if (length === 126) { if (rest.length < 4) return; length = rest.readUInt16BE(2); at = 4; }
        else if (length === 127) { if (rest.length < 10) return; length = Number(rest.readBigUInt64BE(2)); at = 10; }
        if (rest.length < at + length) return;
        const kind = rest[0] & 15, body = rest.subarray(at, at + length);
        rest = rest.subarray(at + length);
        if (kind === 1) this.dispatchEvent(new MessageEvent("message", { data: body.toString("utf8") }));
        else if (kind === 9) this.#frame(10, body);
        else if (kind === 8) { this.#frame(8, body); socket.end(); }
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      const opened = this.readyState !== WebSocket.CONNECTING;
      this.readyState = WebSocket.CLOSED;
      if (!opened) this.dispatchEvent(new Event("error"));
      this.dispatchEvent(new Event("close"));
    });
  }

  #frame(kind, body) {
    const mask = randomBytes(4), length = body.length < 126 ? Buffer.from([128 | body.length]) : Buffer.from([128 | 126, body.length >> 8, body.length & 255]);
    if (this.socket.writable) this.socket.write(Buffer.concat([Buffer.from([128 | kind]), length, mask, body.map((b, i) => b ^ mask[i % 4])]));
  }
  send(text) { this.#frame(1, Buffer.from(text, "utf8")); }
  close() { this.readyState = WebSocket.CLOSING; this.#frame(8, Buffer.from([3, 232])); this.socket.end(); }
}
