# API

The web app's own JSON API. All paths start with `/api/`; writes need `Origin`, the
`X-CSRF-Token` header (from `/api/session` or the login answer) and a JSON body.
Errors: `{ "error": "bad_request|unauthorized|forbidden|not_found|rate_limited|upstream|conflict", "message": "…" }`;
`forbidden` carries PVE's own reason (for example `Permission check failed (/vms/100, VM.PowerMgmt)`).

| Method and path | What |
|---|---|
| `GET /api/health` | `{ "ok": true }` |
| `GET /api/realms` | Realms for the login page |
| `POST /api/login` | `{ username, password, realm }` → `{ status: "ok", session }` or `{ status: "tfa", methods }` |
| `POST /api/login/tfa` | `{ method: "totp" \| "recovery" \| "yubico", code }` |
| `POST /api/logout` | Ends the session |
| `GET /api/session` | User, CSRF token, expiry, features |
| `GET /api/guests` | Visible guests |
| `GET /api/guests/<vmid>` | Status and capabilities (`caps`) |
| `GET /api/guests/<vmid>/rrd?timeframe=hour` | Graph data (`hour`, `day`, `week`, `month`, `year`) |
| `POST /api/guests/<vmid>/power` | `{ action: "start" \| "shutdown" \| "reboot" \| "stop" \| "reset", confirm: true }` → task |
| `GET /api/guests/<vmid>/hardware` | Read-only hardware view |
| `GET /api/guests/<vmid>/tasks` | Tasks of this guest |
| `GET\|POST /api/guests/<vmid>/snapshots` | List; take `{ name, description, vmstate }` |
| `POST /api/guests/<vmid>/snapshots/<name>/rollback` | `{ confirm: "<name>" }` |
| `DELETE /api/guests/<vmid>/snapshots/<name>` | `{ confirm: "<name>" }` |
| `GET\|POST /api/guests/<vmid>/backups` | Storages and backups; back up `{ storage, mode }` |
| `POST /api/guests/<vmid>/restore` | `{ volid, confirm: "<vmid>" }`, guest must be stopped |
| `GET\|POST /api/guests/<vmid>/media` | CD drives and ISO images; `{ drive, volid }` (`""` ejects) |
| `POST /api/guests/<vmid>/console` | `{ id, kind: "vnc" \| "term", password }` |
| `GET /api/console/<id>` | WebSocket (one use, 30 seconds) |
| `GET /api/tasks` | Recent tasks on visible guests |
| `GET /api/tasks/<upid>` | Status and log of one task |

Actions that start a PVE task answer `{ upid, node }`; poll `/api/tasks/<upid>` until `running`
is false.
