# drover

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/toxicwind/drover/ci.yml?style=for-the-badge&label=CI)](https://github.com/toxicwind/drover/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)
[![Stars](https://img.shields.io/github/stars/toxicwind/drover?style=for-the-badge)](https://github.com/toxicwind/drover)
[![Issues](https://img.shields.io/github/issues/toxicwind/drover?style=for-the-badge)](https://github.com/toxicwind/drover/issues)

**The Agent Client Protocol (ACP) reference host — one always-on router for every agent, with ego lite as a first-class backend.**

</div>

---

## Demo

```
$ node bin/drover-host.mjs --stdio
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"acp":true}}}}
{"jsonrpc":"2.0","id":2,"result":{"sessionId":"sess-..."}}
{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}
```

> Record a GIF/asciinema into `docs/demo.gif` and it renders here.

## Why

MCP is a tool catalog; **ACP is a full agent session protocol** (sessions, prompts,
permissions, elicitation, cancellation) and can tunnel MCP inside it. drover is the
reference **ACP host**: clients (Kilo, VS Code, Codex/Claude ACP, custom agents)
connect once; drover routes to backends. ego lite is one backend — with the **full**
`globalThis.ego` surface (documented + hidden helpers), not the skill subset.

## Features

- **Real ACP v1 + extended** — `session/new|prompt|resume|list|close|fork|load|set_mode|set_title|status|unarchive`, `tool_call/cancel`, `terminal/*`, server→client `session/request_permission` + `elicitation/*`.
- **Full ego backend** — profiles, task spaces, tabs, scoped snapshots, 60 `helpers`, gestures, `deleteSpaces`, `markTaskSpaceError`, `siteSkills`/`learn`, raw CDP (gated).
- **Transports** — stdio and WebSocket (tailnet) with bearer-token auth + `/healthz`.
- **Durable** — SQLite (WAL) sessions + append-only journal, resumable across restarts.
- **Safe by default** — structured actions only; raw `js`/`cdp`/`serverFetch` need `--allow-code`.
- **Kilo edge** — thin ACP→MCP adapter for MCP-only clients.

## Quickstart

Requires **Node 22+** and (for the ego backend) the ego lite app running.

```bash
npm install
export EGO_BROWSER_BIN=/path/to/ego-browser
node bin/drover-host.mjs --stdio            # stdio (one client)
node bin/drover-host.mjs --ws --port 25222 --token $DROVER_TOKEN
node src/host/edge-mcp.mjs                  # Kilo MCP edge
```

## ACP methods

`initialize`, `session/new`, `session/prompt`, `session/resume`, `session/list`,
`session/close`, `session/set_config_option`, `session/fork|load|options|set_mode|set_title|status|unarchive`,
`tool_call/cancel`, `terminal/create|output|wait|kill|release|cancel`,
`session/request_permission`, `elicitation/create|complete`.

## Security

Loopback bind by default; tailnet exposure requires a bearer token. Prompts run as
code in the backend, so raw-code actions are denied unless `--allow-code` is set and
the client is trusted. See [docs/SECURITY.md](docs/SECURITY.md).

## Roadmap

- [x] ACP v1 host (stdio + WS) with durable sessions
- [x] Full ego backend (documented + hidden surface)
- [x] Kilo MCP edge
- [x] Conformance suite
- [ ] Cutting-edge VS Code ACP client
- [ ] Extended ACP methods on by default
- [ ] Published core repo + private backend repo

## Docs

- [docs/INTEGRATION.md](docs/INTEGRATION.md) — wire Kilo/VS Code/custom agents
- [docs/SECURITY.md](docs/SECURITY.md) — trust + auth model
- [docs/CONFORMANCE.md](docs/CONFORMANCE.md) — spec matrix
- [examples/](examples/) — runnable scripts

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

MIT — see [LICENSE](LICENSE).