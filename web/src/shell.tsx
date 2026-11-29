// Appearance and language preferences, shared by the login page and the app bar.

import { createContext, useContext } from 'react';
import { useI18n } from './i18n.tsx';
import type { Lang } from './i18n.tsx';
import { PRESETS } from './theme.ts';
import type { Mode, PresetName } from './theme.ts';
import { Icon } from './ui.tsx';

export interface Prefs {
    mode: Mode;
    preset: PresetName;
    actual: 'dark' | 'light';
    setMode: (m: Mode) => void;
    setPreset: (p: PresetName) => void;
}

export const PrefsContext = createContext<Prefs>({
    mode: 'system',
    preset: 'luminare',
    actual: 'dark',
    setMode: () => {},
    setPreset: () => {},
});

export const usePrefs = () => useContext(PrefsContext);

export function BrandMark() {
    const { actual } = usePrefs();
    return <img className="brand-mark" src={actual === 'dark' ? '/brand/luminare-mark.svg' : '/brand/luminare-mark-brand-deep.svg'} alt="" width={28} height={33} />;
}

const PRESET_LABEL: Record<PresetName, string> = { luminare: 'Luminare', graphite: 'Graphite', aurora: 'Aurora', contrast: 'Contrast' };

export function Prefs({ compact = false }: { compact?: boolean }) {
    const { t, lang, setLang } = useI18n();
    const p = usePrefs();
    const modes: { id: Mode; icon: string; label: string }[] = [
        { id: 'system', icon: 'settings', label: t('settings.system') },
        { id: 'dark', icon: 'moon', label: t('settings.dark') },
        { id: 'light', icon: 'sun', label: t('settings.light') },
    ];
    return (
        <div className={compact ? 'prefs prefs-compact' : 'prefs'}>
            <div className="segmented" role="radiogroup" aria-label={t('settings.mode')}>
                {modes.map((m) => (
                    <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={p.mode === m.id}
                        className={p.mode === m.id ? 'active' : ''}
                        title={m.label}
                        onClick={() => p.setMode(m.id)}
                        data-testid={`mode-${m.id}`}
                    >
                        <Icon name={m.icon} size={16} />
                        {!compact && <span>{m.label}</span>}
                    </button>
                ))}
            </div>
            {!compact && (
                <label className="field field-inline">
                    <span>{t('settings.preset')}</span>
                    <select value={p.preset} onChange={(e) => p.setPreset(e.target.value as PresetName)} data-testid="preset">
                        {(Object.keys(PRESETS) as PresetName[]).map((name) => (
                            <option key={name} value={name}>
                                {PRESET_LABEL[name]}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <div className="segmented" role="radiogroup" aria-label={t('settings.language')}>
                {(['en', 'de'] as Lang[]).map((l) => (
                    <button key={l} type="button" role="radio" aria-checked={lang === l} className={lang === l ? 'active' : ''} onClick={() => setLang(l)} data-testid={`lang-${l}`}>
                        {l.toUpperCase()}
                    </button>
                ))}
            </div>
        </div>
    );
}
