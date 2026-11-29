# Permissions in Proxmox VE

The console does not have its own users or rights. What someone sees and may do is exactly what
Proxmox VE allows their account. This page shows a typical setup: one pool per customer (or
class, team, project).

## 1. Users and realm

Create the users in a realm the console offers on its login page: `pve` (Proxmox VE
authentication server), `pam` (Linux users of the node), `ldap` or `ad`. OpenID realms cannot be
used (the login runs on PVE's own pages). `LUMEN_REALMS=pve` limits the login page to one realm.

```bash
pveum user add alice@pve --comment "Customer A"
pveum passwd alice@pve
```

Second factor: TOTP, recovery keys and Yubico OTP work. WebAuthn and U2F do not (they are bound to
PVE's own address); an account that only has WebAuthn gets a clear message at login.

## 2. A pool with the guests

```bash
pveum pool add customer-a --comment "Customer A"
pveum pool modify customer-a --vms 100,101,102
```

By default the console shows only guests that are in a pool (`LUMEN_GUEST_SCOPE=pool`). A user
with a direct ACL on `/vms/105` but no pool does not see 105. `LUMEN_POOLS=customer-a,customer-b`
narrows it to named pools; `LUMEN_GUEST_SCOPE=all` shows everything PVE lists for the user.

## 3. A role on the pool

The built-in **PVEVMUser** role allows power actions, console, backups and CD/DVD changes, but no
snapshots. For snapshots, create a role:

```bash
pveum role add LumenCustomer --privs "VM.Audit VM.Console VM.PowerMgmt VM.Backup VM.Config.CDROM VM.Snapshot VM.Snapshot.Rollback"
pveum acl modify /pool/customer-a --users alice@pve --roles LumenCustomer
```

For read-only access use **PVEAuditor** on the pool.

| Console feature | Privilege on the guest (`/vms/<id>` or the pool) |
|---|---|
| See the guest, graphs, hardware, tasks | `VM.Audit` |
| Start, shut down, reboot, stop, reset | `VM.PowerMgmt` |
| Console | `VM.Console` |
| Take and delete snapshots | `VM.Snapshot` |
| Roll back | `VM.Snapshot.Rollback` |
| Back up now, restore over the guest | `VM.Backup` (plus storage rights below) |
| Insert and eject ISO images | `VM.Config.CDROM` |

## 4. Storage

- Backups: `Datastore.AllocateSpace` on the backup storage (role **PVEDatastoreUser**).
  `LUMEN_BACKUP_STORAGES` can narrow the list further.
- ISO images: `Datastore.Audit` on the ISO storage (role **PVEDatastoreAuditor** or
  PVEDatastoreUser). `LUMEN_ISO_STORAGES` narrows the list.

```bash
pveum acl modify /storage/backup --users alice@pve --roles PVEDatastoreUser
pveum acl modify /storage/local --users alice@pve --roles PVEDatastoreAuditor
```

Use groups (`pveum group add`, `--groups`) instead of single users when several people share a
pool.

Restoring over a guest replaces its disks with the backup. PVE allows that with `VM.Backup` when
the guest exists and is stopped; the console also asks for the guest ID to be typed in.
Turn it off with `LUMEN_FEATURES=console,snapshots,backups,iso` if users should only make backups.
