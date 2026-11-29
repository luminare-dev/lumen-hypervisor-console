// Types for the parts of noVNC's RFB class this app uses (noVNC ships no type definitions).
declare module '@novnc/novnc' {
    export interface RfbOptions {
        credentials?: { password?: string; username?: string; target?: string };
        wsProtocols?: string[];
        shared?: boolean;
    }
    export default class RFB extends EventTarget {
        constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RfbOptions);
        scaleViewport: boolean;
        resizeSession: boolean;
        viewOnly: boolean;
        background: string;
        disconnect(): void;
        sendCredentials(credentials: { password?: string }): void;
        sendCtrlAltDel(): void;
        focus(): void;
    }
}
