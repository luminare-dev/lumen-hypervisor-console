import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, get, post, setCsrf } from './api.ts';
import type { Session } from './api.ts';
import { GuestDetail, Tasks } from './GuestDetail.tsx';
import type { Tab } from './GuestDetail.tsx';
import { GuestList } from './GuestList.tsx';
import { I18nContext, detectLang, translate } from './i18n.tsx';
import type { I18n, Lang } from './i18n.tsx';
import { Login } from './Login.tsx';
import { BrandMark, Prefs, PrefsContext } from './shell.tsx';
import { applyTheme, resolvedMode, savedMode, savedPreset } from './theme.ts';
import type { Mode, PresetName } from './theme.ts';
import { Icon, Spinner, ToastProvider } from './ui.tsx';

type Route = { page: 'guests' } | { page: 'guest'; vmid: number; tab: Tab } | { page: 'tasks' };

function parseHash(hash: string): Route {
    const m = /^#\/g\/(\d{3,9})(?:\/(\w+))?$/.exec(hash);
    if (m) return { page: 'guest', vmid: Number(m[1]), tab: (m[2] ?? 'overview') as Tab };
    if (hash === '#/tasks') return { page: 'tasks' };
    return { page: 'guests' };
}

function useHashRoute(): Route {
    const [hash, setHash] = useState(window.location.hash);
    useEffect(() => {
        const on = () => setHash(window.location.hash);
        window.addEventListener('hashchange', on);
        return () => window.removeEventListener('hashchange', on);
    }, []);
    return parseHash(hash);
}

export function App() {
    const [lang, setLangState] = useState<Lang>(detectLang);
    const [mode, setMode] = useState<Mode>(savedMode);
    const [preset, setPreset] = useState<PresetName>(savedPreset);
    const [actual, setActual] = useState(resolvedMode(mode));
    const [session, setSession] = useState<Session | null | undefined>(undefined);
    const [notice, setNotice] = useState('');

    useEffect(() => {
        applyTheme(mode, preset);
        setActual(resolvedMode(mode));
        if (mode !== 'system') return;
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        const on = () => {
            applyTheme(mode, preset);
            setActual(resolvedMode(mode));
        };
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, [mode, preset]);

    useEffect(() => {
        document.documentElement.lang = lang;
    }, [lang]);

    const i18n: I18n = useMemo(
        () => ({
            lang,
            t: (key, vars) => translate(lang, key, vars),
            setLang: (l: Lang) => {
                setLangState(l);
                try {
                    localStorage.setItem('lumen-lang', l);
                } catch {
                    /* storage blocked */
                }
            },
        }),
        [lang],
    );

    const begin = useCallback((s: Session) => {
        setCsrf(s.csrf);
        setNotice('');
        setSession(s);
    }, []);

    useEffect(() => {
        get<Session>('/api/session')
            .then(begin)
            .catch((err) => {
                setSession(null);
                if (!(err instanceof ApiError && err.status === 401)) setNotice(translate(lang, 'error.network'));
            });
        const onOut = () => {
            setSession((s) => {
                if (s) setNotice(translate(lang, 'error.loggedOut'));
                return null;
            });
        };
        window.addEventListener('lumen:logged-out', onOut);
        return () => window.removeEventListener('lumen:logged-out', onOut);
    }, []);

    const prefs = { mode, preset, actual, setMode, setPreset };

    return (
        <I18nContext.Provider value={i18n}>
            <PrefsContext.Provider value={prefs}>
                <ToastProvider>
                    {session === undefined ? (
                        <div className="center full">
                            <Spinner />
                        </div>
                    ) : session === null ? (
                        <Login onSession={begin} notice={notice} />
                    ) : (
                        <Shell session={session} onLogout={() => setSession(null)} />
                    )}
                </ToastProvider>
            </PrefsContext.Provider>
        </I18nContext.Provider>
    );
}

function Shell({ session, onLogout }: { session: Session; onLogout: () => void }) {
    const route = useHashRoute();
    const [menu, setMenu] = useState(false);
    return (
        <I18nContext.Consumer>
            {({ t }) => (
                <div className="app">
                    <header className="appbar">
                        <a className="appbar-brand" href="#/">
                            <BrandMark />
                            <span className="brand-name">{t('product')}</span>
                        </a>
                        <nav className="appbar-nav">
                            <a href="#/" className={route.page !== 'tasks' ? 'active' : ''}>
                                <Icon name="server" size={16} />
                                <span>{t('nav.guests')}</span>
                            </a>
                            <a href="#/tasks" className={route.page === 'tasks' ? 'active' : ''} data-testid="nav-tasks">
                                <Icon name="list" size={16} />
                                <span>{t('nav.tasks')}</span>
                            </a>
                        </nav>
                        <div className="appbar-user">
                            <button type="button" className="user-button" onClick={() => setMenu(!menu)} aria-expanded={menu} data-testid="user-menu">
                                <span className="avatar" aria-hidden="true">{session.user.slice(0, 1).toUpperCase()}</span>
                                <span className="user-name">{session.user}</span>
                            </button>
                            {menu && (
                                <div className="menu" role="menu">
                                    <div className="menu-section">
                                        <span className="menu-label">{t('nav.settings')}</span>
                                        <Prefs />
                                    </div>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="menu-item"
                                        data-testid="logout"
                                        onClick={async () => {
                                            try {
                                                await post('/api/logout');
                                            } finally {
                                                onLogout();
                                            }
                                        }}
                                    >
                                        <Icon name="logout" /> {t('nav.logout')}
                                    </button>
                                </div>
                            )}
                        </div>
                    </header>
                    <main className="main" onClick={() => menu && setMenu(false)}>
                        {route.page === 'guests' && <GuestList />}
                        {route.page === 'guest' && <GuestDetail key={route.vmid} vmid={route.vmid} tab={route.tab} session={session} />}
                        {route.page === 'tasks' && (
                            <div className="page">
                                <header className="page-head">
                                    <div>
                                        <h1>{t('tasks.title')}</h1>
                                        <p className="muted">{t('tasks.lead')}</p>
                                    </div>
                                </header>
                                <Tasks path="/api/tasks" />
                            </div>
                        )}
                    </main>
                    <footer className="footer muted small">
                        <span>{t('byline')}</span>
                        <span>{t('notAffiliated')}</span>
                    </footer>
                </div>
            )}
        </I18nContext.Consumer>
    );
}
