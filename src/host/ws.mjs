// Minimal RFC6455 WebSocket server (text frames, ping/pong, close). No deps.
import { createHash } from "node:crypto";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
function acceptKey(key) { return createHash("sha1").update(key + GUID).digest("base64"); }
function encodeFrame(text) {
  const payload = Buffer.from(text, "utf8"); const len = payload.length; let header;
  if (len < 126) header = Buffer.from([0x81, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}
function parseFrames(buf) {
  const frames = []; let offset = 0;
  while (offset + 2 <= buf.length) {
    const b0 = buf[offset], b1 = buf[offset + 1]; const opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, p = offset + 2;
    if (len === 126) { if (p + 2 > buf.length) break; len = buf.readUInt16BE(p); p += 2; }
    else if (len === 127) { if (p + 8 > buf.length) break; len = Number(buf.readBigUInt64BE(p)); p += 8; }
    let mask; if (masked) { if (p + 4 > buf.length) break; mask = buf.subarray(p, p + 4); p += 4; }
    if (p + len > buf.length) break; let payload = buf.subarray(p, p + len);
    if (masked) { const out = Buffer.alloc(len); for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i % 4]; payload = out; }
    frames.push({ opcode, payload }); offset = p + len;
  }
  return { frames, rest: buf.subarray(offset) };
}
export function attachWebSocket(server, onConnection, verify, onNonWsUpgrade) {
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    const isWs = (req.headers.upgrade || "").toLowerCase() === "websocket";
    if (!isWs || !key) {
      // Non-WebSocket upgrades (e.g. h2c from browser/curl-impersonate probes)
      // land here instead of the request handler; answer them, don't destroy.
      if (onNonWsUpgrade) { try { onNonWsUpgrade(req, socket); } catch { socket.destroy(); } }
      else socket.destroy();
      return;
    }
    if (verify && !verify(req)) { socket.destroy(); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acceptKey(key) + "\r\n\r\n");
    let buf = Buffer.alloc(0);
    const conn = { req, socket, send(text) { if (socket.writable) socket.write(encodeFrame(text)); }, close() { try { socket.write(Buffer.from([0x88, 0x00])); } catch {} socket.end(); } };
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]); const { frames, rest } = parseFrames(buf); buf = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) { conn.close(); return; }
        if (f.opcode === 0x9) { socket.write(Buffer.concat([Buffer.from([0x8a, f.payload.length]), f.payload])); continue; }
        if (f.opcode === 0x1) onConnection(conn, f.payload.toString("utf8"));
      }
    });
    socket.on("error", () => {});
    onConnection(conn, null);
  });
}