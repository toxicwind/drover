# Conformance matrix (ACP)

| Method | v1 | extended | notes |
|---|---|---|---|
| initialize | x | | capability negotiation |
| session/new | x | | |
| session/prompt | x | | streaming updates, stopReason |
| session/resume | x | | journal replay |
| session/list | x | | |
| session/close | x | | |
| session/set_config_option | x | | |
| session/fork | | x | `--allow-extended` |
| session/load | | x | |
| session/options | | x | |
| session/set_mode | | x | |
| session/set_title | | x | |
| session/status | | x | |
| session/unarchive | | x | |
| tool_call/cancel | x | | |
| terminal/create/output/wait/kill/release/cancel | | x | |
| session/request_permission (S→C) | x | | auto-approve only in edge |
| elicitation/create/complete (S→C) | x | | |

Run `npm run test:host` (node --test).