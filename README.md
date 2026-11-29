<!-- header:begin: brand-repos 0.1.0, variant studio, files in docs/brand/; the project-page sync drops this block -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme-header-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/brand/readme-header-light.svg">
  <img alt="Lumen Hypervisor Console" src="docs/brand/readme-header-light.svg">
</picture>

<!-- byline:studio -->
*a [Luminare Development](https://luminare.tech/open-source/lumen-hypervisor-console/) open-source project*
<!-- /byline:studio -->
<!-- byline:personal
*by Paul Pasaurek · [project page](https://luminare.tech/open-source/lumen-hypervisor-console/)*
/byline:personal -->

<!-- header:end -->

# Lumen Hypervisor Console

A simple, safe web console for [Proxmox VE](https://www.proxmox.com/en/proxmox-virtual-environment)
guests. People sign in with their own Proxmox VE accounts and see only the virtual machines and
containers in the pools they have rights on. Proxmox VE stays the source of truth: the console has
no user database and no privileged token, and every action runs with the user's own ticket.

[![ci](https://github.com/luminare-dev/lumen-hypervisor-console/actions/workflows/ci.yml/badge.svg)](https://github.com/luminare-dev/lumen-hypervisor-console/actions/workflows/ci.yml)
[![codeql](https://github.com/luminare-dev/lumen-hypervisor-console/actions/workflows/codeql.yml/badge.svg)](https://github.com/luminare-dev/lumen-hypervisor-console/actions/workflows/codeql.yml)
[![licence](https://img.shields.io/github/license/luminare-dev/lumen-hypervisor-console)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/guests-light.png">
  <img alt="The guest list in the dark Lumen look" src="docs/screenshots/guests-dark.png">
</picture>

## What it does

- **My guests:** VMs and containers from the pools you have rights on, with status, CPU and memory.
- **Power:** start, shut down, reboot, stop and reset, each with a confirmation.
- **Graphs:** CPU, memory, network and disk I/O for an hour, day, week or month.
- **Console:** noVNC for VMs and xterm.js for containers, through the console server over wss.
- **Snapshots:** list, take, roll back and delete (rollback and delete need the name typed in).
- **Backups:** list, back up now to a storage you may use, restore over the guest (typed confirm).
- **CD/DVD:** insert and eject ISO images.
- **Hardware** (read only) and the **task log** of your guests.
- Clear "you don't have permission" states, straight from Proxmox VE's answer.
- English and German, dark and light, four Lumen styles.

It is meant for small hosters, schools, labs and homelabs that want to give people their own
guests without the full Proxmox VE interface.

## How it works

```text
browser ──https/wss──> reverse proxy ──> console (Node.js) ──https──> Proxmox VE API
          session cookie (HttpOnly)       PVE ticket, encrypted,      user's own ticket,
          CSRF header on writes           allow-listed API calls      PVE checks the ACLs
```

The console is one Node.js process with no runtime dependencies. It logs in to Proxmox VE with
the user's name and password (TOTP and recovery keys supported), keeps the ticket on the server
encrypted with a key that only the user's cookie holds, renews it, and calls only a fixed list of
API paths. Details: [docs/security.md](docs/security.md).

## Quick start

```bash
mkdir lumen-console && cd lumen-console
curl -fsSLO https://raw.githubusercontent.com/luminare-dev/lumen-hypervisor-console/main/deploy/compose.yaml
curl -fsSL -o console.env https://raw.githubusercontent.com/luminare-dev/lumen-hypervisor-console/main/deploy/console.env.example
chmod 600 console.env && nano console.env    # LUMEN_PUBLIC_URL, PVE_URL, PVE_FINGERPRINT
docker compose up -d
```

Then put a reverse proxy with TLS in front of `127.0.0.1:8080` ([deploy/](deploy/)) and set up
pools and roles in Proxmox VE ([docs/permissions.md](docs/permissions.md)).

## Documentation

- [Install](docs/install.md): Docker, without Docker, reverse proxy, certificate pinning
- [Permissions in Proxmox VE](docs/permissions.md): realms, pools, roles such as PVEVMUser
- [Configuration](docs/configuration.md): every setting
- [Security model](docs/security.md) and [SECURITY.md](SECURITY.md)
- [API](docs/api.md) and [development](docs/development.md) (mock PVE API, tests)
- Design decisions: [docs/adr/](docs/adr/)

<details>
<summary>More screenshots</summary>

| | |
|---|---|
| ![Overview with graphs](docs/screenshots/overview-dark.png) | ![VM console](docs/screenshots/console-vnc-dark.png) |
| ![Snapshots](docs/screenshots/snapshots-light.png) | ![Read-only user](docs/screenshots/forbidden-light.png) |
| ![Sign in](docs/screenshots/login-light.png) | ![Phone](docs/screenshots/phone-guests-dark.png) |

</details>

## Status

Early. Tested against a mock of the Proxmox VE API in CI (unit, integration and browser tests);
not yet tested against every Proxmox VE release. Reports are welcome.

## Licence

[Apache-2.0](LICENSE). The licence covers the code only: the project name, logo, header images
and `docs/brand/` are not licensed (see [NOTICE](NOTICE), which also lists the third-party parts).

<!-- byline:studio -->
*a [Luminare Development](https://luminare.tech/open-source/lumen-hypervisor-console/) open-source project*
<!-- /byline:studio -->
<!-- byline:personal
*by Paul Pasaurek · [project page](https://luminare.tech/open-source/lumen-hypervisor-console/)*
/byline:personal -->

Proxmox is a registered trademark of Proxmox Server Solutions GmbH. This project is not affiliated
with or endorsed by Proxmox Server Solutions GmbH.
