# 0006. Users log in with their own PVE accounts; PVE is the source of truth

- **Status:** accepted
- **Date:** 2026-11-29

## Context

Users should manage only their own VMs and containers. The console could keep its own users and
act with a privileged API token, or let PVE decide everything.

## Considered options

1. Own user database plus one privileged PVE API token
2. Login with the user's own PVE account (`POST /access/ticket`); every call with their ticket
3. OIDC in front of the console, PVE token per role

## Decision

Option 2. Permissions are PVE's own pools, roles and ACLs. A user sees guests from
`/cluster/resources` (PVE already filters by `VM.Audit`), narrowed to pool members by default
(`LUMEN_GUEST_SCOPE=pool`). Capabilities shown in the UI come from `/access/permissions` for each
guest. No service token is needed: `/access/domains` is readable without login.

## Consequences

- Good: no second user store, no token that could do more than the user; revoking a user in PVE
  revokes them in the console.
- Good: a bug in the console cannot give a user more rights than PVE grants.
- Bad: OpenID and WebAuthn realms cannot log in (both need PVE's own origin); TOTP, recovery keys
  and Yubico OTP work.
