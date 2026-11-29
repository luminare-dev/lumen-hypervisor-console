# Security policy

## Supported versions

The latest release. Fixes are not backported.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting
([Security → Report a vulnerability](https://github.com/luminare-dev/lumen-hypervisor-console/security/advisories/new))
or write to <oss@luminare.tech>. Include the version, the setup (proxy, realm type) and steps to
reproduce. I answer within a week.

In scope: anything that lets a user see or change a guest, storage or setting that Proxmox VE
would not allow them, session or ticket leaks, CSRF, console socket hijacking, and bypasses of the
API allow-list. The security model is described in [docs/security.md](docs/security.md).

Out of scope: weaknesses of Proxmox VE itself (report those to Proxmox), and setups that turn on
`LUMEN_DEV_ALLOW_HTTP` outside tests.
