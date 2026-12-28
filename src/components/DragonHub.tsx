import { useState } from 'react';
import { ChevronRight, Star } from 'lucide-react';
import type { Stufe } from '@pruefung/core';
import { DRAGONS } from '../lib/dragons';
import { KINGDOM_ORDER, KINGDOMS } from '../lib/kingdoms';
import { getKingdomSummary } from '../lib/kingdomProgress';

interface Props {
  activeStufe: Stufe;
  progressVersion: number;
  onEnterKingdom: (stufe: Stufe) => void;
}

const SANCTUARY_MOTES = Array.from({ length: 20 }, (_, i) => ({
  id: i,
  x: `${(i * 5.7 + 4) % 95}%`,
  y: `${(i * 11.3 + 8) % 82}%`,
  size: `${2.5 + (i % 3) * 1.4}px`,
  dur: `${5.5 + (i % 5) * 1.5}s`,
  delay: `${-(i % 7) * 1.0}s`,
}));

export function DragonHub({
  activeStufe,
  progressVersion,
  onEnterKingdom,
}: Props) {
  const [hovered, setHovered] = useState<Stufe | null>(null);
  void progressVersion;

  const summaries = KINGDOM_ORDER.map((id) => getKingdomSummary(id));
  const totalCompleted = summaries.reduce((s, k) => s + k.completedCount, 0);
  const totalStages = summaries.reduce((s, k) => s + k.totalStages, 0);
  const totalStars = summaries.reduce((s, k) => s + k.totalStars, 0);

  const focusedId = hovered ?? activeStufe;
  const focused = KINGDOMS[focusedId];
  const focusedSummary = getKingdomSummary(focusedId);
  const focusedPct =
    focusedSummary.totalStages > 0
      ? Math.round((focusedSummary.completedCount / focusedSummary.totalStages) * 100)
      : 0;

  return (
    <section
      className="dk-hub"
      aria-label="Dragon Kingdom"
      style={{ '--active-accent': focused.theme.accent } as React.CSSProperties}
    >
      <div className="dk-hub__arena">
        {/* Cross-fading full-bleed realm backdrops matching the focused dragon */}
        <div className="dk-hub__backdrops" aria-hidden="true">
          {KINGDOM_ORDER.map((id) => {
            const k = KINGDOMS[id];
            return (
              <img
                key={id}
                src={k.mapImage}
                alt=""
                className={`dk-hub__backdrop ${id === focusedId ? 'dk-hub__backdrop--active' : ''}`}
                referrerPolicy="no-referrer"
              />
            );
          })}
          <div className="dk-hub__vignette" />
          <div className="dk-hub__floor-glow" />
        </div>

        {/* Subtle elemental floating motes tinted to the active kingdom */}
        <div className="dk-hub__motes" aria-hidden="true">
          {SANCTUARY_MOTES.map((m) => (
            <span
              key={m.id}
              className="dk-hub__mote"
              style={
                {
                  left: m.x,
                  top: m.y,
                  width: m.size,
                  height: m.size,
                  animationDuration: m.dur,
                  animationDelay: m.delay,
                } as React.CSSProperties
              }
            />
          ))}
        </div>

        {/* Dramatic centered emblem header */}
        <header className="dk-hub__header">
          <h1 className="dk-hub__title">Dragon Kingdom</h1>
          <p className="dk-hub__meta">
            <span className="tabular-nums">
              {totalCompleted}/{totalStages} Etappen
            </span>
            <span className="dk-hub__dot" aria-hidden="true">•</span>
            <span className="dk-hub__stars tabular-nums">
              <Star size={14} fill="#f2c45a" stroke="#f2c45a" aria-hidden="true" />
              {totalStars}
            </span>
          </p>
        </header>

        {/* Towering 4-Dragon Character Showcase Lineup */}
        <div className="dk-hub__lineup" role="list" aria-label="Königreiche">
          {KINGDOM_ORDER.map((id, idx) => {
            const k = KINGDOMS[id];
            const d = DRAGONS[id];
            const summary = getKingdomSummary(id);
            const isFocused = focusedId === id;
            const pct =
              summary.totalStages > 0
                ? Math.round((summary.completedCount / summary.totalStages) * 100)
                : 0;

            return (
              <button
                key={id}
                type="button"
                role="listitem"
                className={`dk-hero ${isFocused ? 'dk-hero--focused' : ''} ${id === 'A2' ? 'dk-hero--contrast' : ''} ${summary.isComplete ? 'dk-hero--complete' : ''}`}
                style={
                  {
                    '--hero-accent': k.theme.accent,
                    '--hero-glow': d.glowHex,
                    '--hero-delay': `${-idx * 0.9}s`,
                  } as React.CSSProperties
                }
                aria-label={`${k.name} (${id}) mit ${d.name} betreten — ${summary.completedCount} von ${summary.totalStages} Etappen`}
                onMouseEnter={() => setHovered(id)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(id)}
                onBlur={() => setHovered(null)}
                onClick={() => onEnterKingdom(id)}
              >
                <span className="dk-hero__aura" aria-hidden="true" />
                <span className="dk-hero__pedestal" aria-hidden="true" />

                <span className="dk-hero__figure">
                  <img
                    src={d.portrait}
                    alt={`${d.name} (${id})`}
                    className="dk-hero__img"
                    draggable={false}
                  />
                </span>

                <span className="dk-hero__plaque">
                  <span className="dk-hero__rank">
                    <span className="dk-hero__code">{id}</span>
                    <span className="dk-hero__prog tabular-nums">
                      {summary.completedCount}/{summary.totalStages}
                    </span>
                  </span>
                  <span className="dk-hero__name">{k.name}</span>
                  <span className="dk-hero__bar" aria-hidden="true">
                    <span className="dk-hero__bar-fill" style={{ width: `${pct}%` }} />
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Clean single bottom command bar for the focused kingdom */}
        <footer className="dk-hub__command">
          <div className="dk-hub__command-info">
            <div className="dk-hub__command-title-row">
              <span className="dk-hub__command-code">{focused.id}</span>
              <strong className="dk-hub__command-name">{focused.name}</strong>
            </div>
            <div className="dk-hub__command-sub">
              <span>{focused.dragonName}</span>
              <span className="dk-hub__dot" aria-hidden="true">•</span>
              <span className="tabular-nums">
                {focusedSummary.completedCount} von {focusedSummary.totalStages} Etappen ({focusedPct}%)
              </span>
            </div>
          </div>

          <button
            type="button"
            className="dk-hub__enter-btn"
            style={{ '--btn-accent': focused.theme.accent } as React.CSSProperties}
            onClick={() => onEnterKingdom(focused.id)}
          >
            <span>Betreten</span>
            <ChevronRight size={19} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </section>
  );
}
