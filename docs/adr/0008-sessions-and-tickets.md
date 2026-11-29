# 0008. Tickets stay on the server, encrypted with a key from the cookie

- **Status:** accepted
- **Date:** 2026-11-29

## Context

The PVE ticket is a bearer credential for two hours and can be renewed. It must never reach
browser storage or JavaScript.

## Considered options

1. Ticket in an encrypted cookie (stateless server)
2. Ticket in server memory in clear, cookie with a random session id
3. Ticket in server memory, encrypted with AES-256-GCM under a per-session key that only the
   cookie holds

## Decision

Option 3. The cookie is `<id>.<key>` (HttpOnly, SameSite=Strict, `__Host-` and Secure behind
https). The server keeps only the ciphertext; the session id is the associated data. A memory dump of
the server alone does not reveal a ticket. Tickets are renewed every 15 minutes; idle sessions end after 30 minutes, every session
after 12 hours.

## Consequences

- Good: logout removes the ticket at once; a restart logs everyone out.
- Bad: sessions live in one process; more than one instance needs sticky sessions.
