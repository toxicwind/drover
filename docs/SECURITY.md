# Security model

- **Transports:** stdio (inherits caller identity) and WebSocket. WS binds loopback by default; expose on tailnet only with `--token` (bearer) + tailnet ACL. Auth is checked **before** the 101 handshake.
- **Prompt = code:** ACP `session/prompt` executes in the backend (ego `globalThis.ego`). Raw-code actions (`js`, `cdp`, `serverFetch`, `browserFetch`) are **denied** unless `--allow-code` is set and the client is trusted. Default is structured actions only.
- **Limits:** `--max-prompt` chars, `--prompt-timeout` ms, per-session serialization, single-writer SQLite (WAL).
- **Secrets:** token from env/file, never in URLs or logs; `EGO_*`/cookies redacted from logs.
- **Backend isolation:** the proprietary runner is flag-gated and off by default; absent repo → clear error.