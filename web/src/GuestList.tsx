import { useEffect, useMemo, useState } from 'react';
import type { Guest } from '../../src/shared/api.ts';
import { get } from './api.ts';
import { useI18n } from './i18n.tsx';
import type { Key } from './i18n.tsx';
import { Empty, ErrorNote, Icon, Meter, Spinner, StatusBadge, fmtBytes, fmtPercent, useUptime } from './ui.tsx';

type Filter = 'all' | 'running' | 'stopped';

export function GuestList() {
    const { t, lang } = useI18n();
    const uptime = useUptime();
    const [guests, setGuests] = useState<Guest[] | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<Filter>('all');

    useEffect(() => {
        let alive = true;
        const load = () =>
            get<Guest[]>('/api/guests')
                .then((g) => {
                    if (!alive) return;
                    setGuests(g);
                    setError(null);
                })
                .catch((e) => alive && setError(e));
        void load();
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') void load();
        }, 10_000);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, []);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        return (guests ?? []).filter((g) => {
            if (filter === 'running' && g.status !== 'running') return false;
            if (filter === 'stopped' && g.status === 'running') return false;
            if (!q) return true;
            return [g.name, String(g.vmid), g.node, g.pool, ...g.tags].some((s) => s.toLowerCase().includes(q));
        });
    }, [guests, query, filter]);

    if (error && !guests) return <ErrorNote error={error} />;
    if (!guests) return <div className="center"><Spinner /></div>;

    const counts = { all: guests.length, running: guests.filter((g) => g.status === 'running').length, stopped: guests.filter((g) => g.status !== 'running').length };

    return (
        <div className="page">
            <header className="page-head">
                <div>
                    <h1>{t('guests.title')}</h1>
                    <p className="muted">{t('guests.lead', { count: guests.length })}</p>
                </div>
            </header>
            {guests.length === 0 ? (
                <Empty icon="server" title={t('guests.emptyTitle')} text={t('guests.emptyText')} />
            ) : (
                <>
                    <div className="toolbar">
                        <label className="search">
                            <Icon name="search" />
                            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('guests.search')} aria-label={t('guests.search')} />
                        </label>
                        <div className="segmented" role="radiogroup">
                            {(['all', 'running', 'stopped'] as Filter[]).map((f) => (
                                <button key={f} type="button" role="radio" aria-checked={filter === f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                                    {t(`guests.${f}` as Key)} <span className="count">{counts[f]}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                    {shown.length === 0 ? (
                        <p className="muted">{t('guests.noMatch')}</p>
                    ) : (
                        <ul className="guest-grid" data-testid="guest-list">
                            {shown.map((g) => {
                                const running = g.status === 'running';
                                return (
                                    <li key={g.vmid}>
                                        <a className="guest-card" href={`#/g/${g.vmid}`} data-testid={`guest-${g.vmid}`}>
                                            <div className="guest-card-head">
                                                <span className={`guest-type guest-type-${g.type}`} title={g.type === 'qemu' ? t('guest.vm') : t('guest.ct')}>
                                                    <Icon name={g.type === 'qemu' ? 'server' : 'box'} />
                                                </span>
                                                <div className="guest-title">
                                                    <strong>{g.name}</strong>
                                                    <span className="muted small">
                                                        {g.type === 'qemu' ? t('guest.vm') : t('guest.ct')} {g.vmid} · {g.node}
                                                    </span>
                                                </div>
                                                <StatusBadge status={g.status} />
                                            </div>
                                            <Meter label={t('guest.cpu')} value={running ? g.cpu : 0} detail={running ? `${fmtPercent(g.cpu, lang)} · ${g.maxcpu}` : '–'} />
                                            <Meter
                                                label={t('guest.memory')}
                                                value={running && g.maxmem ? g.mem / g.maxmem : 0}
                                                detail={running ? `${fmtBytes(g.mem, lang)} / ${fmtBytes(g.maxmem, lang)}` : fmtBytes(g.maxmem, lang)}
                                            />
                                            <div className="guest-card-foot">
                                                {g.pool && <span className="chip">{g.pool}</span>}
                                                {g.tags.filter((tag) => tag !== g.pool).map((tag) => (
                                                    <span key={tag} className="chip chip-muted">{tag}</span>
                                                ))}
                                                <span className="muted small push">{running ? `${t('guest.uptime')} ${uptime(g.uptime)}` : ''}</span>
                                            </div>
                                        </a>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </>
            )}
        </div>
    );
}
