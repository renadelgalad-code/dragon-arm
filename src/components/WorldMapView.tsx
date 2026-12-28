import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Lock,
  Play,
  RotateCcw,
  Sparkles,
  Star,
  Trophy,
} from 'lucide-react';
import type { Lernhilfe, Stufe } from '@pruefung/core';
import { DRAGONS } from '../lib/dragons';
import { MECHANIC_LABELS } from '../lib/encounterSystem';
import {
  KINGDOMS,
  getStageQuestionPool,
  type StageDefinition,
} from '../lib/kingdoms';
import {
  getKingdomStageStatuses,
  getKingdomSummary,
  type StageState,
} from '../lib/kingdomProgress';
import { DragonCompanion, type DragonMood } from './DragonCompanion';
import { CelebrationCanvas } from './CelebrationCanvas';

interface Props {
  stufe: Stufe;
  lernhilfe: Lernhilfe | null;
  laedt: boolean;
  progressVersion: number;
  initialStageId?: string | null;
  onBackToHub: () => void;
  onStartStage: (stage: StageDefinition) => void;
}

/** Builds a smooth cubic Bézier path through normalized 0..100 coordinates */
function buildSmoothPath(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[Math.min(points.length - 1, i + 2)]!;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

const ARENA_MOTES = Array.from({ length: 18 }, (_, i) => ({
  id: i,
  x: `${(i * 5.9 + 4) % 95}%`,
  y: `${(i * 11.7 + 7) % 86}%`,
  size: `${2.5 + (i % 3) * 1.4}px`,
  dur: `${5.2 + (i % 5) * 1.4}s`,
  delay: `${-(i % 7) * 0.9}s`,
}));

const MAP_AMBIENT_COUNT = 14;

export function WorldMapView({
  stufe,
  lernhilfe,
  laedt,
  progressVersion,
  initialStageId,
  onBackToHub,
  onStartStage,
}: Props) {
  const kingdom = KINGDOMS[stufe];
  const dragon = DRAGONS[stufe];
  void progressVersion;

  const statuses = useMemo(
    () => getKingdomStageStatuses(stufe),
    [stufe, progressVersion],
  );
  const summary = useMemo(
    () => getKingdomSummary(stufe),
    [stufe, progressVersion],
  );

  const defaultSelectedIndex = useMemo(() => {
    if (initialStageId) {
      const idx = kingdom.stages.findIndex((s) => s.id === initialStageId);
      if (idx >= 0) return idx;
    }
    return summary.currentStageIndex;
  }, [initialStageId, kingdom.stages, summary.currentStageIndex]);

  const [selectedIdx, setSelectedIdx] = useState(defaultSelectedIndex);
  const [dragonIdx, setDragonIdx] = useState(defaultSelectedIndex);
  const [dragonMood, setDragonMood] = useState<DragonMood>(
    summary.isComplete ? 'celebrate' : 'idle',
  );
  const [lockedHint, setLockedHint] = useState<string | null>(null);
  const [shakingIdx, setShakingIdx] = useState<number | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hintTimerRef = useRef<number | undefined>(undefined);
  const walkTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    setSelectedIdx(defaultSelectedIndex);
    setDragonIdx(defaultSelectedIndex);
    setDragonMood(summary.isComplete ? 'celebrate' : 'idle');
    setLockedHint(null);
  }, [stufe, defaultSelectedIndex, summary.isComplete]);

  useEffect(() => {
    return () => {
      window.clearTimeout(hintTimerRef.current);
      window.clearTimeout(walkTimerRef.current);
    };
  }, []);

  // Auto-scroll mobile pannable map toward the dragon's current position
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const stage = kingdom.stages[dragonIdx];
    if (!stage) return;
    const targetLeft = (stage.x / 100) * el.scrollWidth - el.clientWidth / 2;
    el.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: 'smooth',
    });
  }, [dragonIdx, kingdom.stages]);

  const selectedStage = kingdom.stages[selectedIdx] ?? kingdom.stages[0]!;
  const selectedStatus = statuses[selectedIdx] ?? statuses[0]!;
  const dragonStage = kingdom.stages[dragonIdx] ?? kingdom.stages[0]!;
  const prevDragonStage = kingdom.stages[Math.max(0, dragonIdx - 1)]!;
  const dragonFacing =
    dragonStage.x < prevDragonStage.x ? 'left' : 'right';

  const realPoolCount = useMemo(
    () => getStageQuestionPool(lernhilfe, selectedStage).length,
    [lernhilfe, selectedStage],
  );
  const playableRoundCount = Math.min(
    selectedStage.roundLength,
    realPoolCount,
  );

  const handleNodeClick = (idx: number) => {
    const st = statuses[idx]!;
    if (st.state === 'locked') {
      const prevStage = kingdom.stages[Math.max(0, idx - 1)]!;
      setLockedHint(`Erst „${prevStage.landmark}“ abschließen`);
      setShakingIdx(idx);
      setDragonMood('locked');
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = window.setTimeout(() => {
        setShakingIdx(null);
        setDragonMood(summary.isComplete ? 'celebrate' : 'idle');
      }, 650);
      return;
    }

    setLockedHint(null);
    setSelectedIdx(idx);
    if (idx !== dragonIdx) {
      setDragonIdx(idx);
      setDragonMood('walk');
      window.clearTimeout(walkTimerRef.current);
      walkTimerRef.current = window.setTimeout(() => {
        setDragonMood(
          st.state === 'completed' || summary.isComplete ? 'celebrate' : 'idle',
        );
      }, 620);
    } else if (st.state === 'completed') {
      setDragonMood('celebrate');
      window.clearTimeout(walkTimerRef.current);
      walkTimerRef.current = window.setTimeout(() => {
        setDragonMood(summary.isComplete ? 'celebrate' : 'idle');
      }, 900);
    }
  };

  const mainStageIndices = useMemo(
    () =>
      kingdom.stages
        .map((s, idx) => (!s.isTrial ? idx : -1))
        .filter((idx) => idx >= 0),
    [kingdom.stages],
  );

  const mainPathPoints = useMemo(
    () => mainStageIndices.map((idx) => kingdom.stages[idx]!),
    [kingdom.stages, mainStageIndices],
  );

  const fullPathD = useMemo(
    () => buildSmoothPath(mainPathPoints),
    [mainPathPoints],
  );

  const unlockedMainCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < mainStageIndices.length; i++) {
      const idx = mainStageIndices[i]!;
      if (statuses[idx]!.state !== 'locked') count = i + 1;
    }
    return count;
  }, [mainStageIndices, statuses]);

  const activePathD = useMemo(
    () => buildSmoothPath(mainPathPoints.slice(0, unlockedMainCount)),
    [mainPathPoints, unlockedMainCount],
  );

  const trialBranches = useMemo(() => {
    const anchors = mainPathPoints;
    return kingdom.stages
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => Boolean(s.isTrial))
      .map(({ s, idx }) => {
        let nearest = anchors[0]!;
        let bestDist = Infinity;
        for (const a of anchors) {
          const d = Math.hypot(a.x - s.x, a.y - s.y);
          if (d < bestDist) {
            bestDist = d;
            nearest = a;
          }
        }
        return {
          idx,
          d: `M ${nearest.x} ${nearest.y} L ${s.x} ${s.y}`,
          unlocked: statuses[idx]!.state !== 'locked',
        };
      });
  }, [kingdom.stages, mainPathPoints, statuses]);

  const stageStateLabel = (state: StageState): string => {
    switch (state) {
      case 'completed':
        return 'Abgeschlossen';
      case 'current':
        return 'Aktuelle Etappe';
      case 'available':
        return 'Bereit';
      case 'locked':
        return 'Gesperrt';
    }
  };

  const canPlay =
    !laedt &&
    lernhilfe !== null &&
    realPoolCount > 0 &&
    selectedStatus.state !== 'locked';

  return (
    <section
      className={`dk-world dk-map dk-map--${stufe.toLowerCase()}`}
      style={
        {
          '--world-accent': kingdom.theme.accent,
          '--world-glow': dragon.glowHex,
          '--world-soft': kingdom.theme.accentSoft,
          '--world-path-active': kingdom.theme.pathActive,
          '--world-path-done': kingdom.theme.pathDone,
          '--world-particle': kingdom.theme.particleColor,
          '--world-scrim': kingdom.theme.scrim,
        } as React.CSSProperties
      }
      aria-label={`Weltkarte ${kingdom.name}`}
    >
      <div className="dk-world__arena">
        {/* Full-bleed atmospheric backdrop matching the DragonHub showcase */}
        <div className="dk-world__backdrops" aria-hidden="true">
          <img
            src={kingdom.mapImage}
            alt=""
            className="dk-world__backdrop"
            referrerPolicy="no-referrer"
          />
          <div className="dk-world__vignette" />
          <div className="dk-world__floor-glow" />
        </div>

        {/* Floating elemental motes around the arena */}
        <div className="dk-hub__motes" aria-hidden="true">
          {ARENA_MOTES.map((m) => (
            <span
              key={m.id}
              className="dk-hub__mote dk-world__mote"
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

        <CelebrationCanvas
          active={summary.isComplete}
          stufe={stufe}
          intensity="ambient"
          playAudio={false}
          className="dk-celebration-canvas--map"
        />

        {/* Integrated top header matching DragonHub typography */}
        <header className="dk-world__topbar">
          <button
            type="button"
            className="dk-world__back"
            onClick={onBackToHub}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Zurück</span>
          </button>

          <div className="dk-world__title-group">
            <h1 className="dk-world__title">{kingdom.name}</h1>
            <p className="dk-world__meta">
              <span>{stufe}</span>
              <span className="dk-hub__dot" aria-hidden="true">·</span>
              <span>{kingdom.dragonName}</span>
              <span className="dk-hub__dot" aria-hidden="true">·</span>
              <span className="tabular-nums">
                {summary.completedCount}/{summary.totalStages} Etappen
              </span>
              <span className="dk-hub__dot" aria-hidden="true">·</span>
              <span className="dk-hub__stars tabular-nums">
                <Star size={13} fill="#f2c45a" stroke="#f2c45a" aria-hidden="true" />
                {summary.totalStars}
              </span>
            </p>
          </div>

          <div className="dk-world__topbar-end">
            {summary.isComplete && (
              <span className="dk-world__mastery" role="status">
                <Trophy size={15} aria-hidden="true" />
                <span>Gemeistert</span>
              </span>
            )}
          </div>
        </header>

        {/* Main 2-zone showcase: Giant Hero Dragon + Interactive World Map */}
        <div className="dk-world__body">
          {/* Towering Dragon Hero Showcase (same grandeur as main page) */}
          <div className="dk-world__hero">
            <div
              className={`dk-world__dragon-stage dk-world__dragon-stage--${dragonMood} ${
                stufe === 'A2' ? 'dk-world__dragon-stage--contrast' : ''
              }`}
            >
              <span className="dk-world__dragon-aura" aria-hidden="true" />
              <span className="dk-world__dragon-pedestal" aria-hidden="true" />
              <div className="dk-world__dragon-figure">
                <img
                  src={dragon.portrait}
                  alt={`${dragon.name} (${stufe})`}
                  className="dk-world__dragon-img"
                  draggable={false}
                />
              </div>

              <div className="dk-world__dragon-plaque">
                <div className="dk-world__dragon-row">
                  <span className="dk-world__dragon-name">{kingdom.dragonName}</span>
                  <span className="dk-world__dragon-stage-num tabular-nums">
                    {selectedStage.number}/{kingdom.stages.length}
                  </span>
                </div>
                <span className="dk-world__dragon-landmark">
                  {selectedStage.landmark}
                </span>
                {selectedStatus.state === 'completed' && (
                  <div
                    className="dk-world__dragon-stars"
                    aria-label={`${selectedStatus.record.stars} von 3 Sternen`}
                  >
                    {[1, 2, 3].map((n) => (
                      <Star
                        key={n}
                        size={13}
                        fill={n <= selectedStatus.record.stars ? '#f5c451' : 'transparent'}
                        stroke={n <= selectedStatus.record.stars ? '#f5c451' : 'rgba(255,255,255,0.4)'}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Interactive World Map */}
          <div className="dk-world__map-wrap">
            <div className="dk-map__scroller" ref={scrollerRef}>
              <div className="dk-map__canvas">
                <img
                  src={kingdom.mapImage}
                  alt={`Illustrierte Weltkarte: ${kingdom.name}`}
                  className="dk-map__img"
                  referrerPolicy="no-referrer"
                />

                <div className="dk-map__atmosphere" aria-hidden="true">
                  {Array.from({ length: MAP_AMBIENT_COUNT }, (_, i) => (
                    <span
                      key={i}
                      className={`dk-map__mote dk-map__mote--${kingdom.ambientKind}`}
                      style={
                        {
                          left: `${(i * 6.7 + 3) % 95}%`,
                          top: `${(i * 11.3 + 5) % 88}%`,
                          animationDuration: `${5.5 + (i % 5) * 1.4}s`,
                          animationDelay: `${-(i % 7) * 0.9}s`,
                        } as React.CSSProperties
                      }
                    />
                  ))}
                </div>

                {/* Connected adventure route SVG */}
                <svg
                  className="dk-map__route"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={fullPathD} className="dk-map__path-shadow" />
                  <path d={fullPathD} className="dk-map__path-locked" />
                  {unlockedMainCount > 1 && (
                    <path d={activePathD} className="dk-map__path-active" />
                  )}
                  {trialBranches.map((br) => (
                    <path
                      key={br.idx}
                      d={br.d}
                      className={
                        br.unlocked
                          ? 'dk-map__path-trial-active'
                          : 'dk-map__path-locked'
                      }
                    />
                  ))}
                </svg>

                {/* Companion marker walking the route on the map */}
                <div
                  className="dk-map__dragon-anchor"
                  style={{
                    left: `${dragonStage.x}%`,
                    top: `${dragonStage.y}%`,
                  }}
                >
                  <DragonCompanion
                    stufe={stufe}
                    size={54}
                    mood={dragonMood}
                    facing={dragonFacing}
                  />
                </div>

                {/* Interactive stage nodes physically integrated onto landmarks */}
                {kingdom.stages.map((stage, idx) => {
                  const st = statuses[idx]!;
                  const isSelected = idx === selectedIdx;
                  const isShaking = idx === shakingIdx;
                  return (
                    <button
                      key={stage.id}
                      type="button"
                      className={[
                        'dk-node',
                        `dk-node--${st.state}`,
                        stage.isFinale ? 'dk-node--finale' : '',
                        stage.isTrial ? 'dk-node--trial' : '',
                        isSelected ? 'dk-node--selected' : '',
                        isShaking ? 'dk-node--shake' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ left: `${stage.x}%`, top: `${stage.y}%` }}
                      aria-label={`Etappe ${stage.number} von ${kingdom.stages.length}: ${stage.landmark} — ${stageStateLabel(st.state)}`}
                      aria-current={st.state === 'current' ? 'step' : undefined}
                      onClick={() => handleNodeClick(idx)}
                    >
                      <span className="dk-node__ring" aria-hidden="true" />
                      <span className="dk-node__core">
                        {st.state === 'completed' ? (
                          <Check size={16} strokeWidth={2.8} aria-hidden="true" />
                        ) : st.state === 'locked' ? (
                          <Lock size={13} aria-hidden="true" />
                        ) : stage.isTrial ? (
                          <Sparkles size={14} aria-hidden="true" />
                        ) : (
                          <span className="tabular-nums">{stage.number}</span>
                        )}
                      </span>
                      <span className="dk-node__label">{stage.landmark}</span>
                      {st.state === 'completed' && st.record.stars > 0 && (
                        <span className="dk-node__stars" aria-hidden="true">
                          {[1, 2, 3].map((n) => (
                            <Star
                              key={n}
                              size={10}
                              fill={n <= st.record.stars ? '#f5c451' : 'transparent'}
                              stroke={
                                n <= st.record.stars
                                  ? '#f5c451'
                                  : 'rgba(255,255,255,0.45)'
                              }
                            />
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {lockedHint && (
              <p className="dk-map__locked-msg" role="alert">
                <Lock size={14} aria-hidden="true" />
                <span>{lockedHint}</span>
              </p>
            )}
          </div>
        </div>

        {/* Clean unified bottom command bar matching DragonHub */}
        <footer className="dk-world__command" aria-live="polite">
          <div className="dk-hub__command-info">
            <div className="dk-hub__command-title-row">
              <span className="dk-world__cmd-stage tabular-nums">
                {selectedStage.isTrial
                  ? 'Prüfung'
                  : `Etappe ${selectedStage.number}/${mainStageIndices.length}`}
              </span>
              <strong className="dk-hub__command-name">
                {selectedStage.landmark}
              </strong>
            </div>
            <div className="dk-hub__command-sub">
              <span>{selectedStage.region}</span>
              <span className="dk-hub__dot" aria-hidden="true">·</span>
              <span>{MECHANIC_LABELS[selectedStage.mechanic ?? 'classic']}</span>
              {!laedt && realPoolCount > 0 && (
                <>
                  <span className="dk-hub__dot" aria-hidden="true">·</span>
                  <span className="tabular-nums">{playableRoundCount} Fragen</span>
                </>
              )}
              {laedt && (
                <>
                  <span className="dk-hub__dot" aria-hidden="true">·</span>
                  <span>lädt …</span>
                </>
              )}
              {selectedStatus.record.bestScore > 0 && (
                <>
                  <span className="dk-hub__dot" aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Rekord {selectedStatus.record.bestScore}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            className="dk-hub__enter-btn dk-world__play-btn"
            style={{ '--btn-accent': kingdom.theme.accent } as React.CSSProperties}
            disabled={!canPlay}
            onClick={() => onStartStage(selectedStage)}
          >
            {selectedStatus.state === 'completed' ? (
              <>
                <RotateCcw size={17} aria-hidden="true" />
                <span>Nochmal</span>
              </>
            ) : (
              <>
                <Play size={17} fill="currentColor" aria-hidden="true" />
                <span>Spielen</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </section>
  );
}
