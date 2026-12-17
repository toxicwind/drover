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
- `/healthz` and `session/*` are the wire contract; Raw `js` / `cdp` / `serverFetch` escapes are allowed by default on this private host (2026-12-14); set `DROVER_ALLOW_CODE=0` to deny.
- Path moved 2026-12-06 from `control-plane/product/chiron` to `drover/`.
- Daemon name settled **drover** 2026-12-14 (pitchfork `[daemons.drover]`, port 25222); the 2026-12-11 `chiron` daemon rename was reverted — see `fleet/omp-hyper/caveats/daemon-name.md`. WS token string unchanged (legacy value, not the daemon name; see caveat).

## CDP tunnel — multi-routive (2026-12-17)

`bin/ego-cdp-tunnel.sh` execs `bin/ego-cdp-tunnel.mjs`: races ssh-forward
(fluid local port, default 25323), LAN portproxy `10.0.0.178:9222`, and
tailnet portproxy `100.90.189.115:9223` — all to ego desktop CDP
`127.0.0.1:9223` on snackyslaptop (portproxy connectport 9223, fixed
2026-12-17; was 9222 self-loop). First route whose `/json/version`
returns a `Browser` field wins; reprobe every 5s, auto-failover. Binds
pens `127.0.0.1:25223` + `127.0.0.1:9223` (advertised ws URL).
`GET /healthz` on either = route status JSON.

Fallback when ego desktop is down: drover-shim synthesizes
`/json/version` (`Browser: ego-helper-cdp-shim`) and `/json/list` via
drover ACP helper-cdp `Target.getTargets`. No raw websocket in shim
mode — drive CDP methods through drover ACP helper `cdp` instead
(e.g. `Storage.getCookies`; ego flag `allow-ego-node-cdp-cookie-reads`
must stay Enabled).

Loggy (websocket capture) and Tampermonkey live as extensions inside
ego desktop, not on pens. Drive them via real CDP when ego is up:
`GET 127.0.0.1:25223/json/list` for extension targets
(`chrome-extension://<id>/...`), then CDP websocket per target; or via
drover helper-cdp `Target.getTargets`. Task-space targets do not show
extension targets (verified 2026-12-17: page/browser_ui only).

### Relaunching ego desktop with CDP (verified 2026-12-17)

Desktop browser is `C:\Program Files\Citro Labs\ego lite\Application\ego.exe`
— NOT `ego-browser.exe` in `.local\share\ego\active_version_dir` (that's the
CLI/daemon client; CDP flags on it are meaningless). Custom switches must sit
inside `--flag-switches-begin … --flag-switches-end`, preceded by
`--source-shortcut-location=start-menu --restart`. SSH from pens lands
session 0; `Start-Process` children die with the SSH job, interactive
scheduled tasks are refused `0x800710E0`. Working launch: WMI
`Win32_Process.Create` with the full envelope command line
(`--remote-debugging-port=9223 --remote-allow-origins=*` + lag-fix flags) —
escapes the SSH job, CDP answers `Chrome/158.0.8127.89` in ~6s, survives
disconnect. Profile: `AppData\Local\Citro Labs\ego lite\User Data\Default`.
Extensions verified via real CDP `/json/list` service_worker targets:
Loggy 1.5.0 `gaefhhegebljimfnjjbbikhddkpilpaf`, Tampermonkey 5.5.1
`dhdgffkkebhmkfjojejmpbldmpobfkfo`. Tailnet route is Tailscale-ACL denied;
ssh-forward and LAN portproxy routes verified live.
