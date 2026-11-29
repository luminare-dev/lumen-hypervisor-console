# 0007. Node.js and TypeScript without runtime dependencies

- **Status:** accepted
- **Date:** 2026-11-29

## Context

The backend proxies HTTP and WebSockets to PVE, holds tickets and must be small and auditable.
The web app needs noVNC and xterm.js, which are JavaScript.

## Considered options

1. Python with aiohttp
2. Node.js with Express and ws
3. Node.js 22.18+/24 standard library only, TypeScript run directly by Node's type stripping

## Decision

Option 3. Node runs `src/server/*.ts` as is (erasable syntax only), so there is no build step and
no runtime npm package on the server. The WebSocket proxy does not parse frames: after the
handshake it pipes the sockets, forwarding the browser's `Sec-WebSocket-Key` so PVE's accept value
stays valid. One language for server, mock, tests and web app.

## Consequences

- Good: the server's supply chain is Node itself; `npm ci` is needed only for the web build.
- Good: tests run with `node --test` in about two seconds.
- Bad: TypeScript features that need a compiler (enums, parameter properties) are not available.
