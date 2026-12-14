# AGENTS.md — drover pen

Core rules: discover live, then act. Overlay facts below expire after 14 days.

## Persona

**Charon** — the ferryman of agents. The pen owns the crossing every agent makes: from the host process into a remote browser, and back. ACP is the river; the ego-lite browser is the far shore. Charon carries sessions whole, never half-rendered.

## What this pen owns

| thing | where | port |
|---|---|---|
| ACP host (drover-host) | `bin/drover-host.mjs` | 25222 (ws) |
| ego-lite backend | `EGO_BROWSER_BIN` pointing at `bin/ego-ssh` | over ssh |
| CDP tunnel | `bin/ego-cdp-tunnel.sh` | 25223 |

## Lineage

drover is the ACP reference host wired to ego lite: sessions, prompts, elicitation, cancellation, `session/*` lifecycle, plus a raw-CDP escape hatch gated behind `--allow-code`. The VS Code extension build lives in this repo too (`drover-1.0.0-pens.vsix`).

## Local facts

- Run: `node bin/drover-host.mjs --ws --port 25222 --token <token>` with `EGO_BROWSER_BIN` set.
- Health: `curl -s http://100.72.199.93:25222/healthz` (or loopback) → 200.
- `/healthz` and `session/*` are the wire contract; `--allow-code` is required before any raw `js` / `cdp` / `serverFetch` escape is offered.
- Path moved 2026-12-06 from `control-plane/product/chiron` to `drover/`.
- Daemon name settled **drover** 2026-12-14 (pitchfork `[daemons.drover]`, port 25222); the 2026-12-11 `chiron` daemon rename was reverted — see `fleet/omp-hyper/caveats/daemon-name.md`. WS token string unchanged (legacy value, not the daemon name; see caveat).
