# Development

The server, the mock and the tests are TypeScript that Node 22.18+ runs directly; only the web app
needs `npm ci`.

```bash
npm ci
npm test                         # unit and integration tests (node --test)
npm run typecheck
npm run build                    # web app -> web/dist
npm run mock &                   # mock PVE API on 127.0.0.1:8006
LUMEN_PUBLIC_URL=http://127.0.0.1:8080 LUMEN_DEV_ALLOW_HTTP=true PVE_URL=http://127.0.0.1:8006 npm start
npx playwright install chromium && npm run e2e
```

For UI work, `npm run dev` serves the web app on port 5173 and proxies `/api` to port 8080; set
`LUMEN_PUBLIC_URL=http://127.0.0.1:5173` for the server then.

## The mock PVE API

`mock/pve-mock.ts` imitates the parts of the PVE API the console uses: tickets with renewal and
CSRF tokens, the TOTP second factor, ACLs with roles and pool propagation, `/cluster/resources`
filtered by `VM.Audit`, tasks with logs, snapshots, vzdump and restores, ISO media, rrddata, and
`vncwebsocket` with a small RFB server and a termproxy shell. Errors carry the reason in the HTTP
status line, like PVE.

| User (realm) | Password | Rights |
|---|---|---|
| `alice` (pve) | `alice-demo-pass` | LumenCustomer on pool customer-a (guests 100, 101, 102), backups to `backup`, ISOs on `local`; a direct ACL on 105 outside any pool |
| `bob` (pam) | `bob-demo-pass`, TOTP secret `JBSWY3DPEHPK3PXP`, recovery `a1b2-c3d4-e5f6` | PVEVMUser on pool customer-b (200, 201) |
| `carol` (pve) | `carol-demo-pass` | PVEAuditor on customer-a (read only) |
| `dave` (pve) | `dave-demo-pass` | WebAuthn only (refused with a message) |
| `root` (pam) | `root-demo-pass` | Administrator |

Guest 900 (`infra-dns`) is in no pool and only visible to root.

## CI

`ci.yml`: template checks (wording, workflow pins, YAML, Markdown, actionlint, zizmor), gitleaks,
the `web` job (shared token check, type check, tests, build, Playwright, screenshots) and the
`docker` job (image build and a smoke test against the mock). `codeql.yml` scans the code and
workflows. `lockfile.yml` (manual) writes `package-lock.json` after a dependency change.
