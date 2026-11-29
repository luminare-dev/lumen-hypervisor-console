# Configuration

All settings are environment variables (`deploy/console.env.example`). The server checks them at
start and lists every problem at once.

| Variable | Default | Meaning |
|---|---|---|
| `LUMEN_PUBLIC_URL` | required | The address users open, e.g. `https://console.example.com`. Writes and console sockets must come from this origin. Must be https. |
| `PVE_URL` | required | One PVE node (or a load balancer in front of the cluster), e.g. `https://pve1.example.com:8006`. |
| `PVE_FINGERPRINT` | – | SHA-256 fingerprint(s) of the PVE certificate, comma-separated (`AA:BB:…`). Pins the certificate; with no CA file the chain is not checked, the pin is. |
| `PVE_CA_FILE` | – | PEM file with the CA that signed the PVE certificate (`/etc/pve/pve-root-ca.pem`). |
| `PVE_TIMEOUT_SECONDS` | 20 | Timeout for one PVE call. |
| `LUMEN_LISTEN` | `127.0.0.1:8080` | Address and port (`0.0.0.0:8080` in the image). |
| `LUMEN_TRUST_PROXY` | false | Take the client address from the last `X-Forwarded-For` hop (for rate limits and the audit log). Set it only behind your proxy. |
| `LUMEN_GUEST_SCOPE` | `pool` | `pool`: only pool members; `all`: every guest PVE lists for the user. |
| `LUMEN_POOLS` | – | Only these pools (comma-separated). |
| `LUMEN_REALMS` | – | Only these realms on the login page (default: all pam, pve, ldap and ad realms). |
| `LUMEN_BACKUP_STORAGES` | – | Only these backup storages. |
| `LUMEN_ISO_STORAGES` | – | Only these ISO storages. |
| `LUMEN_FEATURES` | all | Comma list of `console`, `snapshots`, `backups`, `restore`, `iso`. |
| `LUMEN_SESSION_IDLE_MINUTES` | 30 | Session ends after this much inactivity (an open console counts as activity). |
| `LUMEN_SESSION_MAX_HOURS` | 12 | Every session ends after this. |
| `LUMEN_TICKET_RENEW_SECONDS` | 900 | How often the PVE ticket is renewed. |
| `LUMEN_LOGIN_ATTEMPTS_PER_IP` | 20 | Login attempts per address in 15 minutes. |
| `LUMEN_AUDIT_LOG` | `-` | `-` for stdout, `off`, or a file path (JSON lines). |
| `LUMEN_WEB_DIR` | `web/dist` | The built web app. |
| `LUMEN_DEV_ALLOW_HTTP` | false | Allows http for both URLs. Only for local tests and the mock. |

Fixed limits: 6 failed logins per user in 15 minutes, 5 wrong second-factor codes per login,
600 API calls, 30 changes and 12 console starts per session and minute.
