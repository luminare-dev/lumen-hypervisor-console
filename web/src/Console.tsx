// VM consoles with noVNC, container consoles with xterm.js. Both go through the console
// server's own WebSocket (/api/console/<one-time id>), never directly to PVE.

import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { ConsoleTicket, GuestDetail } from '../../src/shared/api.ts';
import { ApiError, consoleSocketUrl, post } from './api.ts';
import { useI18n } from './i18n.tsx';
import type { Key } from './i18n.tsx';
import { Button, ErrorNote, Forbidden } from './ui.tsx';

type State = 'connecting' | 'connected' | 'disconnected';

export function ConsoleView({ guest }: { guest: GuestDetail }) {
    const { t } = useI18n();
    const [state, setState] = useState<State>('connecting');
    const [error, setError] = useState<unknown>(null);
    const [attempt, setAttempt] = useState(0);
    const screen = useRef<HTMLDivElement>(null);
    const rfbRef = useRef<RFB | null>(null);

    useEffect(() => {
        const el = screen.current;
        if (!el) return;
        let closed = false;
        let cleanup = () => {};
        setState('connecting');
        setError(null);
        post<ConsoleTicket>(`/api/guests/${guest.vmid}/console`, {})
            .then((ticket) => {
                if (closed) return;
                const url = consoleSocketUrl(ticket.id);
                if (ticket.kind === 'vnc') cleanup = startVnc(el, url, ticket.password, setState, rfbRef);
                else cleanup = startTerm(el, url, setState);
            })
            .catch((err) => {
                setError(err);
                setState('disconnected');
            });
        return () => {
            closed = true;
            cleanup();
        };
    }, [guest.vmid, attempt]);

    const fullscreen = useCallback(() => {
        void screen.current?.requestFullscreen?.();
    }, []);

    if (error instanceof ApiError && error.status === 403) return <Forbidden priv="VM.Console" message={error.message} />;

    return (
        <div className="console" data-testid="console">
            <div className="console-bar">
                <span className={`console-state console-${state}`} data-testid="console-state">
                    <span className="status-dot" aria-hidden="true" />
                    {t(`console.${state}` as Key)}
                </span>
                <div className="console-actions">
                    {guest.type === 'qemu' && (
                        <Button icon="keyboard" disabled={state !== 'connected'} onClick={() => rfbRef.current?.sendCtrlAltDel()}>
                            {t('console.cad')}
                        </Button>
                    )}
                    <Button icon="expand" onClick={fullscreen}>
                        {t('console.fullscreen')}
                    </Button>
                    <Button icon="refresh" onClick={() => setAttempt((a) => a + 1)} testId="console-reconnect">
                        {t('console.reconnect')}
                    </Button>
                </div>
            </div>
            {error !== null && <ErrorNote error={error} />}
            <div ref={screen} className={`console-screen console-${guest.type === 'qemu' ? 'vnc' : 'term'}`} data-testid="console-screen" />
        </div>
    );
}

function startVnc(el: HTMLElement, url: string, password: string, setState: (s: State) => void, ref: { current: RFB | null }): () => void {
    el.replaceChildren();
    const rfb = new RFB(el, url, { credentials: { password }, wsProtocols: ['binary'] });
    rfb.scaleViewport = true;
    rfb.resizeSession = false;
    rfb.background = 'transparent';
    rfb.addEventListener('connect', () => setState('connected'));
    rfb.addEventListener('disconnect', () => setState('disconnected'));
    rfb.addEventListener('credentialsrequired', () => rfb.sendCredentials({ password }));
    ref.current = rfb;
    return () => {
        ref.current = null;
        try {
            rfb.disconnect();
        } catch {
            /* already closed */
        }
    };
}

/**
 * PVE's termproxy protocol: the server answers "OK" after the login line (sent by the console
 * server), then raw output; input is "0:<byte length>:<data>", resize "1:<cols>:<rows>:", ping "2".
 */
function startTerm(el: HTMLElement, url: string, setState: (s: State) => void): () => void {
    el.replaceChildren();
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
    const term = new Terminal({
        cursorBlink: true,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 14,
        theme: {
            background: color('--console-bg', '#060B17'),
            foreground: color('--console-fg', '#F3F6FB'),
            cursor: color('--lumen-accent', '#5BDFFF'),
        },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    const ws = new WebSocket(url, ['binary']);
    ws.binaryType = 'arraybuffer';
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    let ready = false;
    const send = (s: string) => ws.readyState === WebSocket.OPEN && ws.send(s);
    const resize = () => {
        fit.fit();
        if (ready) send(`1:${term.cols}:${term.rows}:`);
    };
    ws.onmessage = (e) => {
        let text = typeof e.data === 'string' ? e.data : dec.decode(new Uint8Array(e.data as ArrayBuffer), { stream: true });
        if (!ready) {
            if (!text.startsWith('OK')) {
                ws.close();
                return;
            }
            ready = true;
            setState('connected');
            text = text.slice(2);
            resize();
            term.focus();
        }
        if (text) term.write(text);
    };
    ws.onclose = () => setState('disconnected');
    const input = term.onData((data) => send(`0:${enc.encode(data).length}:${data}`));
    const ping = setInterval(() => send('2'), 30_000);
    const observer = new ResizeObserver(() => resize());
    observer.observe(el);
    return () => {
        clearInterval(ping);
        observer.disconnect();
        input.dispose();
        ws.close();
        term.dispose();
    };
}
