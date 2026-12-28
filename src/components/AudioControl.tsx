import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { audioEngine } from '../lib/audioEngine';

interface Props {
  enabled: boolean;
  volume: number;
  onToggleEnabled: () => void;
  onVolumeChange: (v: number) => void;
  onResetVolume: () => void;
  placement?: 'down' | 'up';
}

/**
 * Compact speaker icon whose slider popover opens only when clicked.
 */
export function AudioControl({
  enabled,
  volume,
  onToggleEnabled,
  onVolumeChange,
  onResetVolume,
  placement = 'down',
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const pct = Math.round(volume * 100);
  const isAudible = enabled && volume > 0;

  return (
    <div className="dk-audio" ref={wrapRef}>
      <button
        type="button"
        className="dk-audio__trigger"
        aria-expanded={open}
        aria-label="Lautstärke einstellen"
        title="Lautstärke"
        onClick={() => setOpen((v) => !v)}
      >
        {isAudible ? <Volume2 size={18} /> : <VolumeX size={18} />}
      </button>
      {open && (
        <div
          className={`dk-audio__pop ${placement === 'up' ? 'dk-audio__pop--up' : ''}`}
          aria-label="Lautstärke"
        >
          <button
            type="button"
            className="dk-audio__mute"
            aria-pressed={enabled}
            aria-label={enabled ? 'Ton stummschalten' : 'Ton einschalten'}
            onClick={() => {
              onToggleEnabled();
              if (!enabled && volume <= 0) {
                onVolumeChange(audioEngine.getMusicVolume() || 0.25);
              }
            }}
          >
            {isAudible ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={pct}
            className="dk-audio__slider"
            aria-label="Musik-Lautstärke"
            onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
            onDoubleClick={onResetVolume}
          />
          <span className="dk-audio__val">{pct}%</span>
        </div>
      )}
    </div>
  );
}
