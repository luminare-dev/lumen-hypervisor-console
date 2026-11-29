// Small UI parts: icons, buttons, dialogs, toasts, status badge, meters, permission states.

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from './api.ts';
import { useI18n } from './i18n.tsx';
import type { Key, Lang } from './i18n.tsx';

// --- icons (24px stroke icons, drawn for this app) -------------------------------------------

const PATHS: Record<string, string> = {
    play: 'M8 5.5v13l10.5-6.5z',
    power: 'M12 3v8M6.4 6.6a8 8 0 1 0 11.2 0',
    reboot: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5',
    stop: 'M7 7h10v10H7z',
    reset: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4.5h4.5M12 9v3l2 2',
    terminal: 'M4 5h16v14H4zM8 10l2.5 2L8 14M12.5 14H16',
    camera: 'M4 8h3l1.5-2h7L17 8h3v11H4zM12 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    archive: 'M4 5h16v4H4zM5.5 9v10h13V9M10 13h4',
    disc: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
    chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
    list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    chart: 'M4 19V5M4 19h16M8 15l3-4 3 2 4-6',
    lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
    back: 'M15 5l-7 7 7 7',
    logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
    sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
    x: 'M6 6l12 12M18 6L6 18',
    refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5',
    trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
    undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
    eject: 'M12 5l7 8H5zM5 17h14v2H5z',
    expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
    keyboard: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
    server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
    box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
};

export function Icon({ name, size = 18 }: { name: keyof typeof PATHS | string; size?: number }) {
    return (
        <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={PATHS[name] ?? ''} fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

// --- formatting ----------------------------------------------------------------------------

export function fmtBytes(n: number, lang: Lang): string {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const v = n / 1024 ** i;
    return `${v.toLocaleString(lang, { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
}

export function fmtPercent(v: number, lang: Lang): string {
    return `${(v * 100).toLocaleString(lang, { maximumFractionDigits: v < 0.1 ? 1 : 0 })} %`;
}

export function fmtDate(unix: number, lang: Lang): string {
    if (!unix) return '–';
    return new Date(unix * 1000).toLocaleString(lang === 'de' ? 'de-AT' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function useUptime() {
    const { t } = useI18n();
    return (s: number) => {
        if (!s) return '–';
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        if (d > 0) return `${t('time.days', { n: d })} ${t('time.hours', { n: h })}`;
        if (h > 0) return `${t('time.hours', { n: h })} ${t('time.minutes', { n: m })}`;
        return t('time.minutes', { n: Math.max(1, m) });
    };
}

// --- basic parts ---------------------------------------------------------------------------

export function StatusBadge({ status }: { status: string }) {
    const { t } = useI18n();
    const known = ['running', 'stopped', 'paused'].includes(status) ? status : 'unknown';
    return (
        <span className={`status status-${known}`}>
            <span className="status-dot" aria-hidden="true" />
            {t(`status.${known}` as Key)}
        </span>
    );
}

export function Meter({ value, label, detail }: { value: number; label: string; detail: string }) {
    const pct = Math.max(0, Math.min(1, value));
    const level = pct > 0.9 ? 'high' : pct > 0.75 ? 'mid' : 'ok';
    return (
        <div className="meter">
            <div className="meter-head">
                <span>{label}</span>
                <span className="meter-detail">{detail}</span>
            </div>
            <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
                <div className={`meter-fill meter-${level}`} style={{ width: `${pct * 100}%` }} />
            </div>
        </div>
    );
}

export function Button({
    children,
    icon,
    variant = 'secondary',
    disabled,
    title,
    onClick,
    type = 'button',
    testId,
}: {
    children?: ReactNode;
    icon?: string;
    variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
    disabled?: boolean;
    title?: string;
    onClick?: () => void;
    type?: 'button' | 'submit';
    testId?: string;
}) {
    return (
        <button type={type} className={`btn btn-${variant}`} disabled={disabled} title={title} onClick={onClick} data-testid={testId}>
            {icon && <Icon name={icon} />}
            {children && <span>{children}</span>}
        </button>
    );
}

export function Spinner() {
    return <span className="spinner" role="status" aria-label="…" />;
}

export function Card({ title, lead, children, actions }: { title?: string; lead?: string; children: ReactNode; actions?: ReactNode }) {
    return (
        <section className="card">
            {(title || actions) && (
                <header className="card-head">
                    <div>
                        {title && <h2>{title}</h2>}
                        {lead && <p className="muted">{lead}</p>}
                    </div>
                    {actions && <div className="card-actions">{actions}</div>}
                </header>
            )}
            {children}
        </section>
    );
}

/** The clear "no permission" state for a whole panel. */
export function Forbidden({ priv, message }: { priv: string; message?: string }) {
    const { t } = useI18n();
    return (
        <div className="state state-forbidden" data-testid="forbidden">
            <div className="state-icon">
                <Icon name="lock" size={22} />
            </div>
            <div>
                <h3>{t('perm.title')}</h3>
                <p>{t('perm.text', { priv })}</p>
                {message && <p className="muted small">{t('perm.pve', { message })}</p>}
            </div>
        </div>
    );
}

export function Empty({ icon, title, text }: { icon: string; title?: string; text: string }) {
    return (
        <div className="state">
            <div className="state-icon">
                <Icon name={icon} size={22} />
            </div>
            <div>
                {title && <h3>{title}</h3>}
                <p className="muted">{text}</p>
            </div>
        </div>
    );
}

export function ErrorNote({ error }: { error: unknown }) {
    const { t } = useI18n();
    if (error instanceof ApiError && error.status === 403) return <Forbidden priv="?" message={error.message} />;
    const message = error instanceof ApiError && error.status === 0 ? t('error.network') : t('error.generic', { message: (error as Error)?.message ?? String(error) });
    return (
        <div className="note note-danger" role="alert">
            <Icon name="alert" />
            <span>{message}</span>
        </div>
    );
}

// --- dialog --------------------------------------------------------------------------------

export function Dialog({ title, children, onClose, footer }: { title: string; children: ReactNode; onClose: () => void; footer: ReactNode }) {
    const ref = useRef<HTMLDialogElement>(null);
    const id = useId();
    useEffect(() => {
        const d = ref.current;
        if (d && !d.open) d.showModal();
        return () => d?.close();
    }, []);
    return (
        <dialog ref={ref} className="dialog" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}>
            <h2 id={id}>{title}</h2>
            <div className="dialog-body">{children}</div>
            <div className="dialog-foot">{footer}</div>
        </dialog>
    );
}

/** Confirmation; with `typed`, the user must type that word before the button works. */
export function Confirm({
    title,
    text,
    action,
    danger,
    typed,
    onConfirm,
    onClose,
}: {
    title: string;
    text: string;
    action: string;
    danger?: boolean;
    typed?: string;
    onConfirm: () => void;
    onClose: () => void;
}) {
    const { t } = useI18n();
    const [value, setValue] = useState('');
    const ok = !typed || value === typed;
    return (
        <Dialog
            title={title}
            onClose={onClose}
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        {t('action.cancel')}
                    </Button>
                    <Button variant={danger ? 'danger' : 'primary'} disabled={!ok} onClick={onConfirm} testId="confirm">
                        {action}
                    </Button>
                </>
            }
        >
            <p>{text}</p>
            {typed && (
                <label className="field">
                    <span>{t('typed.label', { word: typed })}</span>
                    <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus autoComplete="off" spellCheck={false} data-testid="typed" />
                </label>
            )}
        </Dialog>
    );
}

// --- toasts --------------------------------------------------------------------------------

interface Toast {
    id: number;
    kind: 'ok' | 'error' | 'info';
    text: string;
}

const ToastContext = createContext<(kind: Toast['kind'], text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const seq = useRef(0);
    const push = useCallback((kind: Toast['kind'], text: string) => {
        const id = ++seq.current;
        setToasts((list) => [...list.slice(-3), { id, kind, text }]);
        setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), kind === 'error' ? 9000 : 5000);
    }, []);
    return (
        <ToastContext.Provider value={push}>
            {children}
            <div className="toasts" role="status" aria-live="polite">
                {toasts.map((x) => (
                    <div key={x.id} className={`toast toast-${x.kind}`}>
                        <Icon name={x.kind === 'ok' ? 'check' : x.kind === 'error' ? 'alert' : 'refresh'} />
                        <span>{x.text}</span>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}
