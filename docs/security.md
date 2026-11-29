# Security model

## Who decides what

Proxmox VE does. The console logs in with the user's own account and runs every call with that
user's ticket, so PVE's realms, pools, roles and ACLs apply unchanged. There is no service token
and no user database. On top of that the console narrows, never widens:

- Guests are taken from `/cluster/resources` (PVE lists only guests with `VM.Audit`) and, by
  default, only pool members are shown. Every guest action first checks that the guest is in that
  list, so a hidden guest is a 404 even if PVE would allow it.
- A fixed allow-list (`src/server/allowlist.ts`) names every PVE path, method and parameter the
  server may use. VM config writes may only change CD drives; VM creation is only reachable as a
  restore with `archive` and `force`. Node shells, user and ACL management, migrations and
  deletes of guests are not reachable at all.
- Inputs are checked against strict patterns before any PVE call; backup and ISO volume ids must
  be in the list PVE returned for that user and guest.

## Sessions and tickets

- Login: `POST /access/ticket`; second factor with TOTP, recovery keys or Yubico OTP
  (`tfa-challenge`). The pending login lives 3 minutes and allows 5 codes.
- The PVE ticket and CSRF token are kept in server memory, encrypted with AES-256-GCM under a
  random per-session key that only the cookie holds (`<id>.<key>`). The browser never gets the
  ticket; nothing is written to localStorage.
- Cookie: HttpOnly, SameSite=Strict, Path=/; behind https also Secure with the `__Host-` prefix.
- Tickets are renewed every 15 minutes; sessions end after 30 minutes idle or 12 hours. Logout
  deletes the ticket at once and closes open console sockets. (PVE has no ticket revocation; the
  old ticket expires at PVE after its 2 hours.)

## Requests

- Writes need the session's CSRF token in `X-CSRF-Token`, an `Origin` equal to
  `LUMEN_PUBLIC_URL`, `Sec-Fetch-Site: same-origin` when sent, and a JSON body (max 16 KB).
- Rate limits: logins per address and per user, second-factor codes, API calls, changes and
  console starts per session.
- Destructive actions need confirmation: power actions `confirm: true`; rollback and snapshot
  delete the snapshot name; restore the guest ID typed in.
- Headers: a strict CSP (`script-src 'self'`, `frame-ancestors 'none'`, `connect-src 'self'`),
  nosniff, `Referrer-Policy: no-referrer`, COOP/CORP same-origin, HSTS behind https.
  `style-src` allows inline styles because xterm.js and the theme add `<style>` elements.

## Consoles

`POST /api/guests/<id>/console` asks PVE for a `vncproxy` (VM) or `termproxy` (container) ticket
and returns a one-time console id valid for 30 seconds. The browser then opens
`wss://<console>/api/console/<id>`; the server checks the origin, the session and the id, opens
PVE's `vncwebsocket` with the user's ticket and pipes both sockets. For terminals the server sends
the termproxy login line itself. For VNC the short-lived VNC ticket goes to noVNC as the VNC
password (PVE's own UI does the same).

## TLS to PVE

`PVE_FINGERPRINT` pins the PVE certificate: the fingerprint is checked before any byte of a
request (and so before a password) is sent. Alternatively `PVE_CA_FILE` trusts the PVE CA, or the
system CAs when PVE has a public certificate. Plain http is refused unless `LUMEN_DEV_ALLOW_HTTP`
is set for tests.

## Audit log

One JSON line per login (ok, failed, limited), ticket renewal, every change, console open and
every PVE 403, with user, address and target. Passwords, codes, tickets and cookies are never
logged.

## Limits

- One process: sessions and rate limits are in memory.
- WebAuthn/U2F and OpenID realms are not supported.
- The mock PVE API in this repository is modelled on the PVE 8/9 API; check a new PVE major
  release with a test user before updating.
