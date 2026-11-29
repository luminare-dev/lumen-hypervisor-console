# 0005. A separate repository and independent code

- **Status:** accepted
- **Date:** 2026-11-29

## Context

The console works with Proxmox VE, whose web UI and toolkit are AGPL-3.0. Proxmox's trademark
policy does not allow "Proxmox" in other products' names.

## Considered options

1. Extend or patch the PVE web UI
2. A new web app that only talks to the PVE API

## Decision

Option 2, in its own repository named Lumen Hypervisor Console. No ExtJS, widget toolkit or Yew
code is used; "Proxmox VE" appears only descriptively (README, description) with a
not-affiliated note.

## Consequences

- Good: the code can carry Apache-2.0 and survives PVE UI changes.
- Bad: API changes between PVE majors must be followed by hand; the mock must be kept realistic.
