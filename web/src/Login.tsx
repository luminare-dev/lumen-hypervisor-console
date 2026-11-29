import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { LoginResponse, Realm, TfaMethod } from '../../src/shared/api.ts';
import { ApiError, get, post } from './api.ts';
import type { Session } from './api.ts';
import { useI18n } from './i18n.tsx';
import { Button, Icon } from './ui.tsx';
import { BrandMark, Prefs } from './shell.tsx';

export function Login({ onSession, notice }: { onSession: (s: Session) => void; notice: string }) {
    const { t } = useI18n();
    const [realms, setRealms] = useState<Realm[]>([]);
    const [realm, setRealm] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [methods, setMethods] = useState<TfaMethod[] | null>(null);
    const [method, setMethod] = useState<TfaMethod>('totp');
    const [code, setCode] = useState('');
    const [error, setError] = useState(notice);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        get<Realm[]>('/api/realms')
            .then((list) => {
                setRealms(list);
                setRealm((list.find((r) => r.default) ?? list[0])?.realm ?? '');
            })
            .catch(() => setError(t('error.network')));
    }, [t]);

    const fail = (err: unknown, fallback: string) => {
        if (err instanceof ApiError && (err.status === 429 || err.status === 403)) setError(err.message);
        else if (err instanceof ApiError && err.status === 0) setError(t('error.network'));
        else setError(fallback);
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const r = await post<LoginResponse>('/api/login', { username: username.trim(), password, realm });
            setPassword('');
            if (r.status === 'ok') onSession(r.session as Session);
            else {
                setMethods(r.methods);
                setMethod(r.methods[0] ?? 'totp');
            }
        } catch (err) {
            fail(err, t('login.failed'));
        } finally {
            setBusy(false);
        }
    };

    const verify = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const r = await post<LoginResponse>('/api/login/tfa', { method, code: code.trim() });
            if (r.status === 'ok') onSession(r.session as Session);
        } catch (err) {
            setCode('');
            if (err instanceof ApiError && err.status === 401 && /start again|expired/.test(err.message)) {
                setMethods(null);
                setError(t('login.failed'));
            } else fail(err, t('login.wrongCode'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="login">
            <div className="login-glow" aria-hidden="true" />
            <div className="login-panel">
                <div className="login-brand">
                    <BrandMark />
                    <div>
                        <div className="brand-name">{t('product')}</div>
                        <div className="muted small">{t('byline')}</div>
                    </div>
                </div>
                {methods === null ? (
                    <form onSubmit={submit} className="stack" aria-labelledby="login-title">
                        <div>
                            <h1 id="login-title">{t('login.title')}</h1>
                            <p className="muted">{t('login.lead')}</p>
                        </div>
                        <label className="field">
                            <span>{t('login.username')}</span>
                            <input name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required />
                        </label>
                        <label className="field">
                            <span>{t('login.password')}</span>
                            <input name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
                        </label>
                        <label className="field">
                            <span>{t('login.realm')}</span>
                            <select name="realm" value={realm} onChange={(e) => setRealm(e.target.value)}>
                                {realms.map((r) => (
                                    <option key={r.realm} value={r.realm}>
                                        {r.comment ? `${r.comment} (${r.realm})` : r.realm}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {error && (
                            <div className="note note-danger" role="alert">
                                <Icon name="alert" />
                                <span>{error}</span>
                            </div>
                        )}
                        <Button type="submit" variant="primary" disabled={busy || !realm}>
                            {t('login.submit')}
                        </Button>
                    </form>
                ) : (
                    <form onSubmit={verify} className="stack" aria-labelledby="tfa-title">
                        <div>
                            <h1 id="tfa-title">{t('login.tfaTitle')}</h1>
                            <p className="muted">{method === 'recovery' ? t('login.recoveryLead') : t('login.tfaLead')}</p>
                        </div>
                        <label className="field">
                            <span>{method === 'recovery' ? t('login.recoveryKey') : t('login.code')}</span>
                            <input
                                name="code"
                                value={code}
                                onChange={(e) => setCode(e.target.value)}
                                autoComplete="one-time-code"
                                inputMode={method === 'totp' ? 'numeric' : 'text'}
                                autoFocus
                                required
                            />
                        </label>
                        {error && (
                            <div className="note note-danger" role="alert">
                                <Icon name="alert" />
                                <span>{error}</span>
                            </div>
                        )}
                        <Button type="submit" variant="primary" disabled={busy}>
                            {t('login.verify')}
                        </Button>
                        <div className="row-between">
                            {methods.includes('recovery') && methods.length > 1 && (
                                <button type="button" className="link" onClick={() => setMethod(method === 'recovery' ? (methods[0] ?? 'totp') : 'recovery')}>
                                    {method === 'recovery' ? t('login.useTotp') : t('login.useRecovery')}
                                </button>
                            )}
                            <button type="button" className="link" onClick={() => { setMethods(null); setCode(''); setError(''); }}>
                                {t('login.back')}
                            </button>
                        </div>
                    </form>
                )}
                <div className="login-foot">
                    <Prefs compact />
                    <p className="muted small">{t('notAffiliated')}</p>
                </div>
            </div>
        </div>
    );
}
