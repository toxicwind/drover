# Plan: fold drover into rig (rig-acp) + mimetite brain

## Goal
Make the always-on agent host = **rig**, fronting **mimetite** (brain) and **ego** (hands),
speaking **ACP** so any client (Kilo TUI/CLI, VS Code, Zed) drives it. drover's real value
(ACP host + ego backend + edge) moves into a `rig-acp` crate; its LLM-routing layer dies.

## Target
```
Client (Kilo TUI/CLI, VS Code) ──ACP──▶ rig (always-on)
                                          ├─ LLM: OpenAI driver → mimetite :25193 (brain)
                                          └─ ego backend (from drover)          (hands)
```

## Full drover inventory → fate
- MOVE → rig-acp: host/{acp-host,backends,jsonrpc,store,server}.mjs + bin/drover-host.mjs + host/edge-mcp.mjs + test/{host-acp,conformance}.
- KEEP/repoint to rig: VS Code extension (extension.ts, extension/acp-client.ts, package.json, sidecar EAP, images, vsix).
- KEEP separate: DelendAI (delendai.config.json, .delendai/, .claude|.codex|.github/agents, docs/delendai).
- DROP: providers/, router/ (HerdRouter), models/, experts/, util/, acp/index.ts (fake bridge), index.ts, host/{ws,obs}.mjs, sidecar (rig Gemini driver).

## Work items (ordered, each independently verifiable)
1. **session/list surfaces ego** — add `EgoBackend.listSurface()` (taskSpaces+tabs) and merge into `acp-host.mjs` `session/list`. Verify: list returns sessions + taskSpaces + tabs.
2. **mimetite brain** — add `MimetiteProvider` (:25193/v1, key from env/file) + CATALOG entries + prepend in createDroverCore. Verify: a real /chat/completions through mimetite.
3. **sync to snackyslaptop** — scp changed host files to the flat remote drover-host dir; respawn host per MCP connection.
4. **rig-acp crate** — port host/{acp-host,backends,jsonrpc,store,server}.mjs to Rust crate `rig-acp` (ego backend + ACP dispatch + session store). Keep edge-mcp as MCP bridge.
5. **rig config → mimetite** — `[default_model] provider="mimetite"`, `[provider_urls] mimetite="...:25193/v1"`, `[provider_api_keys] mimetite="MIMETITE_API_KEY"`.
6. **repoint extension** — AcpClient/extension point at rig (not drover-host).
7. **verify end-to-end** — Kilo (ACP client) → rig → mimetite + ego; session/list shows ego surface.

## Constraints
- Local tree is truth; READMEs generated; GitHub = frozen archive.
- Preserve camelCase; no shape enforcement.
- Each slice verified before next.