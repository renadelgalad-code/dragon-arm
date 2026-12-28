import { useEffect } from 'react';
import type { Stufe } from '@pruefung/core';
import { DRAGONS } from '../lib/dragons';
import { KINGDOMS } from '../lib/kingdoms';

export interface TransitionPayload {
  id: number;
  stufe: Stufe;
  label: string;
}

interface Props {
  transition: TransitionPayload | null;
  onDone: (id: number) => void;
}

const PARTICLE_COUNT = 14;

/**
 * Lightweight world-specific transition overlay (leaves / snow / clouds / embers)
 * keyed by explicit transition ID so unrelated re-renders never replay it.
 */
export function WorldTransition({ transition, onDone }: Props) {
  useEffect(() => {
    if (!transition) return;
    const t = window.setTimeout(() => onDone(transition.id), 720);
    return () => window.clearTimeout(t);
  }, [transition, onDone]);

  if (!transition) return null;

  const kingdom = KINGDOMS[transition.stufe];
  const dragon = DRAGONS[transition.stufe];

  return (
    <div
      key={transition.id}
      className={`dk-transition dk-transition--${transition.stufe.toLowerCase()}`}
      role="status"
      aria-live="polite"
      aria-label={transition.label}
    >
      <div className="dk-transition__veil" />
      <div className="dk-transition__particles" aria-hidden="true">
        {Array.from({ length: PARTICLE_COUNT }, (_, i) => (
          <span
            key={i}
            className={`dk-transition__mote dk-transition__mote--${kingdom.ambientKind}`}
            style={
              {
                '--i': i,
                '--x': `${(i * 7.3 + 4) % 96}%`,
                '--y': `${(i * 13.7 + 10) % 85}%`,
                '--delay': `${(i % 5) * 45}ms`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
      <div className="dk-transition__fly">
        <img
          src={dragon.portrait}
          alt=""
          referrerPolicy="no-referrer"
          className="dk-transition__dragon"
        />
        <span className="dk-transition__label">{transition.label}</span>
      </div>
    </div>
  );
}
