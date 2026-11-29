import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type {
    Backup,
    BackupStorage,
    CdromDrive,
    GuestDetail as Detail,
    Hardware,
    Iso,
    PowerAction,
    RrdPoint,
    Snapshot,
    Task,
    TaskStarted,
} from '../../src/shared/api.ts';
import { ApiError, del, get, post } from './api.ts';
import type { Session } from './api.ts';
import { LineChart } from './charts.tsx';
import { ConsoleView } from './Console.tsx';
import { useI18n } from './i18n.tsx';
import type { Key } from './i18n.tsx';
import {
    Button,
    Card,
    Confirm,
    Dialog,
    Empty,
    ErrorNote,
    Forbidden,
    Icon,
    Meter,
    Spinner,
    StatusBadge,
    fmtBytes,
    fmtDate,
    fmtPercent,
    useToast,
    useUptime,
} from './ui.tsx';

export type Tab = 'overview' | 'console' | 'snapshots' | 'backups' | 'media' | 'hardware' | 'tasks';

/** Starts a PVE task, shows toasts while it runs, and calls `done` when it has finished. */
function useTaskRunner() {
    const toast = useToast();
    const { t } = useI18n();
    return useCallback(
        async (what: string, start: () => Promise<TaskStarted>, done?: () => void): Promise<boolean> => {
            let started: TaskStarted;
            try {
                started = await start();
            } catch (err) {
                toast('error', err instanceof ApiError && err.status === 403 ? `${t('perm.title')}: ${err.message}` : t('task.failed', { what, error: (err as Error).message }));
                return false;
            }
            toast('info', t('task.started', { what }));
            if (!started.upid) {
                done?.();
                return true;
            }
            for (let i = 0; i < 600; i++) {
                await new Promise((r) => setTimeout(r, i < 10 ? 500 : 2000));
                try {
                    const s = await get<{ task: Task | null }>(`/api/tasks/${encodeURIComponent(started.upid)}`);
                    if (s.task && !s.task.running) {
                        if (s.task.ok) toast('ok', t('task.ok', { what }));
                        else toast('error', t('task.failed', { what, error: s.task.status }));
                        done?.();
                        return s.task.ok;
                    }
                } catch {
                    /* keep polling */
                }
            }
            done?.();
            return false;
        },
        [toast, t],
    );
}

const POWER: { action: PowerAction; icon: string; variant: 'primary' | 'secondary' | 'danger' }[] = [
    { action: 'start', icon: 'play', variant: 'primary' },
    { action: 'shutdown', icon: 'power', variant: 'secondary' },
    { action: 'reboot', icon: 'reboot', variant: 'secondary' },
    { action: 'stop', icon: 'stop', variant: 'danger' },
    { action: 'reset', icon: 'reset', variant: 'danger' },
];

export function GuestDetail({ vmid, tab, session }: { vmid: number; tab: Tab; session: Session }) {
    const { t } = useI18n();
    const [guest, setGuest] = useState<Detail | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [confirm, setConfirm] = useState<PowerAction | null>(null);
    const run = useTaskRunner();

    const load = useCallback(() => {
        get<Detail>(`/api/guests/${vmid}`)
            .then((g) => {
                setGuest(g);
                setError(null);
            })
            .catch(setError);
    }, [vmid]);

    useEffect(() => {
        load();
        const timer = setInterval(() => document.visibilityState === 'visible' && load(), 10_000);
        return () => clearInterval(timer);
    }, [load]);

    if (error && !guest) {
        return (
            <div className="page">
                <a className="back" href="#/">
                    <Icon name="back" /> {t('guest.back')}
                </a>
                <ErrorNote error={error} />
            </div>
        );
    }
    if (!guest) return <div className="center"><Spinner /></div>;

    const running = guest.status === 'running';
    const features = new Set(session.features);
    const tabs: { id: Tab; icon: string; show: boolean }[] = [
        { id: 'overview', icon: 'chart', show: true },
        { id: 'console', icon: 'terminal', show: features.has('console') },
        { id: 'snapshots', icon: 'camera', show: features.has('snapshots') },
        { id: 'backups', icon: 'archive', show: features.has('backups') },
        { id: 'media', icon: 'disc', show: features.has('iso') && guest.type === 'qemu' },
        { id: 'hardware', icon: 'chip', show: true },
        { id: 'tasks', icon: 'list', show: true },
    ];
    const visible = tabs.filter((x) => x.show);
    const active = visible.some((x) => x.id === tab) ? tab : 'overview';

    const powerAllowed = (a: PowerAction) => {
        if (a === 'reset' && guest.type !== 'qemu') return false;
        return a === 'start' ? !running : running;
    };

    return (
        <div className="page">
            <a className="back" href="#/">
                <Icon name="back" /> {t('guest.back')}
            </a>
            <header className="guest-head">
                <div className="guest-head-title">
                    <span className={`guest-type guest-type-${guest.type} guest-type-lg`}>
                        <Icon name={guest.type === 'qemu' ? 'server' : 'box'} size={22} />
                    </span>
                    <div>
                        <h1 data-testid="guest-name">{guest.name}</h1>
                        <div className="meta">
                            <StatusBadge status={guest.status} />
                            <span>{guest.type === 'qemu' ? t('guest.vm') : t('guest.ct')} {guest.vmid}</span>
                            <span>{t('guest.node')}: {guest.node}</span>
                            {guest.pool && <span>{t('guest.pool')}: {guest.pool}</span>}
                            {guest.lock && <span className="chip chip-warn">{t('guest.locked', { lock: guest.lock })}</span>}
                        </div>
                    </div>
                </div>
                <div className="power" role="group" aria-label="Power">
                    {POWER.filter((p) => p.action !== 'reset' || guest.type === 'qemu').map((p) => (
                        <Button
                            key={p.action}
                            icon={guest.caps.power ? p.icon : 'lock'}
                            variant={p.variant === 'primary' && !running ? 'primary' : p.variant === 'danger' ? 'ghost' : 'secondary'}
                            disabled={!guest.caps.power || !powerAllowed(p.action)}
                            title={guest.caps.power ? undefined : t('perm.short', { priv: 'VM.PowerMgmt' })}
                            onClick={() => setConfirm(p.action)}
                            testId={`power-${p.action}`}
                        >
                            {t(`power.${p.action}` as Key)}
                        </Button>
                    ))}
                </div>
            </header>
            {!guest.caps.power && (
                <p className="note note-muted small" data-testid="power-denied">
                    <Icon name="lock" /> {t('perm.short', { priv: 'VM.PowerMgmt' })}
                </p>
            )}

            <nav className="tabs" aria-label="Sections">
                {visible.map((x) => (
                    <a key={x.id} href={`#/g/${guest.vmid}/${x.id}`} className={x.id === active ? 'active' : ''} aria-current={x.id === active ? 'page' : undefined} data-testid={`tab-${x.id}`}>
                        <Icon name={x.icon} size={16} />
                        {t(`tab.${x.id}` as Key)}
                    </a>
                ))}
            </nav>

            <div className="tab-body">
                {active === 'overview' && <Overview guest={guest} />}
                {active === 'console' && (guest.caps.console ? running ? <ConsoleView guest={guest} /> : <Empty icon="terminal" text={t('console.notRunning')} /> : <Forbidden priv="VM.Console" />)}
                {active === 'snapshots' && <Snapshots guest={guest} onChange={load} />}
                {active === 'backups' && <Backups guest={guest} restoreOn={features.has('restore')} onChange={load} />}
                {active === 'media' && <Media guest={guest} />}
                {active === 'hardware' && <HardwareView guest={guest} />}
                {active === 'tasks' && <Tasks path={`/api/guests/${guest.vmid}/tasks`} />}
            </div>

            {confirm && (
                <Confirm
                    title={t('power.confirmTitle', { action: t(`power.${confirm}` as Key), name: guest.name })}
                    text={t(`power.confirm.${confirm}` as Key)}
                    action={t(`power.${confirm}` as Key)}
                    danger={confirm === 'stop' || confirm === 'reset'}
                    onClose={() => setConfirm(null)}
                    onConfirm={() => {
                        const action = confirm;
                        setConfirm(null);
                        void run(`${t(`power.${action}` as Key)}: ${guest.name}`, () => post<TaskStarted>(`/api/guests/${guest.vmid}/power`, { action, confirm: true }), load);
                    }}
                />
            )}
        </div>
    );
}

// --- overview ----------------------------------------------------------------------------

function Overview({ guest }: { guest: Detail }) {
    const { t, lang } = useI18n();
    const uptime = useUptime();
    const [timeframe, setTimeframe] = useState<'hour' | 'day' | 'week' | 'month'>('hour');
    const [rrd, setRrd] = useState<RrdPoint[] | null>(null);
    const [error, setError] = useState<unknown>(null);
    useEffect(() => {
        get<RrdPoint[]>(`/api/guests/${guest.vmid}/rrd?timeframe=${timeframe}`).then(setRrd).catch(setError);
    }, [guest.vmid, timeframe]);
    const running = guest.status === 'running';
    const times = rrd?.map((p) => p.time) ?? [];
    const rate = (v: number) => `${fmtBytes(v, lang)}/s`;

    return (
        <div className="stack-lg">
            <div className="tiles">
                <div className="tile">
                    <span className="tile-label">{t('guest.cpu')}</span>
                    <strong className="tile-value">{running ? fmtPercent(guest.cpu, lang) : '–'}</strong>
                    <span className="muted small">{guest.maxcpu} vCPU</span>
                </div>
                <div className="tile">
                    <span className="tile-label">{t('guest.memory')}</span>
                    <strong className="tile-value">{running ? fmtBytes(guest.mem, lang) : '–'}</strong>
                    <span className="muted small">/ {fmtBytes(guest.maxmem, lang)}</span>
                </div>
                <div className="tile">
                    <span className="tile-label">{t('guest.uptime')}</span>
                    <strong className="tile-value">{running ? uptime(guest.uptime) : '–'}</strong>
                    <span className="muted small">{guest.qmpstatus || guest.status}</span>
                </div>
                <div className="tile">
                    <span className="tile-label">{t('guest.disk')}</span>
                    <strong className="tile-value">{fmtBytes(guest.maxdisk, lang)}</strong>
                    {guest.type === 'lxc' && guest.maxdisk > 0 ? (
                        <Meter label="" value={guest.disk / guest.maxdisk} detail={fmtBytes(guest.disk, lang)} />
                    ) : (
                        <span className="muted small">{guest.node}</span>
                    )}
                </div>
            </div>
            <Card
                actions={
                    <label className="field field-inline">
                        <span>{t('overview.timeframe')}</span>
                        <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as typeof timeframe)} data-testid="timeframe">
                            {(['hour', 'day', 'week', 'month'] as const).map((f) => (
                                <option key={f} value={f}>
                                    {t(`overview.${f}` as Key)}
                                </option>
                            ))}
                        </select>
                    </label>
                }
                title={t('tab.overview')}
            >
                {error ? (
                    <ErrorNote error={error} />
                ) : !rrd ? (
                    <Spinner />
                ) : (
                    <div className="chart-grid">
                        <LineChart testId="chart-cpu" title={t('chart.cpu')} times={times} max={1} format={(v) => fmtPercent(v, lang)} series={[{ label: t('chart.cpu'), color: 'var(--chart-1)', values: rrd.map((p) => p.cpu) }]} />
                        <LineChart
                            title={t('chart.memory')}
                            times={times}
                            max={guest.maxmem || undefined}
                            format={(v) => fmtBytes(v, lang)}
                            series={[{ label: t('chart.memory'), color: 'var(--chart-1)', values: rrd.map((p) => p.mem) }]}
                        />
                        <LineChart
                            title={t('chart.network')}
                            times={times}
                            format={rate}
                            series={[
                                { label: t('chart.in'), color: 'var(--chart-1)', values: rrd.map((p) => p.netin) },
                                { label: t('chart.out'), color: 'var(--chart-2)', values: rrd.map((p) => p.netout) },
                            ]}
                        />
                        <LineChart
                            title={t('chart.disk')}
                            times={times}
                            format={rate}
                            series={[
                                { label: t('chart.read'), color: 'var(--chart-1)', values: rrd.map((p) => p.diskread) },
                                { label: t('chart.write'), color: 'var(--chart-2)', values: rrd.map((p) => p.diskwrite) },
                            ]}
                        />
                    </div>
                )}
            </Card>
        </div>
    );
}

// --- snapshots ---------------------------------------------------------------------------

function Snapshots({ guest, onChange }: { guest: Detail; onChange: () => void }) {
    const { t, lang } = useI18n();
    const run = useTaskRunner();
    const [list, setList] = useState<Snapshot[] | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [vmstate, setVmstate] = useState(false);
    const [busy, setBusy] = useState(false);
    const [ask, setAsk] = useState<{ kind: 'rollback' | 'delete'; snap: string } | null>(null);
    const load = useCallback(() => {
        get<Snapshot[]>(`/api/guests/${guest.vmid}/snapshots`).then(setList).catch(setError);
    }, [guest.vmid]);
    useEffect(load, [load]);
    const valid = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(name);

    const create = async (e: FormEvent) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        const ok = await run(`${t('snap.create')}: ${name}`, () => post<TaskStarted>(`/api/guests/${guest.vmid}/snapshots`, { name, description, vmstate }), load);
        if (ok) {
            setName('');
            setDescription('');
        }
        setBusy(false);
    };

    if (error) return <ErrorNote error={error} />;
    return (
        <div className="stack-lg">
            <Card title={t('snap.title')} lead={t('snap.lead')}>
                {guest.caps.snapshot ? (
                    <form className="form-row" onSubmit={create}>
                        <label className="field">
                            <span>{t('snap.name')}</span>
                            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="before-update" aria-describedby="snap-hint" data-testid="snap-name" />
                        </label>
                        <label className="field grow">
                            <span>{t('snap.description')}</span>
                            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
                        </label>
                        {guest.type === 'qemu' && guest.status === 'running' && (
                            <label className="check">
                                <input type="checkbox" checked={vmstate} onChange={(e) => setVmstate(e.target.checked)} />
                                <span>{t('snap.vmstate')}</span>
                            </label>
                        )}
                        <Button type="submit" variant="primary" icon="camera" disabled={!valid || busy} testId="snap-create">
                            {t('snap.create')}
                        </Button>
                        <p id="snap-hint" className="muted small full">{t('snap.nameHint')}</p>
                    </form>
                ) : (
                    <Forbidden priv="VM.Snapshot" />
                )}
            </Card>
            <Card>
                {!list ? (
                    <Spinner />
                ) : list.length === 0 ? (
                    <Empty icon="camera" text={t('snap.none')} />
                ) : (
                    <table className="table" data-testid="snap-table">
                        <thead>
                            <tr>
                                <th>{t('snap.name')}</th>
                                <th>{t('snap.date')}</th>
                                <th>{t('snap.description')}</th>
                                <th />
                            </tr>
                        </thead>
                        <tbody>
                            {list.map((s) => (
                                <tr key={s.name}>
                                    <td>
                                        <strong>{s.name}</strong> {s.vmstate && <span className="chip chip-muted">{t('snap.withRam')}</span>}
                                    </td>
                                    <td>{fmtDate(s.snaptime, lang)}</td>
                                    <td className="muted">{s.description}</td>
                                    <td className="actions">
                                        <Button icon={guest.caps.rollback ? 'undo' : 'lock'} disabled={!guest.caps.rollback} title={guest.caps.rollback ? undefined : t('perm.short', { priv: 'VM.Snapshot.Rollback' })} onClick={() => setAsk({ kind: 'rollback', snap: s.name })} testId={`rollback-${s.name}`}>
                                            {t('snap.rollback')}
                                        </Button>
                                        <Button variant="ghost" icon={guest.caps.snapshot ? 'trash' : 'lock'} disabled={!guest.caps.snapshot} onClick={() => setAsk({ kind: 'delete', snap: s.name })} testId={`delete-${s.name}`}>
                                            {t('snap.delete')}
                                        </Button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </Card>
            {ask && (
                <Confirm
                    title={t(ask.kind === 'rollback' ? 'snap.rollbackTitle' : 'snap.deleteTitle', { name: ask.snap })}
                    text={t(ask.kind === 'rollback' ? 'snap.rollbackText' : 'snap.deleteText')}
                    action={t(ask.kind === 'rollback' ? 'snap.rollback' : 'snap.delete')}
                    danger
                    typed={ask.snap}
                    onClose={() => setAsk(null)}
                    onConfirm={() => {
                        const a = ask;
                        setAsk(null);
                        const path = `/api/guests/${guest.vmid}/snapshots/${encodeURIComponent(a.snap)}`;
                        void run(
                            `${t(a.kind === 'rollback' ? 'snap.rollback' : 'snap.delete')}: ${a.snap}`,
                            () => (a.kind === 'rollback' ? post<TaskStarted>(`${path}/rollback`, { confirm: a.snap }) : del<TaskStarted>(path, { confirm: a.snap })),
                            () => {
                                load();
                                onChange();
                            },
                        );
                    }}
                />
            )}
        </div>
    );
}

// --- backups -----------------------------------------------------------------------------

function Backups({ guest, restoreOn, onChange }: { guest: Detail; restoreOn: boolean; onChange: () => void }) {
    const { t, lang } = useI18n();
    const run = useTaskRunner();
    const [data, setData] = useState<{ storages: BackupStorage[]; backups: Backup[]; denied: string[] } | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [storage, setStorage] = useState('');
    const [mode, setMode] = useState<'snapshot' | 'suspend' | 'stop'>('snapshot');
    const [restore, setRestore] = useState<Backup | null>(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        get<{ storages: BackupStorage[]; backups: Backup[]; denied: string[] }>(`/api/guests/${guest.vmid}/backups`)
            .then((d) => {
                setData(d);
                setStorage((s) => s || d.storages[0]?.storage || '');
            })
            .catch(setError);
    }, [guest.vmid]);
    useEffect(load, [load]);

    if (error) return <ErrorNote error={error} />;
    if (!data) return <Spinner />;
    const stopped = guest.status === 'stopped';

    return (
        <div className="stack-lg">
            <Card title={t('backup.title')} lead={t('backup.lead')}>
                {!guest.caps.backup ? (
                    <Forbidden priv="VM.Backup" />
                ) : data.storages.length === 0 ? (
                    <Empty icon="archive" text={t('backup.noStorage')} />
                ) : (
                    <div className="form-row">
                        <label className="field">
                            <span>{t('backup.storage')}</span>
                            <select value={storage} onChange={(e) => setStorage(e.target.value)} data-testid="backup-storage">
                                {data.storages.map((s) => (
                                    <option key={s.storage} value={s.storage}>
                                        {s.storage} ({fmtBytes(s.avail, lang)} free)
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="field">
                            <span>{t('backup.mode')}</span>
                            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                                {(['snapshot', 'suspend', 'stop'] as const).map((m) => (
                                    <option key={m} value={m}>
                                        {t(`backup.mode.${m}` as Key)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <Button
                            variant="primary"
                            icon="archive"
                            disabled={busy || !storage}
                            testId="backup-start"
                            onClick={async () => {
                                setBusy(true);
                                await run(`${t('backup.start')}: ${guest.name}`, () => post<TaskStarted>(`/api/guests/${guest.vmid}/backups`, { storage, mode }), load);
                                setBusy(false);
                            }}
                        >
                            {t('backup.start')}
                        </Button>
                    </div>
                )}
                {data.denied.length > 0 && <p className="muted small">{t('backup.denied', { list: data.denied.join(', ') })}</p>}
            </Card>
            <Card>
                {data.backups.length === 0 ? (
                    <Empty icon="archive" text={t('backup.none')} />
                ) : (
                    <table className="table" data-testid="backup-table">
                        <thead>
                            <tr>
                                <th>{t('backup.date')}</th>
                                <th>{t('backup.storage')}</th>
                                <th>{t('backup.size')}</th>
                                <th>{t('backup.notes')}</th>
                                {restoreOn && <th />}
                            </tr>
                        </thead>
                        <tbody>
                            {data.backups.map((b) => (
                                <tr key={b.volid}>
                                    <td>
                                        {fmtDate(b.ctime, lang)} {b.protected && <span className="chip chip-muted">{t('backup.protected')}</span>}
                                    </td>
                                    <td>{b.storage}</td>
                                    <td>{fmtBytes(b.size, lang)}</td>
                                    <td className="muted">{b.notes}</td>
                                    {restoreOn && (
                                        <td className="actions">
                                            <Button
                                                icon={guest.caps.backup ? 'undo' : 'lock'}
                                                disabled={!guest.caps.backup || !stopped}
                                                title={!guest.caps.backup ? t('perm.short', { priv: 'VM.Backup' }) : stopped ? undefined : t('backup.stopFirst')}
                                                onClick={() => setRestore(b)}
                                            >
                                                {t('backup.restore')}
                                            </Button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
                {restoreOn && !stopped && data.backups.length > 0 && <p className="muted small">{t('backup.stopFirst')}</p>}
            </Card>
            {restore && (
                <Confirm
                    title={t('backup.restoreTitle', { name: guest.name })}
                    text={`${t('backup.restoreText')} (${fmtDate(restore.ctime, lang)})`}
                    action={t('backup.restore')}
                    danger
                    typed={String(guest.vmid)}
                    onClose={() => setRestore(null)}
                    onConfirm={() => {
                        const b = restore;
                        setRestore(null);
                        void run(`${t('backup.restore')}: ${guest.name}`, () => post<TaskStarted>(`/api/guests/${guest.vmid}/restore`, { volid: b.volid, confirm: String(guest.vmid) }), () => {
                            load();
                            onChange();
                        });
                    }}
                />
            )}
        </div>
    );
}

// --- media -------------------------------------------------------------------------------

function Media({ guest }: { guest: Detail }) {
    const { t, lang } = useI18n();
    const toast = useToast();
    const [data, setData] = useState<{ drives: CdromDrive[]; isos: Iso[] } | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [pick, setPick] = useState<Record<string, string>>({});
    const load = useCallback(() => {
        get<{ drives: CdromDrive[]; isos: Iso[] }>(`/api/guests/${guest.vmid}/media`).then(setData).catch(setError);
    }, [guest.vmid]);
    useEffect(load, [load]);

    const set = async (drive: string, volid: string) => {
        try {
            await post(`/api/guests/${guest.vmid}/media`, { drive, volid });
            toast('ok', t('media.done'));
            load();
        } catch (err) {
            toast('error', err instanceof ApiError && err.status === 403 ? `${t('perm.title')}: ${err.message}` : (err as Error).message);
        }
    };

    if (error) return <ErrorNote error={error} />;
    if (!data) return <Spinner />;
    return (
        <Card title={t('media.title')} lead={t('media.lead')}>
            {!guest.caps.cdrom ? (
                <Forbidden priv="VM.Config.CDROM" />
            ) : data.drives.length === 0 ? (
                <Empty icon="disc" text={t('media.noDrive')} />
            ) : (
                <div className="stack">
                    {data.drives.map((d) => {
                        const choice = pick[d.key] ?? '';
                        return (
                            <div key={d.key} className="drive" data-testid={`drive-${d.key}`}>
                                <div className="drive-head">
                                    <Icon name="disc" />
                                    <strong>{t('media.drive', { key: d.key })}</strong>
                                    <span className={d.volid ? 'chip' : 'chip chip-muted'} data-testid="drive-current">
                                        {d.volid ? d.volid.split('/').pop() : t('media.empty')}
                                    </span>
                                </div>
                                {data.isos.length === 0 ? (
                                    <p className="muted small">{t('media.noIso')}</p>
                                ) : (
                                    <div className="form-row">
                                        <label className="field grow">
                                            <span>{t('media.choose')}</span>
                                            <select value={choice} onChange={(e) => setPick({ ...pick, [d.key]: e.target.value })} data-testid="iso-select">
                                                <option value="">–</option>
                                                {data.isos.map((i) => (
                                                    <option key={i.volid} value={i.volid}>
                                                        {i.name} ({fmtBytes(i.size, lang)})
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <Button variant="primary" icon="disc" disabled={!choice} onClick={() => void set(d.key, choice)} testId="iso-insert">
                                            {t('media.insert')}
                                        </Button>
                                        <Button icon="eject" disabled={!d.volid} onClick={() => void set(d.key, '')} testId="iso-eject">
                                            {t('media.eject')}
                                        </Button>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </Card>
    );
}

// --- hardware ----------------------------------------------------------------------------

function HardwareView({ guest }: { guest: Detail }) {
    const { t, lang } = useI18n();
    const [hw, setHw] = useState<Hardware | null>(null);
    const [error, setError] = useState<unknown>(null);
    useEffect(() => {
        get<Hardware>(`/api/guests/${guest.vmid}/hardware`).then(setHw).catch(setError);
    }, [guest.vmid]);
    if (error) return <ErrorNote error={error} />;
    if (!hw) return <Spinner />;
    const mib = (n: number) => fmtBytes(n * 1024 * 1024, lang);
    const rows: [string, ReactNode][] = [
        [t('hw.cpu'), t('hw.cpuValue', { cores: hw.cores, sockets: hw.sockets })],
        ...(hw.cpu ? ([[t('hw.cpuType'), hw.cpu]] as [string, ReactNode][]) : []),
        [t('hw.memory'), mib(hw.memory)],
        ...(hw.balloon ? ([[t('hw.balloon'), mib(hw.balloon)]] as [string, ReactNode][]) : []),
        ...(hw.swap !== null ? ([[t('hw.swap'), mib(hw.swap)]] as [string, ReactNode][]) : []),
        ...(hw.ostype ? ([[t('hw.os'), hw.ostype]] as [string, ReactNode][]) : []),
        ...(hw.bios ? ([[t('hw.bios'), hw.bios]] as [string, ReactNode][]) : []),
        ...(hw.machine ? ([[t('hw.machine'), hw.machine]] as [string, ReactNode][]) : []),
    ];
    return (
        <div className="stack-lg" data-testid="hardware">
            <Card title={t('hw.title')} lead={t('hw.lead')}>
                <dl className="deflist">
                    {rows.map(([k, v]) => (
                        <div key={k}>
                            <dt>{k}</dt>
                            <dd>{v}</dd>
                        </div>
                    ))}
                </dl>
            </Card>
            <div className="two-col">
                <Card title={t('hw.disks')}>
                    <ul className="plain-list">
                        {hw.disks.map((d) => (
                            <li key={d.key}>
                                <code>{d.key}</code>
                                <span>{d.media === 'cdrom' ? 'CD/DVD' : d.storage || '–'}</span>
                                <span className="muted push">{d.size}</span>
                            </li>
                        ))}
                    </ul>
                </Card>
                <Card title={t('hw.nets')}>
                    <ul className="plain-list">
                        {hw.nets.map((n) => (
                            <li key={n.key}>
                                <code>{n.key}</code>
                                <span>
                                    {n.model} · {n.bridge}
                                    {n.ip && ` · ${n.ip}`}
                                </span>
                                <span className="muted push mono">{n.mac}</span>
                                {n.firewall && <span className="chip chip-muted">{t('hw.firewall')}</span>}
                            </li>
                        ))}
                    </ul>
                </Card>
            </div>
        </div>
    );
}

// --- tasks -------------------------------------------------------------------------------

export function Tasks({ path }: { path: string }) {
    const { t, lang } = useI18n();
    const [tasks, setTasks] = useState<Task[] | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [open, setOpen] = useState<Task | null>(null);
    const [log, setLog] = useState<string[] | null>(null);
    const load = useCallback(() => {
        get<Task[]>(path).then(setTasks).catch(setError);
    }, [path]);
    useEffect(() => {
        load();
        const timer = setInterval(() => document.visibilityState === 'visible' && load(), 5000);
        return () => clearInterval(timer);
    }, [load]);
    useEffect(() => {
        if (!open) return;
        setLog(null);
        get<{ log: string[] }>(`/api/tasks/${encodeURIComponent(open.upid)}`)
            .then((r) => setLog(r.log))
            .catch(() => setLog([]));
    }, [open]);

    if (error) return <ErrorNote error={error} />;
    if (!tasks) return <Spinner />;
    return (
        <Card>
            {tasks.length === 0 ? (
                <Empty icon="list" text={t('task.none')} />
            ) : (
                <table className="table" data-testid="task-table">
                    <thead>
                        <tr>
                            <th>{t('task.type')}</th>
                            <th>{t('task.start')}</th>
                            <th>{t('task.user')}</th>
                            <th>{t('task.status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {tasks.map((task) => (
                            <tr key={task.upid} className="clickable" onClick={() => setOpen(task)}>
                                <td>
                                    <button type="button" className="link" onClick={() => setOpen(task)}>
                                        {task.type} {task.id}
                                    </button>
                                </td>
                                <td>{fmtDate(task.starttime, lang)}</td>
                                <td className="muted">{task.user}</td>
                                <td>
                                    {task.running ? (
                                        <span className="chip">{t('task.running')}</span>
                                    ) : task.ok ? (
                                        <span className="task-ok"><Icon name="check" size={16} /> OK</span>
                                    ) : (
                                        <span className="task-bad"><Icon name="alert" size={16} /> {task.status}</span>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {open && (
                <Dialog
                    title={`${t('task.log')}: ${open.type} ${open.id}`}
                    onClose={() => setOpen(null)}
                    footer={<Button onClick={() => setOpen(null)}>{t('action.close')}</Button>}
                >
                    {log === null ? <Spinner /> : <pre className="log">{log.join('\n')}</pre>}
                </Dialog>
            )}
        </Card>
    );
}
