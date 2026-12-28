import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BODEN,
  ENTE,
  HELD,
  HOEHE,
  KATEGORIEN,
  KISTE,
  LEBEN,
  LESEZEIT_PRO_WORT,
  PAUSE_GRUND_FALSCH,
  PAUSE_GRUND_RICHTIG,
  PAUSE_MAX,
  SCHRITT,
  STUFEN_REIHE,
  alleFragen,
  anlaufX,
  antworten,
  entenX,
  istRichtig,
  leererStand,
  naechsteBox,
  punkteFuer,
  rundeBauen,
  stationBauen,
  type Antwortnotiz,
  type Frage,
  type Kategorie,
  type Lernhilfe,
  type Stand,
  type Station,
  type Stufe,
  type Ziel,
} from '@pruefung/core';
import { audioEngine } from '../lib/audioEngine';
import { DRAGONS, type RGB } from '../lib/dragons';
import {
  applyDragonKnockback,
  computeDragonPose,
  createDragonState,
  stepDragonPhysics,
  type DragonInput,
  type DragonPhysicsState,
  type Vec2,
} from '../lib/dragonRig';
import {
  WebGLDragonRenderer,
  type Afterimage,
  type DynamicLight,
  type Particle,
} from '../lib/webglRenderer';
import {
  fortschrittLesen,
  fortschrittSchreiben,
  verlaufNotieren,
} from '../lib/fortschritt';
import {
  KINGDOMS,
  getStageQuestionPool,
  type StageDefinition,
} from '../lib/kingdoms';
import { computeStars } from '../lib/kingdomProgress';
import { BIOMES } from '../lib/worldBiomes';
import { DragonCompanion } from '../components/DragonCompanion';
import { CelebrationCanvas } from '../components/CelebrationCanvas';
import {
  MECHANIC_HINTS,
  buildEncounterForStation,
  targetWorldPos,
  type EncounterState,
  type StageMechanic,
} from '../lib/encounterSystem';
import { Star } from 'lucide-react';

const SICHT_MAX = 640;
const SICHT_MIN = 340;

const KATEGORIE_TEXT: Record<Kategorie, string> = {
  wortschatz: 'Wortschatz',
  grammatik: 'Grammatik',
  redemittel: 'Redemittel',
  gemischt: 'Alles gemischt',
};

const SPRINGBAR = (f: Frage) => f.art !== 'bauen';

function saatWaehlen(): number {
  const gewuenscht = Number(new URLSearchParams(window.location.search).get('saat'));
  return Number.isFinite(gewuenscht) && gewuenscht > 0 ? gewuenscht : Date.now();
}

interface BurstLight {
  x: number;
  y: number;
  color: RGB;
  radius: number;
  intensity: number;
  age: number;
  life: number;
}

interface Welt {
  station: Station;
  stationNr: number;
  encounter: EncounterState;
  dragon: DragonPhysicsState;
  t: number;
  acc: number;
  lastFrame: number;
  cameraX: number;
  cameraLookAhead: number;
  input: DragonInput;
  used: Set<number>;
  auto: number | null;
  answered: boolean;
  paused: boolean;
  hitStop: number;
  particles: Particle[];
  afterimages: Afterimage[];
  afterimageTimer: number;
  lights: BurstLight[];
  boxBounce: Map<number, number>;
  duckSquish: Map<number, number>;
  trauma: number;
  chroma: number;
  dashBlur: number;
  hurtFlash: number;
  aimWorld: Vec2 | null;
  emberTimer: number;
}

interface Urteil {
  ziel: Ziel;
  richtig: boolean;
}

interface Props {
  stufe: Stufe;
  lernhilfe: Lernhilfe | null;
  laedt: boolean;
  onStufe: (stufe: Stufe) => void;
  stage?: StageDefinition | null;
  soundEnabled?: boolean;
  onExitToMap?: () => void;
  onStageFinish?: (result: {
    score: number;
    correct: number;
    total: number;
    livesLeft: number;
  }) => void;
}

export function Wortsprung({
  stufe,
  lernhilfe,
  laedt,
  onStufe,
  stage = null,
  soundEnabled,
  onExitToMap,
  onStageFinish,
}: Props) {
  const dragon = DRAGONS[stufe];
  const [phase, setPhase] = useState<'wahl' | 'spiel' | 'ende'>('wahl');
  const [kategorie, setKategorie] = useState<Kategorie>('gemischt');
  const [fragen, setFragen] = useState<Frage[]>([]);
  const [nr, setNr] = useState(0);
  const [stand, setStand] = useState<Stand>(leererStand());
  const [urteil, setUrteil] = useState<Urteil | null>(null);
  const [localTon, setLocalTon] = useState(audioEngine.isEnabled());
  const ton = soundEnabled ?? localTon;
  const [dashCharge, setDashCharge] = useState(1);
  const [verlauf, setVerlauf] = useState<
    { frage: Frage; antwort: string; richtig: boolean }[]
  >([]);
  const [skala, setSkala] = useState(1);
  const [sicht, setSicht] = useState(SICHT_MAX);
  const [webglFehler, setWebglFehler] = useState<string | null>(null);
  const [lastStageStars, setLastStageStars] = useState<0 | 1 | 2 | 3>(0);
  const [countdown, setCountdown] = useState<3 | 2 | 1 | 'go' | null>(null);
  const [wordBuilt, setWordBuilt] = useState<string[]>([]);

  const welt = useRef<Welt | null>(null);
  const rendererRef = useRef<WebGLDragonRenderer | null>(null);
  const standRef = useRef(stand);
  const countdownRef = useRef<3 | 2 | 1 | 'go' | null>(countdown);
  const buehne = useRef<HTMLDivElement>(null);
  const leinwand = useRef<HTMLCanvasElement>(null);
  const etiketten = useRef(new Map<number, HTMLButtonElement>());
  const uhr = useRef<number | undefined>(undefined);
  const revealUhr = useRef<number | undefined>(undefined);
  const raf = useRef<number | undefined>(undefined);
  const autoStartedIdRef = useRef<string | null>(null);
  const fragenRef = useRef(fragen);
  const nrRef = useRef(nr);
  const dragonRef = useRef(dragon);
  const sichtRef = useRef(sicht);
  const skalaRef = useRef(skala);
  fragenRef.current = fragen;
  nrRef.current = nr;
  standRef.current = stand;
  dragonRef.current = dragon;
  countdownRef.current = countdown;
  sichtRef.current = sicht;
  skalaRef.current = skala;

  const frage = fragen[nr];

  // Clear reveal timers & stop music when leaving gameplay screen
  useEffect(() => {
    return () => {
      window.clearTimeout(uhr.current);
      window.clearTimeout(revealUhr.current);
      audioEngine.stopMusic();
    };
  }, []);

  // Declarative countdown step effect — resilient to React StrictMode double-mount
  useEffect(() => {
    if (phase !== 'spiel' || countdown === null) return;
    if (ton) {
      audioEngine.playCountdownTick(countdown === 'go');
    }
    const delay = countdown === 'go' ? 460 : countdown === 3 ? 820 : 680;
    const next: 3 | 2 | 1 | 'go' | null =
      countdown === 3
        ? 2
        : countdown === 2
          ? 1
          : countdown === 1
            ? 'go'
            : null;
    const timer = window.setTimeout(() => {
      setCountdown(next);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [phase, countdown, ton]);

  // Keep whisper-quiet background music playing during active rounds
  useEffect(() => {
    if (phase === 'spiel' && ton) {
      audioEngine.startMusic();
    } else if (phase !== 'spiel') {
      audioEngine.stopMusic();
    }
  }, [phase, ton]);

  // Auto-start when launched directly from a World Map stage node
  useEffect(() => {
    if (!stage || !lernhilfe) return;
    if (autoStartedIdRef.current === stage.id) return;
    autoStartedIdRef.current = stage.id;
    startenStage(stage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, lernhilfe]);

  function spawnParticles(
    w: Welt,
    count: number,
    kind: Particle['kind'],
    x: number,
    y: number,
    color: RGB,
    emissive: number,
    speed: number,
    size: number,
    life: number,
  ) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.5;
      const spd = speed * (0.45 + Math.random() * 0.75);
      w.particles.push({
        kind,
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (kind === 'dust' ? 28 : 95),
        size: size * (0.7 + Math.random() * 0.55),
        age: 0,
        life: life * (0.75 + Math.random() * 0.4),
        color,
        emissive,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function launchCelebrationBurst(w: Welt, x: number, y: number, glow: RGB, combo = 1) {
    const rocketCount = combo >= 2 ? 3 : 2;
    const gold: RGB = [1.0, 0.88, 0.42];
    const pearl: RGB = [0.98, 0.98, 1.0];
    for (let i = 0; i < rocketCount; i++) {
      const spreadX = (i - (rocketCount - 1) / 2) * 85 + (Math.random() - 0.5) * 28;
      w.particles.push({
        kind: 'rocket',
        x: x + (i - (rocketCount - 1) / 2) * 22,
        y: Math.min(BODEN - 18, y + 6),
        vx: spreadX * 1.15,
        vy: -275 - Math.random() * 65,
        size: 5.5,
        age: 0,
        life: 0.24 + i * 0.13,
        color: i % 2 === 0 ? gold : glow,
        emissive: 1.5,
        phase: i * 1.7,
      });
    }
    for (let r = 0; r < 6; r++) {
      w.particles.push({
        kind: 'ribbon',
        x: x + (Math.random() - 0.5) * 32,
        y: y - 10,
        vx: (Math.random() - 0.5) * 185,
        vy: -130 - Math.random() * 110,
        size: 6.5 + Math.random() * 3,
        age: 0,
        life: 1.15 + Math.random() * 0.45,
        color: r % 3 === 0 ? gold : r % 3 === 1 ? glow : pearl,
        emissive: 0.65,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function weltBauen(f: Frage, stationNr: number, mechanicOverride?: StageMechanic): Welt {
    const station = stationBauen(f, stationNr);
    const mechanic: StageMechanic =
      mechanicOverride ??
      stage?.mechanic ??
      (f.art === 'bauen' ? 'word_bridge' : 'classic');
    const encounter = buildEncounterForStation(station, stufe, mechanic, stationNr);
    return {
      station,
      stationNr,
      encounter,
      dragon: createDragonState(station),
      t: 0,
      acc: 0,
      lastFrame: performance.now(),
      cameraX: 0,
      cameraLookAhead: 45,
      input: {
        left: false,
        right: false,
        jumpHeld: false,
        jumpPressed: false,
        dashPressed: false,
        slamPressed: false,
        firePressed: false,
      },
      used: new Set(),
      auto: null,
      answered: false,
      paused: false,
      hitStop: 0,
      particles: [],
      afterimages: [],
      afterimageTimer: 0,
      lights: [],
      boxBounce: new Map(),
      duckSquish: new Map(),
      trauma: 0,
      chroma: 0,
      dashBlur: 0,
      hurtFlash: 0,
      aimWorld: null,
      emberTimer: 0,
    };
  }

  function startenStage(targetStage: StageDefinition) {
    if (!lernhilfe) return;
    window.clearTimeout(uhr.current);
    window.clearTimeout(revealUhr.current);
    const pool = getStageQuestionPool(lernhilfe, targetStage);
    const rawRound = rundeBauen(
      pool,
      fortschrittLesen(stufe, targetStage.kategorie),
      saatWaehlen(),
    );
    const runde = rawRound.slice(
      0,
      Math.max(1, Math.min(targetStage.roundLength, rawRound.length)),
    );
    setKategorie(targetStage.kategorie);
    setFragen(runde);
    setNr(0);
    setStand(leererStand());
    setVerlauf([]);
    setUrteil(null);
    setWordBuilt([]);
    setLastStageStars(0);
    setDashCharge(1);
    setWebglFehler(null);
    etiketten.current.clear();
    welt.current = runde[0] ? weltBauen(runde[0], 0, targetStage.mechanic) : null;
    if (ton) audioEngine.startMusic();
    if (runde.length > 0) {
      countdownRef.current = 3;
      setCountdown(3);
      setPhase('spiel');
    } else {
      countdownRef.current = null;
      setCountdown(null);
      setPhase('wahl');
    }
  }

  function starten(k: Kategorie) {
    if (stage) {
      startenStage(stage);
      return;
    }
    if (!lernhilfe) return;
    window.clearTimeout(uhr.current);
    window.clearTimeout(revealUhr.current);
    const pool = alleFragen(lernhilfe, k, lernhilfe.titel.length).filter(SPRINGBAR);
    const runde = rundeBauen(pool, fortschrittLesen(stufe, k), saatWaehlen());
    setKategorie(k);
    setFragen(runde);
    setNr(0);
    setStand(leererStand());
    setVerlauf([]);
    setUrteil(null);
    setWordBuilt([]);
    setLastStageStars(0);
    setDashCharge(1);
    setWebglFehler(null);
    etiketten.current.clear();
    welt.current = runde[0] ? weltBauen(runde[0], 0, 'mixed_trials') : null;
    if (ton) audioEngine.startMusic();
    if (runde.length > 0) {
      countdownRef.current = 3;
      setCountdown(3);
      setPhase('spiel');
    } else {
      countdownRef.current = null;
      setCountdown(null);
      setPhase('wahl');
    }
  }

  const weiter = useCallback(() => {
    window.clearTimeout(uhr.current);
    window.clearTimeout(revealUhr.current);
    const w = welt.current;
    const alle = fragenRef.current;
    const jetzt = nrRef.current;
    const s = standRef.current;
    if (!w) return;
    if (s.leben <= 0 || jetzt + 1 >= alle.length) {
      const f = fortschrittLesen(stufe, kategorie);
      fortschrittSchreiben(stufe, kategorie, {
        ...f,
        bestePunkte: Math.max(f.bestePunkte, s.punkte),
        besteSerie: Math.max(f.besteSerie, s.besteSerie),
        gespielt: f.gespielt + 1,
      });
      const stars = computeStars(s.richtig, alle.length, s.leben);
      setLastStageStars(stars);
      onStageFinish?.({
        score: s.punkte,
        correct: s.richtig,
        total: alle.length,
        livesLeft: s.leben,
      });
      if (s.leben <= 0) audioEngine.playGameOver();
      else audioEngine.playVictory();
      setUrteil(null);
      setPhase('ende');
      return;
    }
    const naechste = alle[jetzt + 1]!;
    etiketten.current.clear();
    setWordBuilt([]);
    welt.current = weltBauen(naechste, jetzt + 1, stage?.mechanic ?? (stage ? 'classic' : 'mixed_trials'));
    setNr(jetzt + 1);
    setUrteil(null);
  }, [stufe, kategorie, onStageFinish, stage]);

  function beantworten(ziel: Ziel, overrideAnswerText?: string) {
    const w = welt.current;
    if (!w || w.answered) return;
    w.answered = true;
    w.auto = null;
    w.used.add(ziel.index);

    const f = w.station.frage;
    const givenText = overrideAnswerText ?? ziel.text;
    const richtig = istRichtig(f, givenText);
    const neu = antworten(standRef.current, richtig);
    standRef.current = neu;
    setStand(neu);

    const fs = fortschrittLesen(stufe, kategorie);
    fortschrittSchreiben(stufe, kategorie, {
      ...fs,
      boxen: { ...fs.boxen, [f.id]: naechsteBox(fs.boxen[f.id] ?? 0, richtig) },
    });
    const notiz: Antwortnotiz = {
      id: f.id,
      kategorie: f.kategorie,
      antwort: givenText,
      richtig,
      zeit: Date.now(),
    };
    verlaufNotieren(stufe, notiz);
    setVerlauf((v) => [...v, { frage: f, antwort: givenText, richtig }]);

    const ext = w.encounter.targets.find((t) => t.index === ziel.index);
    const extPos = ext ? targetWorldPos(ext, w.t) : null;
    const zx = extPos && ext
      ? extPos.x + ext.width * 0.5
      : ziel.art === 'kiste'
        ? ziel.x + KISTE.breite / 2
        : entenX(ziel, w.t) + ENTE.breite / 2;
    const zy = extPos && ext ? extPos.y + ext.height * 0.4 : ziel.art === 'kiste' ? ziel.y : ziel.y - 4;

    if (richtig) {
      audioEngine.playRight();
      audioEngine.playFireworkPop(standRef.current.serie >= 2);
      w.hitStop = 0.05;
      w.trauma = Math.min(1, w.trauma + 0.42);
      w.chroma = 0.6;
      w.lights.push({
        x: zx,
        y: zy,
        color: dragonRef.current.glow,
        radius: 245,
        intensity: 2.0,
        age: 0,
        life: 0.8,
      });
      w.particles.push({
        kind: 'ring',
        x: zx,
        y: zy,
        vx: 0,
        vy: 0,
        size: 16,
        age: 0,
        life: 0.55,
        color: dragonRef.current.glow,
        emissive: 1.4,
      });
      w.particles.push({
        kind: 'ring',
        x: zx,
        y: zy,
        vx: 0,
        vy: 0,
        size: 10,
        age: 0,
        life: 0.72,
        color: [1.0, 0.88, 0.42],
        emissive: 1.5,
      });
      spawnParticles(w, 8, 'coin', zx, zy, [1.0, 0.84, 0.25], 0.85, 165, 10, 0.9);
      spawnParticles(w, 14, 'twinkle', zx, zy, dragonRef.current.glow, 1.45, 225, 5.2, 0.85);
      launchCelebrationBurst(w, zx, zy, dragonRef.current.glow, standRef.current.serie);
    } else {
      audioEngine.playWrong();
      w.hitStop = 0.085;
      w.trauma = Math.min(1, w.trauma + 0.82);
      w.chroma = 1.0;
      w.hurtFlash = 0.95;
      applyDragonKnockback(w.dragon, zx, 240, -290);
      w.lights.push({
        x: w.dragon.x + HELD.breite * 0.5,
        y: w.dragon.y + HELD.hoehe * 0.5,
        color: [1.0, 0.2, 0.22],
        radius: 210,
        intensity: 2.1,
        age: 0,
        life: 0.65,
      });
      spawnParticles(
        w,
        10,
        'heart',
        w.dragon.x + HELD.breite * 0.5,
        w.dragon.y + 8,
        [1.0, 0.2, 0.28],
        1.1,
        190,
        7.5,
        0.85,
      );
    }

    const woerter = f.erklaerung.split(/\s+/).length;
    const pause = Math.min(
      PAUSE_MAX,
      (richtig ? PAUSE_GRUND_RICHTIG : PAUSE_GRUND_FALSCH) + woerter * LESEZEIT_PRO_WORT,
    );
    revealUhr.current = window.setTimeout(() => {
      if (welt.current !== w) return;
      w.paused = true;
      setUrteil({ ziel, richtig });
      uhr.current = window.setTimeout(weiter, pause);
    }, 620);
  }

  // --- Input handling (Keyboard + Touch + Mouse Cursor Tracking) ---

  function setInput(key: keyof DragonInput, active: boolean) {
    const w = welt.current;
    if (!w) return;
    if (active && countdownRef.current !== null && countdownRef.current !== 'go') return;
    if (active && (key === 'left' || key === 'right' || key === 'jumpPressed' || key === 'dashPressed')) {
      w.auto = null;
    }
    w.input[key] = active;
  }

  useEffect(() => {
    if (phase !== 'spiel') return;
    const down = (e: KeyboardEvent) => {
      if (e.repeat) return;
      switch (e.key) {
        case 'ArrowLeft':
        case 'a':
        case 'A':
          setInput('left', true);
          e.preventDefault();
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          setInput('right', true);
          e.preventDefault();
          break;
        case 'ArrowUp':
        case 'w':
        case 'W':
        case ' ':
          if (welt.current?.paused) weiter();
          else {
            setInput('jumpHeld', true);
            setInput('jumpPressed', true);
          }
          e.preventDefault();
          break;
        case 'Shift':
        case 'e':
        case 'E':
        case 'k':
        case 'K':
          setInput('dashPressed', true);
          e.preventDefault();
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          setInput('slamPressed', true);
          e.preventDefault();
          break;
        case 'f':
        case 'F':
        case 'x':
        case 'X':
          setInput('firePressed', true);
          e.preventDefault();
          break;
        case 'Enter':
          if (welt.current?.paused) weiter();
          else setInput('firePressed', true);
          break;
      }
    };
    const up = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowLeft':
        case 'a':
        case 'A':
          setInput('left', false);
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          setInput('right', false);
          break;
        case 'ArrowUp':
        case 'w':
        case 'W':
        case ' ':
          setInput('jumpHeld', false);
          break;
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [phase, weiter]);

  // --- Stage measurement ---

  useEffect(() => {
    const el = buehne.current;
    if (!el || phase !== 'spiel') return;
    const messen = () => {
      const b = el.clientWidth || SICHT_MAX;
      const s = Math.max(SICHT_MIN, Math.min(SICHT_MAX, b));
      setSicht(s);
      setSkala(b / s);
    };
    messen();
    const ro = new ResizeObserver(messen);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phase]);

  // --- Main 60 FPS WebGL + Physics + IK Loop ---

  useEffect(() => {
    if (phase !== 'spiel') {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      return;
    }
    const c = leinwand.current;
    if (!c) return;

    let renderer: WebGLDragonRenderer;
    try {
      renderer = new WebGLDragonRenderer(c, stufe);
      rendererRef.current = renderer;
    } catch (err) {
      setWebglFehler(err instanceof Error ? err.message : 'WebGL-Fehler');
      return;
    }

    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    let lastDashUpdate = 0;

    const frame = (now: number) => {
      const w = welt.current;
      if (!w) return;
      const curSicht = sichtRef.current;
      const curSkala = skalaRef.current;
      const canvasW = Math.max(2, Math.round(curSicht * curSkala * dpr));
      const canvasH = Math.max(2, Math.round(HOEHE * curSkala * dpr));
      if (c.width !== canvasW || c.height !== canvasH) {
        c.width = canvasW;
        c.height = canvasH;
      }
      const rawDt = Math.min(0.05, Math.max(0, (now - w.lastFrame) / 1000));
      w.lastFrame = now;

      // Freeze physics during countdown or hit-stop while shaders & dragon breathing run live
      const countingDown =
        countdownRef.current !== null && countdownRef.current !== 'go';
      let simDt = w.paused || countingDown ? 0 : rawDt;
      if (w.hitStop > 0) {
        w.hitStop = Math.max(0, w.hitStop - rawDt);
        simDt = 0;
      }

      if (simDt > 0) {
        w.acc += simDt;
        while (w.acc >= SCHRITT) {
          let input = w.input;
          if (w.auto !== null && !w.answered) {
            const z = w.station.ziele[w.auto];
            const ext = w.encounter.targets.find((tgt) => tgt.index === w.auto);
            if (z && ext) {
              const pos = targetWorldPos(ext, w.t);
              const centerTarget =
                ext.targetKind === 'kiste' || ext.targetKind === 'ente'
                  ? anlaufX(z, w.t)
                  : pos.x + ext.width * 0.5 - HELD.breite * 0.5;
              const d = centerTarget - w.dragon.x;
              const closeHoriz = Math.abs(d) <= 10;
              const needsDash = ext.targetKind === 'dash_crystal' && Math.abs(d) < 62 && Math.abs(w.dragon.y - pos.y) < 38;
              const needsJump =
                (ext.targetKind === 'kiste' || ext.targetKind === 'ente')
                  ? closeHoriz && w.dragon.onGround
                  : pos.y + ext.height < w.dragon.y + 18 && w.dragon.onGround && Math.abs(d) < 75;
              input = {
                left: d < -8,
                right: d > 8,
                jumpHeld: true,
                jumpPressed: needsJump,
                dashPressed: needsDash,
                slamPressed: ext.targetKind === 'pedestal' && closeHoriz && w.dragon.vy > 0,
                firePressed: false,
              };
            }
          }

          const events = stepDragonPhysics(
            w.dragon,
            input,
            w.station,
            w.t,
            w.used,
            SCHRITT,
            w.aimWorld,
            w.encounter,
            dragonRef.current.stufe,
          );
          w.t += SCHRITT;
          w.acc -= SCHRITT;
          w.input.jumpPressed = false;
          w.input.dashPressed = false;
          w.input.slamPressed = false;
          w.input.firePressed = false;

          for (const ev of events) {
            if (ev.type === 'jump') {
              audioEngine.playJump(dragonRef.current.stepPitch);
              spawnParticles(
                w,
                5,
                'dust',
                w.dragon.x + HELD.breite * 0.5,
                w.dragon.y + HELD.hoehe,
                [0.72, 0.72, 0.78],
                0.08,
                65,
                7,
                0.35,
              );
            } else if (ev.type === 'dash') {
              audioEngine.playDash(dragonRef.current.stepPitch);
              w.dashBlur = 1.0;
              w.chroma = Math.max(w.chroma, 0.48);
              w.trauma = Math.min(1, w.trauma + 0.16);
              spawnParticles(
                w,
                8,
                'spark',
                w.dragon.x + HELD.breite * 0.5,
                w.dragon.y + HELD.hoehe * 0.5,
                dragonRef.current.glow,
                1.3,
                160,
                4.2,
                0.42,
              );
            } else if (ev.type === 'breath_fire') {
              audioEngine.playBreath(dragonRef.current.stepPitch);
              w.lights.push({
                x: ev.x,
                y: ev.y,
                color: dragonRef.current.glow,
                radius: 130,
                intensity: 1.4,
                age: 0,
                life: 0.22,
              });
              spawnParticles(w, 6, 'spark', ev.x, ev.y, dragonRef.current.glow, 1.35, 130, 3.8, 0.28);
            } else if (ev.type === 'slam') {
              audioEngine.playSlam();
              w.trauma = Math.min(1, w.trauma + 0.45);
              spawnParticles(w, 12, 'dust', ev.x, ev.y - 2, [0.85, 0.82, 0.76], 0.2, 135, 8, 0.45);
            } else if (ev.type === 'footstep') {
              audioEngine.playFootstep(dragonRef.current.stepPitch, ev.intensity);
              spawnParticles(w, 2, 'dust', ev.x, ev.y + 1, [0.68, 0.66, 0.64], 0, 38, 4.5, 0.28);
            } else if (ev.type === 'land') {
              audioEngine.playLand(dragonRef.current.stepPitch, ev.strength);
              w.trauma = Math.min(1, w.trauma + ev.strength * 0.18);
              spawnParticles(
                w,
                Math.round(4 + ev.strength * 5),
                'dust',
                ev.x,
                ev.y - 1,
                [0.74, 0.72, 0.7],
                0.05,
                85 * (0.6 + ev.strength * 0.5),
                6.5,
                0.4,
              );
            } else if (ev.type === 'headbutt') {
              w.boxBounce.set(ev.goal.index, 0);
              beantworten(ev.goal);
            } else if (ev.type === 'stomp') {
              audioEngine.playStomp();
              w.duckSquish.set(ev.goal.index, 0);
              beantworten(ev.goal);
            } else if (ev.type === 'rune_hit') {
              spawnParticles(w, 12, 'spark', ev.x, ev.y, dragonRef.current.glow, 1.4, 210, 4.5, 0.55);
              beantworten(ev.target);
            } else if (ev.type === 'crystal_shatter') {
              audioEngine.playCrystalShatter();
              spawnParticles(w, 14, 'spark', ev.x, ev.y, [0.75, 0.96, 1.0], 1.5, 240, 4.8, 0.62);
              beantworten(ev.target);
            } else if (ev.type === 'pedestal_activate') {
              audioEngine.playWordStep(4);
              spawnParticles(w, 12, 'spark', ev.x, ev.y, dragonRef.current.glow, 1.4, 180, 4.4, 0.55);
              beantworten(ev.target);
            } else if (ev.type === 'word_collect') {
              const enc = w.encounter;
              const nextWord = enc.expectedWords[enc.collectedWords.length];
              const norm = (str: string) => str.trim().toLowerCase();
              if (nextWord && norm(ev.target.text) === norm(nextWord)) {
                ev.target.wordSolved = true;
                enc.collectedWords.push(ev.target.text);
                setWordBuilt([...enc.collectedWords]);
                audioEngine.playWordStep(enc.collectedWords.length - 1);
                spawnParticles(w, 10, 'spark', ev.x, ev.y, [0.48, 0.98, 0.64], 1.4, 175, 4.2, 0.5);
                if (enc.collectedWords.length >= enc.expectedWords.length) {
                  beantworten(ev.target, enc.collectedWords.join(' '));
                }
              } else if (!ev.target.wordSolved) {
                ev.target.shakeTimer = 0.45;
                audioEngine.playWrong();
                applyDragonKnockback(w.dragon, ev.x, 195, -240);
                w.hurtFlash = 0.85;
                w.trauma = Math.min(1, w.trauma + 0.52);
                const cur = standRef.current;
                const nextLives = Math.max(0, cur.leben - 1);
                const updated: Stand = { ...cur, leben: nextLives, serie: 0 };
                standRef.current = updated;
                setStand(updated);
                spawnParticles(w, 8, 'heart', w.dragon.x + HELD.breite * 0.5, w.dragon.y + 8, [1.0, 0.22, 0.26], 1.1, 165, 6.5, 0.7);
                if (nextLives <= 0) {
                  beantworten(ev.target, ev.target.text);
                }
              }
            } else if (ev.type === 'enemy_defeat') {
              audioEngine.playEnemyStun();
              w.hitStop = 0.035;
              w.trauma = Math.min(1, w.trauma + 0.26);
              const cur = standRef.current;
              const updated: Stand = { ...cur, punkte: cur.punkte + 15 };
              standRef.current = updated;
              setStand(updated);
              w.lights.push({
                x: ev.x,
                y: ev.y,
                color: dragonRef.current.glow,
                radius: 170,
                intensity: 1.7,
                age: 0,
                life: 0.45,
              });
              spawnParticles(w, 10, 'spark', ev.x, ev.y, dragonRef.current.glow, 1.4, 195, 4.5, 0.52);
              spawnParticles(w, 3, 'coin', ev.x, ev.y, [1.0, 0.86, 0.28], 0.9, 140, 8.5, 0.75);
            } else if (ev.type === 'enemy_hit') {
              audioEngine.playWrong();
              w.hitStop = 0.06;
              w.trauma = Math.min(1, w.trauma + 0.65);
              w.hurtFlash = 0.9;
              w.chroma = 0.85;
              const cur = standRef.current;
              const nextLives = Math.max(0, cur.leben - 1);
              const updated: Stand = { ...cur, leben: nextLives, serie: 0 };
              standRef.current = updated;
              setStand(updated);
              spawnParticles(w, 8, 'heart', ev.x, ev.y, [1.0, 0.2, 0.26], 1.15, 180, 7, 0.8);
              if (nextLives <= 0 && !w.answered) {
                w.answered = true;
                w.paused = true;
                revealUhr.current = window.setTimeout(weiter, 450);
              }
            }
          }
        }
      }

      // Dash afterimage trail
      if (w.dragon.dashTimer > 0 && simDt > 0) {
        w.afterimageTimer += simDt;
        if (w.afterimageTimer >= 0.025) {
          w.afterimageTimer = 0;
          w.afterimages.push({
            x: w.dragon.x + HELD.breite * 0.5,
            y: w.dragon.y + HELD.hoehe,
            facing: w.dragon.facing,
            alpha: 0.9,
            color: dragonRef.current.glow,
          });
        }
      }
      for (const g of w.afterimages) g.alpha -= rawDt * 3.8;
      w.afterimages = w.afterimages.filter((g) => g.alpha > 0.02);

      // Ambient biome weather particles (leaves, falling snow, sky breeze, volcanic embers)
      w.emberTimer += rawDt;
      const biome = BIOMES[dragonRef.current.stufe];
      const spawnInterval = biome.moteKind === 'snow' ? 0.1 : biome.moteKind === 'leaf' ? 0.22 : 0.16;
      if (w.emberTimer > spawnInterval && w.particles.length < 95) {
        w.emberTimer = 0;
        const startX = w.cameraX + Math.random() * curSicht;
        if (biome.moteKind === 'snow') {
          w.particles.push({
            kind: 'ember',
            x: startX,
            y: -6,
            vx: -14 - Math.random() * 18,
            vy: 26 + Math.random() * 24,
            size: 2.2 + Math.random() * 2.4,
            age: 0,
            life: 6.5 + Math.random() * 3.0,
            color: biome.moteColor,
            emissive: 0.75,
          });
        } else if (biome.moteKind === 'leaf') {
          w.particles.push({
            kind: 'ember',
            x: startX,
            y: -6 + Math.random() * 60,
            vx: 10 + Math.random() * 16,
            vy: 14 + Math.random() * 14,
            size: 3.4 + Math.random() * 2.2,
            age: 0,
            life: 5.5 + Math.random() * 2.5,
            color: biome.moteColor,
            emissive: 0.55,
          });
        } else if (biome.moteKind === 'wind') {
          w.particles.push({
            kind: 'ember',
            x: w.cameraX - 12,
            y: 30 + Math.random() * 220,
            vx: 42 + Math.random() * 44,
            vy: (Math.random() - 0.5) * 10,
            size: 2.4 + Math.random() * 2.0,
            age: 0,
            life: 4.0 + Math.random() * 2.0,
            color: biome.moteColor,
            emissive: 0.65,
          });
        } else {
          w.particles.push({
            kind: 'ember',
            x: startX,
            y: BODEN - 4 - Math.random() * 60,
            vx: (Math.random() - 0.5) * 20,
            vy: -24 - Math.random() * 26,
            size: 2.6 + Math.random() * 2.4,
            age: 0,
            life: 2.8 + Math.random() * 1.8,
            color: biome.moteColor,
            emissive: 1.15,
          });
        }
      }

      // Update bounce/squish timers & particles
      for (const [k, v] of w.boxBounce) w.boxBounce.set(k, v + rawDt);
      for (const [k, v] of w.duckSquish) w.duckSquish.set(k, v + rawDt);
      const detonations: Particle[] = [];
      for (const p of w.particles) {
        p.age += rawDt;
        p.x += p.vx * rawDt;
        p.y += p.vy * rawDt;
        if (p.kind === 'coin' || p.kind === 'heart') {
          p.vy += 680 * rawDt;
        } else if (p.kind === 'spark') {
          p.vy += 260 * rawDt;
        } else if (p.kind === 'dust') {
          p.vx *= Math.pow(0.2, rawDt);
        } else if (p.kind === 'rocket') {
          p.vy += 180 * rawDt;
          if (p.age >= p.life) detonations.push(p);
        } else if (p.kind === 'twinkle') {
          const drag = Math.exp(-(p.drag ?? 2.6) * rawDt);
          p.vx *= drag;
          p.vy = p.vy * drag + (p.gravity ?? 85) * rawDt;
        } else if (p.kind === 'ribbon') {
          p.vx = p.vx * Math.exp(-2.2 * rawDt) + Math.sin(p.age * 5.2 + (p.phase ?? 0)) * 28 * rawDt;
          p.vy += (58 - p.vy) * (1 - Math.exp(-2.4 * rawDt));
        }
      }
      w.particles = w.particles.filter((p) => p.age < p.life);
      for (const det of detonations) {
        audioEngine.playFireworkPop(false);
        w.lights.push({
          x: det.x,
          y: det.y,
          color: det.color,
          radius: 195,
          intensity: 1.85,
          age: 0,
          life: 0.45,
        });
        w.particles.push({
          kind: 'ring',
          x: det.x,
          y: det.y,
          vx: 0,
          vy: 0,
          size: 12,
          age: 0,
          life: 0.48,
          color: det.color,
          emissive: 1.45,
        });
        const rays = 18;
        const gold: RGB = [1.0, 0.9, 0.48];
        for (let r = 0; r < rays; r++) {
          const ang = (Math.PI * 2 * r) / rays + (Math.random() - 0.5) * 0.16;
          const spd = 115 + Math.random() * 65;
          w.particles.push({
            kind: 'twinkle',
            x: det.x,
            y: det.y,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            size: 4.8 + Math.random() * 2.2,
            age: 0,
            life: 0.72 + Math.random() * 0.28,
            color: r % 3 === 0 ? gold : det.color,
            emissive: 1.45,
            phase: r * 0.9,
            drag: 2.8,
            gravity: 78,
          });
        }
      }

      // Update burst point lights
      for (const l of w.lights) l.age += rawDt;
      w.lights = w.lights.filter((l) => l.age < l.life);
      const activeLights: DynamicLight[] = w.lights.map((l) => {
        const k = Math.max(0, 1 - l.age / l.life);
        return {
          x: l.x,
          y: l.y,
          color: l.color,
          radius: l.radius,
          intensity: l.intensity * k * k,
        };
      });

      // Decay trauma, chromatic aberration, dash blur & damage flash
      w.trauma = Math.max(0, w.trauma - rawDt * 2.1);
      w.chroma = Math.max(0, w.chroma - rawDt * 2.6);
      w.dashBlur = Math.max(0, w.dashBlur - rawDt * 4.5);
      w.hurtFlash = Math.max(0, w.hurtFlash - rawDt * 2.2);

      const shakeMag = w.trauma * w.trauma * 10;
      const shakeX = (Math.random() * 2 - 1) * shakeMag;
      const shakeY = (Math.random() * 2 - 1) * shakeMag;

      // Smooth damped camera with velocity look-ahead
      const desiredAhead = w.dragon.facing * 52 + w.dragon.vx * 0.22;
      w.cameraLookAhead += (desiredAhead - w.cameraLookAhead) * (1 - Math.exp(-rawDt * 5.2));
      const desiredCam =
        w.dragon.x + HELD.breite * 0.5 + w.cameraLookAhead - curSicht * 0.48;
      const clampedCam = Math.max(0, Math.min(Math.max(0, w.station.breite - curSicht), desiredCam));
      w.cameraX += (clampedCam - w.cameraX) * (1 - Math.exp(-rawDt * 8.5));

      const pose = computeDragonPose(w.dragon, w.t);
      const blinkHidden =
        pose.isHurt && Math.floor((now / 1000) * 18) % 2 === 0;

      renderer.render(
        {
          station: w.station,
          pose,
          cameraX: w.cameraX,
          viewWidth: curSicht,
          time: now / 1000,
          worldTime: w.t,
          dragon: dragonRef.current,
          used: w.used,
          boxBounce: w.boxBounce,
          duckSquish: w.duckSquish,
          particles: w.particles,
          afterimages: w.afterimages,
          lights: activeLights,
          aimWorld: w.aimWorld,
          shakeX,
          shakeY,
          chroma: w.chroma,
          dashBlur: w.dashBlur,
          hurtFlash: w.hurtFlash,
          blinkHidden,
          encounter: w.encounter,
        },
        canvasW,
        canvasH,
      );

      // Update DOM option labels smoothly
      for (const ext of w.encounter.targets) {
        const el = etiketten.current.get(ext.index);
        if (!el) continue;
        const pos = targetWorldPos(ext, w.t);
        const x = pos.x + ext.width * 0.5;
        const y = pos.y - 9;
        el.style.transform = `translate(${(x - (w.cameraX + shakeX)) * curSkala}px, ${(y - shakeY) * curSkala}px) translate(-50%, -100%)`;
        el.style.opacity = ext.wordSolved ? '0.25' : '1';
      }

      // Throttled dash meter UI update (~15 Hz)
      if (now - lastDashUpdate > 66) {
        lastDashUpdate = now;
        setDashCharge(pose.dashCooldownRatio);
      }

      raf.current = requestAnimationFrame(frame);
    };

    raf.current = requestAnimationFrame(frame);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [phase, stufe]);

  function onStagePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const w = welt.current;
    const el = buehne.current;
    if (!w || !el) return;
    const rect = el.getBoundingClientRect();
    w.aimWorld = {
      x: (e.clientX - rect.left) / skala + w.cameraX,
      y: (e.clientY - rect.top) / skala,
    };
  }

  function onStagePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest('button')) return;
    const w = welt.current;
    const el = buehne.current;
    if (!w || !el || w.paused || w.answered) return;
    if (countdownRef.current !== null && countdownRef.current !== 'go') return;
    const rect = el.getBoundingClientRect();
    w.aimWorld = {
      x: (e.clientX - rect.left) / skala + w.cameraX,
      y: (e.clientY - rect.top) / skala,
    };
    setInput('firePressed', true);
  }

  function onStagePointerLeave() {
    if (welt.current) welt.current.aimWorld = null;
  }

  // --- Screens --------------------------------------------------------------------

  if (phase === 'wahl') {
    const bereit = !laedt && lernhilfe !== null;
    return (
      <div className="ws ws--menu">
        <div className="ws__dragons" role="tablist" aria-label="Drache & Stufe wählen">
          {STUFEN_REIHE.map((s) => {
            const d = DRAGONS[s];
            const r = fortschrittLesen(s, 'gemischt');
            const aktiv = s === stufe;
            return (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={aktiv}
                className={`dragon-card ${aktiv ? 'dragon-card--aktiv' : ''}`}
                style={{ '--dragon-glow': d.glowHex } as React.CSSProperties}
                onClick={() => onStufe(s)}
              >
                <div className="dragon-card__art">
                  <img src={d.portrait} alt={`${d.name} (${s})`} />
                </div>
                <div className="dragon-card__meta">
                  <span className="dragon-card__badge">{s}</span>
                  <strong>{d.name}</strong>
                  <span className="dragon-card__sub">
                    {r.bestePunkte > 0 ? `Rekord ${r.bestePunkte}` : d.title}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        <header className="ws__hero">
          <div className="ws__hero-info">
            <h2>
              {dragon.name} · <span>{stufe}</span>
            </h2>
            <p className="notiz">
              Zerschlage Kisten &amp; Kristalle, stampfe auf Enten &amp; Siegel, oder feuere{' '}
              <strong>Drachenatem</strong> (F/Klick) auf schwebende Runen &amp; Gegner.{' '}
              <strong>Dash</strong> (Shift/E) gibt Unverwundbarkeit!
            </p>
          </div>
          <button
            type="button"
            className="knopf knopf--gross knopf--primaer ws__play-cta"
            disabled={!bereit}
            onClick={() => starten('gemischt')}
          >
            Jetzt spielen
          </button>
        </header>

        <div className="kacheln">
          {[...KATEGORIEN, 'gemischt' as const].map((k) => (
            <button
              type="button"
              key={k}
              className="kachel"
              disabled={!bereit}
              onClick={() => starten(k)}
            >
              <span className="kachel__name">{KATEGORIE_TEXT[k]}</span>
              <span className="kachel__fuss">
                Rekord {fortschrittLesen(stufe, k).bestePunkte} · {LEBEN} Leben
              </span>
            </button>
          ))}
        </div>
        {laedt && <p className="laden">Wörter für {stufe} werden geladen …</p>}
        <p className="notiz ws__steuerung">
          <strong>Steuerung:</strong> ←/→ oder A/D laufen · ↑/W/Leertaste springen ·
          ↓/S Stampfen · F/Klick Drachenatem · Shift/E Dash.
        </p>
        {!onExitToMap && (
          <button
            type="button"
            className="knopf knopf--sekundaer"
            onClick={() => {
              const next = !ton;
              audioEngine.setEnabled(next);
              setLocalTon(next);
            }}
          >
            {ton ? 'Ton an' : 'Ton aus'}
          </button>
        )}
      </div>
    );
  }

  if (phase === 'ende') {
    const rekord = fortschrittLesen(stufe, kategorie);
    const falsche = verlauf.filter((v) => !v.richtig);
    const kingdom = KINGDOMS[stufe];
    const conquered = lastStageStars > 0;
    return (
      <div className={`ws ws--end ${conquered ? 'ws--end-conquered' : ''}`}>
        <CelebrationCanvas
          active={conquered}
          stufe={stufe}
          intensity={lastStageStars === 3 ? 'grand' : 'normal'}
        />
        <div
          className={`ws__end-banner ${conquered ? 'ws__end-banner--conquered' : ''}`}
          style={{ '--dragon-glow': dragon.glowHex } as React.CSSProperties}
        >
          <DragonCompanion
            stufe={stufe}
            size={84}
            mood={conquered ? 'celebrate' : 'locked'}
          />
          <div>
            <h2>
              {conquered
                ? stage
                  ? `${stage.landmark} gemeistert!`
                  : 'Ziel erreicht!'
                : 'Versuch es noch einmal'}
            </h2>
            <p className="notiz">
              {kingdom.name} · {stufe}
              {stage ? ` · Etappe ${stage.number}/${kingdom.stages.length}` : ''}
            </p>
            {stage && (
              <div
                className="dk-stage-panel__stars"
                aria-label={`${lastStageStars} von 3 Sternen`}
              >
                {[1, 2, 3].map((n) => (
                  <Star
                    key={n}
                    size={22}
                    className={n <= lastStageStars ? 'dk-star-pop' : ''}
                    style={
                      n <= lastStageStars
                        ? ({ '--star-delay': `${0.12 + (n - 1) * 0.18}s` } as React.CSSProperties)
                        : undefined
                    }
                    fill={n <= lastStageStars ? '#f5c451' : 'transparent'}
                    stroke={n <= lastStageStars ? '#f5c451' : 'var(--mute)'}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="ws__bilanz">
          <div className="punktestand">
            <span className="punktestand__zahl tabular-nums">{stand.punkte}</span>
            <span>Punkte</span>
          </div>
          <p className="notiz">
            {stand.richtig} von {fragen.length} richtig · beste Serie{' '}
            {stand.besteSerie} · Rekord {rekord.bestePunkte}
          </p>
        </div>
        {falsche.length > 0 && (
          <section className="ws__fehler">
            <h3>Noch einmal ansehen</h3>
            <ul>
              {falsche.map((v, i) => (
                <li key={i}>
                  <strong>{v.frage.frage}</strong>
                  <span className="notiz">
                    Richtig: <em>{v.frage.loesung}</em> — {v.frage.erklaerung}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="aktionen">
          {onExitToMap && (
            <button
              type="button"
              className="knopf knopf--gross knopf--primaer"
              onClick={onExitToMap}
            >
              Zur Karte
            </button>
          )}
          <button
            type="button"
            className={`knopf knopf--gross ${onExitToMap ? '' : 'knopf--primaer'}`}
            onClick={() => starten(kategorie)}
          >
            Nochmal
          </button>
        </div>
      </div>
    );
  }

  const w = welt.current;
  if (!w || !frage) return null;

  return (
    <div className="ws ws--playing">
      <header className="ws__leiste">
        <button
          type="button"
          className="knopf knopf--sekundaer"
          onClick={() => {
            window.clearTimeout(uhr.current);
            window.clearTimeout(revealUhr.current);
            countdownRef.current = null;
            setCountdown(null);
            audioEngine.stopMusic();
            if (onExitToMap) onExitToMap();
            else setPhase('wahl');
          }}
        >
          {onExitToMap ? '← Karte' : '← Drachen'}
        </button>
        <div className="ws__pilot">
          <img src={dragon.portrait} alt={dragon.name} />
          <span>
            {nr + 1} / {fragen.length}
          </span>
        </div>
        <span className="leben" aria-label={`${stand.leben} Leben`}>
          {Array.from({ length: LEBEN }, (_, i) => (
            <span key={i} className={i < stand.leben ? 'leben__voll' : 'leben__leer'}>
              {i < stand.leben ? '♥' : '♡'}
            </span>
          ))}
        </span>
        <span className="punktestand ws__punkte">
          <span className="punktestand__zahl">{stand.punkte}</span>
          {stand.serie > 1 && <span className="serie">×{Math.min(5, stand.serie)}</span>}
        </span>
        <div className="ws__dash-meter" title="Dash bereit (Shift / E)">
          <span>DASH</span>
          <div className="ws__dash-bar">
            <div
              className="ws__dash-fill"
              style={
                {
                  width: `${Math.round(dashCharge * 100)}%`,
                  background: dragon.glowHex,
                } as React.CSSProperties
              }
            />
          </div>
        </div>
        {!onExitToMap && (
          <button
            type="button"
            className="knopf knopf--sekundaer"
            onClick={() => {
              const next = !ton;
              audioEngine.setEnabled(next);
              if (next) audioEngine.startMusic();
              setLocalTon(next);
            }}
          >
            {ton ? 'Ton an' : 'Ton aus'}
          </button>
        )}
      </header>

      <div className="ws__frage" aria-live="polite">
        <span className="ws__hinweis">
          {frage.hinweis} · {MECHANIC_HINTS[w.encounter.mechanic]}
        </span>
        <strong>{frage.frage}</strong>
        {frage.vorlage && <span className="ws__vorlage">{frage.vorlage}</span>}
        {w.encounter.expectedWords.length > 0 && (
          <div className="ws__word-bridge" aria-label="Gesammelte Wörter">
            {w.encounter.expectedWords.map((_, wi) => {
              const filled = wordBuilt[wi];
              return (
                <span
                  key={wi}
                  className={`ws__word-slot ${filled ? 'ws__word-slot--filled' : ''}`}
                >
                  {filled ?? `${wi + 1}. ___`}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {webglFehler && <p className="fehler">{webglFehler}</p>}

      <div
        className="ws__buehne ws__buehne--gl"
        ref={buehne}
        style={{ height: HOEHE * skala, background: BIOMES[stufe].stageBgCss }}
        onPointerMove={onStagePointerMove}
        onPointerDown={onStagePointerDown}
        onPointerLeave={onStagePointerLeave}
      >
        <canvas
          ref={leinwand}
          className="ws__leinwand"
          style={{ width: sicht * skala, height: HOEHE * skala }}
          aria-hidden="true"
        />
        {w.encounter.targets.map((ext) => {
          const artikel = /^(der|die|das)$/.test(ext.text) ? ext.text : null;
          const zustand =
            urteil && urteil.ziel.index === ext.index
              ? urteil.richtig
                ? 'richtig'
                : 'falsch'
              : urteil && istRichtig(frage, ext.text)
                ? 'richtig'
                : w.used.has(ext.index) || ext.wordSolved
                  ? 'benutzt'
                  : '';
          return (
            <button
              type="button"
              key={`${nr}-${ext.index}`}
              ref={(el) => {
                if (el) etiketten.current.set(ext.index, el);
                else etiketten.current.delete(ext.index);
              }}
              className={`ws__etikett ${artikel ? `ws__etikett--${artikel}` : ''} ${
                zustand ? `ws__etikett--${zustand}` : ''
              }`}
              data-ziel={ext.index}
              data-art={ext.targetKind}
              disabled={w.answered || ext.wordSolved || (countdown !== null && countdown !== 'go')}
              onClick={() => {
                const welt2 = welt.current;
                if (countdownRef.current !== null && countdownRef.current !== 'go') return;
                if (!welt2 || welt2.answered || ext.wordSolved) return;
                if (ext.targetKind === 'rune_target' || ext.targetKind === 'word_stone') {
                  const pos = targetWorldPos(ext, welt2.t);
                  welt2.aimWorld = {
                    x: pos.x + ext.width * 0.5,
                    y: pos.y + ext.height * 0.5,
                  };
                  welt2.input.firePressed = true;
                } else {
                  welt2.auto = ext.index;
                }
              }}
            >
              {ext.text}
            </button>
          );
        })}

        {countdown !== null && (
          <div
            className={`ws__countdown ${countdown === 'go' ? 'ws__countdown--go' : ''}`}
            style={{ '--cd-accent': dragon.glowHex } as React.CSSProperties}
            role="status"
            aria-live="assertive"
          >
            <div className="ws__countdown-inner">
              {countdown !== 'go' && (
                <span className="ws__countdown-kicker">
                  {stage ? stage.landmark : KINGDOMS[stufe].name} · Bereit?
                </span>
              )}
              <span key={String(countdown)} className="ws__countdown-num">
                {countdown === 'go' ? 'Los!' : countdown}
              </span>
            </div>
          </div>
        )}

        {urteil && (
          <div
            className={`ws__karte ws__karte--${urteil.richtig ? 'richtig' : 'falsch'}`}
            role="status"
          >
            <strong>{urteil.richtig ? 'Richtig!' : 'Leider falsch.'}</strong>
            {!urteil.richtig && (
              <p>
                Richtig wäre: <em>{frage.loesung}</em>
              </p>
            )}
            <p>{frage.erklaerung}</p>
            <button
              type="button"
              className="knopf knopf--primaer weiter"
              onClick={weiter}
              autoFocus
            >
              {stand.leben <= 0 || nr + 1 >= fragen.length ? 'Zum Ergebnis' : 'Weiter →'}
            </button>
          </div>
        )}
      </div>

      <div className="ws__steuer ws__steuer--penta" aria-label="Steuerung">
        <button
          type="button"
          className="ws__knopf"
          aria-label="nach links"
          onPointerDown={(e) => {
            e.preventDefault();
            setInput('left', true);
          }}
          onPointerUp={() => setInput('left', false)}
          onPointerLeave={() => setInput('left', false)}
          onPointerCancel={() => setInput('left', false)}
        >
          ◀
        </button>
        <button
          type="button"
          className="ws__knopf"
          aria-label="nach rechts"
          onPointerDown={(e) => {
            e.preventDefault();
            setInput('right', true);
          }}
          onPointerUp={() => setInput('right', false)}
          onPointerLeave={() => setInput('right', false)}
          onPointerCancel={() => setInput('right', false)}
        >
          ▶
        </button>
        <button
          type="button"
          className="ws__knopf ws__knopf--fire"
          aria-label="Drachenatem feuern"
          onPointerDown={(e) => {
            e.preventDefault();
            setInput('firePressed', true);
          }}
        >
          🔥 Feuer
        </button>
        <button
          type="button"
          className="ws__knopf ws__knopf--dash"
          aria-label="Dash oder Stampfen"
          onPointerDown={(e) => {
            e.preventDefault();
            if (welt.current && !welt.current.dragon.onGround) {
              setInput('slamPressed', true);
            } else {
              setInput('dashPressed', true);
            }
          }}
        >
          ⚡ Dash
        </button>
        <button
          type="button"
          className="ws__knopf ws__knopf--sprung"
          aria-label="springen"
          onPointerDown={(e) => {
            e.preventDefault();
            if (welt.current?.paused) weiter();
            else {
              setInput('jumpHeld', true);
              setInput('jumpPressed', true);
            }
          }}
          onPointerUp={() => setInput('jumpHeld', false)}
          onPointerLeave={() => setInput('jumpHeld', false)}
          onPointerCancel={() => setInput('jumpHeld', false)}
        >
          ⤒
        </button>
      </div>
    </div>
  );
}
