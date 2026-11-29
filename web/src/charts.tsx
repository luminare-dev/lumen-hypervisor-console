// Resource graphs (rrddata) as small SVG line charts: one measure per chart, at most two series
// (validated colour pair, legend + direct label), recessive grid, crosshair tooltip and a table view.

import { useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { useI18n } from './i18n.tsx';

export interface Series {
    label: string;
    /** CSS colour: var(--chart-1) or var(--chart-2). */
    color: string;
    values: (number | null)[];
}

const W = 560;
const H = 180;
const PAD = { top: 12, right: 64, bottom: 24, left: 52 };

function niceMax(v: number): number {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
    return 10 * p;
}

export function LineChart({
    title,
    times,
    series,
    format,
    max,
    testId,
}: {
    title: string;
    times: number[];
    series: Series[];
    format: (v: number) => string;
    max?: number;
    testId?: string;
}) {
    const { t, lang } = useI18n();
    const [hover, setHover] = useState<number | null>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    const n = times.length;
    const yMax = useMemo(() => {
        if (max !== undefined) return max;
        let m = 0;
        for (const s of series) for (const v of s.values) if (v !== null && v > m) m = v;
        return niceMax(m * 1.1);
    }, [series, max]);
    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (n <= 1 ? 0 : (i / (n - 1)) * iw);
    const y = (v: number) => PAD.top + ih - (Math.min(v, yMax) / yMax) * ih;
    const timeLabel = (ts: number) =>
        new Date(ts * 1000).toLocaleString(lang === 'de' ? 'de-AT' : 'en-GB', { hour: '2-digit', minute: '2-digit', ...(times.length && times[n - 1]! - times[0]! > 86400 * 1.5 ? { day: '2-digit', month: '2-digit' } : {}) });

    const paths = series.map((s) => {
        let d = '';
        let pen = false;
        s.values.forEach((v, i) => {
            if (v === null) {
                pen = false;
                return;
            }
            d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
            pen = true;
        });
        return d;
    });

    const onMove = (e: PointerEvent<SVGSVGElement>) => {
        const svg = svgRef.current;
        if (!svg || n === 0) return;
        const rect = svg.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * W;
        const i = Math.round(((px - PAD.left) / iw) * (n - 1));
        setHover(Math.max(0, Math.min(n - 1, i)));
    };

    if (n === 0) {
        return (
            <figure className="chart">
                <figcaption>{title}</figcaption>
                <p className="muted small">{t('chart.empty')}</p>
            </figure>
        );
    }

    const ticks = [0, 0.5, 1].map((f) => f * yMax);
    const lastIdx = (vals: (number | null)[]) => {
        for (let i = vals.length - 1; i >= 0; i--) if (vals[i] !== null) return i;
        return -1;
    };
    const hoverX = hover !== null ? x(hover) : 0;

    return (
        <figure className="chart" data-testid={testId}>
            <figcaption>
                <span>{title}</span>
                {series.length > 1 && (
                    <span className="legend">
                        {series.map((s) => (
                            <span key={s.label} className="legend-item">
                                <span className="legend-swatch" style={{ background: s.color }} />
                                {s.label}
                            </span>
                        ))}
                    </span>
                )}
            </figcaption>
            <div className="chart-frame">
                <svg
                    ref={svgRef}
                    viewBox={`0 0 ${W} ${H}`}
                    role="img"
                    aria-label={title}
                    onPointerMove={onMove}
                    onPointerLeave={() => setHover(null)}
                >
                    {ticks.map((v) => (
                        <g key={v}>
                            <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} />
                            <text className="axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                                {format(v)}
                            </text>
                        </g>
                    ))}
                    <text className="axis" x={PAD.left} y={H - 6}>
                        {timeLabel(times[0] ?? 0)}
                    </text>
                    <text className="axis" x={W - PAD.right} y={H - 6} textAnchor="end">
                        {timeLabel(times[n - 1] ?? 0)}
                    </text>
                    {paths.map((d, i) => (
                        <path key={series[i]?.label} d={d} fill="none" stroke={series[i]?.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    ))}
                    {series.length > 1 &&
                        series.map((s) => {
                            const li = lastIdx(s.values);
                            if (li < 0) return null;
                            return (
                                <text key={s.label} className="direct-label" x={x(li) + 6} y={y(s.values[li] ?? 0) + 4}>
                                    {s.label}
                                </text>
                            );
                        })}
                    {hover !== null && (
                        <g>
                            <line className="crosshair" x1={hoverX} x2={hoverX} y1={PAD.top} y2={PAD.top + ih} />
                            {series.map((s) => {
                                const v = s.values[hover];
                                return v === null || v === undefined ? null : (
                                    <circle key={s.label} cx={hoverX} cy={y(v)} r={4} fill={s.color} className="dot" />
                                );
                            })}
                        </g>
                    )}
                </svg>
                {hover !== null && (
                    <div className="tooltip" style={{ left: `${(hoverX / W) * 100}%` }}>
                        <div className="tooltip-time">{timeLabel(times[hover] ?? 0)}</div>
                        {series.map((s) => (
                            <div key={s.label} className="tooltip-row">
                                <span className="legend-swatch" style={{ background: s.color }} />
                                <span>{s.label}</span>
                                <strong>{s.values[hover] === null ? '–' : format(s.values[hover] ?? 0)}</strong>
                            </div>
                        ))}
                    </div>
                )}
            </div>
            <details className="chart-table">
                <summary>{t('chart.table')}</summary>
                <table>
                    <thead>
                        <tr>
                            <th>{t('chart.time')}</th>
                            {series.map((s) => (
                                <th key={s.label}>{s.label}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {times.map((ts, i) => (
                            <tr key={ts}>
                                <td>{timeLabel(ts)}</td>
                                {series.map((s) => (
                                    <td key={s.label}>{s.values[i] === null ? '–' : format(s.values[i] ?? 0)}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </details>
        </figure>
    );
}
