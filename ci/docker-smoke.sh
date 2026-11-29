#!/usr/bin/env bash
# Smoke test of the container image against the mock PVE API: start, health, web app, login,
# guest list. Run by the CI docker job after `docker build -t lumen-hypervisor-console:ci .`.
set -euo pipefail
node mock/pve-mock.ts --port 18006 &
mock=$!
trap 'kill $mock 2>/dev/null || true; docker rm -f lhc-smoke >/dev/null 2>&1 || true' EXIT
docker run -d --name lhc-smoke --network host --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -e LUMEN_LISTEN=127.0.0.1:18081 -e LUMEN_PUBLIC_URL=http://127.0.0.1:18081 -e LUMEN_DEV_ALLOW_HTTP=true \
  -e PVE_URL=http://127.0.0.1:18006 lumen-hypervisor-console:ci >/dev/null
for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:18081/api/health >/dev/null 2>&1 && break; sleep 1; done
base=http://127.0.0.1:18081
curl -fsS "$base/api/health"
echo
curl -fsS "$base/" | grep -q '<div id="root">'
headers=$(curl -fsS -D - -o /dev/null "$base/")
grep -qi "content-security-policy: default-src 'self'" <<<"$headers"
jar=$(mktemp)
curl -fsS -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"alice-demo-pass","realm":"pve"}' "$base/api/login" | grep -q '"status":"ok"'
guests=$(curl -fsS -b "$jar" "$base/api/guests")
echo "$guests" | grep -q '"name":"web-a"'
if echo "$guests" | grep -q '"infra-dns"'; then echo "hidden guest visible" >&2; exit 1; fi
docker inspect lhc-smoke --format 'user={{.Config.User}}'
echo "docker smoke test ok"
