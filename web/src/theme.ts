// Lumen look: the shared token core (lumen/core.ts, a locked copy from the Hydrodactyl theme)
// compiles a preset to CSS variables; the user picks dark, light or system and a preset.

import { compile, layoutAttributes, normalize } from './lumen/core.ts';
import type { Tokens } from './lumen/core.ts';
import aurora from './lumen/presets/aurora.json';
import contrast from './lumen/presets/contrast.json';
import graphite from './lumen/presets/graphite.json';
import luminare from './lumen/presets/luminare.json';

export type Mode = 'system' | 'dark' | 'light';
export const PRESETS = { luminare, graphite, aurora, contrast } as const;
export type PresetName = keyof typeof PRESETS;

const base = normalize(luminare, luminare as unknown as Tokens).tokens;

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* storage blocked: the choice lasts for this page only */
    }
}

export function savedMode(): Mode {
    const v = read('lumen-mode');
    return v === 'dark' || v === 'light' || v === 'system' ? v : 'system';
}

export function savedPreset(): PresetName {
    const v = read('lumen-preset');
    return v && v in PRESETS ? (v as PresetName) : 'luminare';
}

export function resolvedMode(mode: Mode): 'dark' | 'light' {
    if (mode !== 'system') return mode;
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(mode: Mode, preset: PresetName): void {
    const tokens = normalize(PRESETS[preset], base).tokens;
    let style = document.getElementById('lumen-tokens');
    if (!style) {
        style = document.createElement('style');
        style.id = 'lumen-tokens';
        document.head.appendChild(style);
    }
    style.textContent = compile({ ...tokens, customCss: '' });
    const html = document.documentElement;
    for (const [k, v] of Object.entries(layoutAttributes(tokens))) html.setAttribute(k, v);
    const actual = resolvedMode(mode);
    html.setAttribute('data-theme', actual);
    html.style.colorScheme = actual;
    write('lumen-mode', mode);
    write('lumen-preset', preset);
}
