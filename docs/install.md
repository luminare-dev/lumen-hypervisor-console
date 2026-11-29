# Install

Needs: a host that reaches the PVE API (port 8006), Docker (or Node.js 22.18+ / 24), and a
reverse proxy with TLS. The console uses about 50 MB of memory.

## 1. Prepare Proxmox VE

Set up realms, pools and roles as in [permissions.md](permissions.md). Then get the certificate
fingerprint of the node the console talks to: in the PVE UI under *Node → System → Certificates*
("Fingerprint" of `pveproxy-ssl.pem`), or on the node:

```bash
openssl x509 -in /etc/pve/local/pveproxy-ssl.pem -noout -fingerprint -sha256
```

## 2. Docker

```bash
mkdir lumen-console && cd lumen-console
curl -fsSLO https://raw.githubusercontent.com/luminare-dev/lumen-hypervisor-console/main/deploy/compose.yaml
curl -fsSL -o console.env https://raw.githubusercontent.com/luminare-dev/lumen-hypervisor-console/main/deploy/console.env.example
chmod 600 console.env
```

Fill in `LUMEN_PUBLIC_URL`, `PVE_URL` and `PVE_FINGERPRINT` (or mount the PVE CA and set
`PVE_CA_FILE`), then `docker compose up -d`. The container listens on `127.0.0.1:8080` only, runs
as an unprivileged user with a read-only file system and writes its audit log to stdout
(`docker compose logs console`).

## 3. Reverse proxy

Examples: [deploy/nginx.conf](../deploy/nginx.conf) and [deploy/apache.conf](../deploy/apache.conf).
The proxy must pass WebSocket upgrades for `/api/console/` and set `X-Forwarded-For`; set
`LUMEN_TRUST_PROXY=true` in that case. The console sends HSTS when `LUMEN_PUBLIC_URL` is https.

## Without Docker

```bash
git clone https://github.com/luminare-dev/lumen-hypervisor-console.git
cd lumen-hypervisor-console
npm ci && npm run build          # builds web/dist; the server itself needs no packages
set -a; . ./console.env; set +a
node src/server/main.ts
```

A systemd unit runs the same command as an unprivileged user with `EnvironmentFile=`.

## Updates

`docker compose pull && docker compose up -d`. Sessions are in memory: users sign in again after
a restart.

## Check

- `https://console.example.com/api/health` answers `{"ok":true}`.
- Sign in as a test user: only that user's pool guests are listed.
- A user without `VM.PowerMgmt` sees the power buttons locked.
