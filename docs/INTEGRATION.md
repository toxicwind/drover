# Integration

drover speaks **ACP** natively. Any ACP client connects over stdio or WebSocket.

## Kilo (MCP-only)
Register the edge as a local MCP server in `kilo.jsonc`:

```jsonc
{ "mcp": { "drover": {
  "type": "local",
  "command": ["node", "src/host/edge-mcp.mjs"],
  "environment": { "DROVER_HOST_BIN": "/abs/bin/drover-host.mjs", "EGO_BROWSER_BIN": "/abs/ego-browser" }
}}}
```

Tools: `acp_run_task`, `acp_start_session`, `acp_prompt`, `acp_list_sessions`, `acp_resume`, `acp_resolve_permission`.

## VS Code / ACP clients
Point the client at `node bin/drover-host.mjs --stdio` (or `ws://host:25222` with `Authorization: Bearer <token>`).

## Custom agents
Send JSON-RPC over the transport. Minimal flow: `initialize` → `session/new` → `session/prompt` (repeat) → `session/close`.