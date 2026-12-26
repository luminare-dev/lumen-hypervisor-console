// Small UI parts: icons, buttons, dialogs, toasts, status badge, meters, permission states.

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from './api.ts';
import { useI18n } from './i18n.tsx';
import type { Key, Lang } from './i18n.tsx';

// --- icons (Lumen Icons font glyphs) -------------------------------------------------------

const GLYPHS: Record<string, string> = {
    play: 'play',
    power: 'power',
    reboot: 'refresh',
    stop: 'stop',
    reset: 'reset',
    terminal: 'terminal',
    camera: 'camera',
    archive: 'archive',
    disc: 'vinyl',
    chip: 'cpu',
    list: 'list',
    chart: 'chart-line',
    lock: 'lock',
    search: 'search',
    back: 'chevron-left',
    logout: 'log-out',
    sun: 'sun',
    moon: 'moon',
    check: 'check',
    alert: 'warning',
    x: 'x',
    refresh: 'refresh',
    trash: 'trash',
    undo: 'history',
    eject: 'upload',
    expand: 'fullscreen',
    keyboard: 'command',
    server: 'server',
    box: 'package',
    settings: 'settings',
};

export function Icon({ name, size = 18 }: { name: keyof typeof GLYPHS | string; size?: number }) {
    const glyph = GLYPHS[name] ?? name;
    const solid = name === 'play' ? ' li-solid' : '';
    return <span className={`icon li li-${glyph}${solid}`} style={{ fontSize: size }} aria-hidden="true" />;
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
