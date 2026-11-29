// Minimal JSON-RPC 2.0 codec for newline-delimited and WebSocket framing.
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

export function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function encode(obj) {
  return JSON.stringify(obj) + "\n";
}

export function isRequest(msg) {
  return msg && msg.jsonrpc === "2.0" && msg.method !== undefined && msg.id !== undefined;
}

export function isNotification(msg) {
  return msg && msg.jsonrpc === "2.0" && msg.method !== undefined && msg.id === undefined;
}

export function result(id, value) {
  return { jsonrpc: "2.0", id, result: value ?? null };
}

export function error(id, code, message, data) {
  const e = { jsonrpc: "2.0", id, error: { code, message } };
  if (data !== undefined) e.error.data = data;
  return e;
}