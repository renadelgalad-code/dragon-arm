import { useCallback, useEffect, useRef, useState } from 'react';
import { STUFEN_REIHE, type Lernhilfe, type Stufe } from '@pruefung/core';
import { AudioControl } from './components/AudioControl';
import { DragonHub } from './components/DragonHub';
import {
  WorldTransition,
  type TransitionPayload,
} from './components/WorldTransition';
import { WorldMapView } from './components/WorldMapView';
import { audioEngine } from './lib/audioEngine';
import { lernhilfeLaden } from './lib/content';
import { KINGDOMS, type StageDefinition } from './lib/kingdoms';
import { recordStageResult } from './lib/kingdomProgress';
import { Wortsprung } from './screens/Wortsprung';

const STUFE_KEY = 'wortsprung-stufe';

type AppView = 'hub' | 'map' | 'play';

function startStufe(): Stufe {
  try {
    const gespeichert = localStorage.getItem(STUFE_KEY) as Stufe | null;
    if (gespeichert && STUFEN_REIHE.includes(gespeichert)) return gespeichert;
  } catch {
    // Ignore storage access errors.
  }
  return 'A1';
}

export default function App() {
  const [view, setView] = useState<AppView>('hub');
  const [stufe, setStufe] = useState<Stufe>(startStufe);
  const [activeStage, setActiveStage] = useState<StageDefinition | null>(null);
  const [lastStageId, setLastStageId] = useState<string | null>(null);
  const [progressVersion, setProgressVersion] = useState(0);
  const [playInstanceKey, setPlayInstanceKey] = useState(0);

  const [cache, setCache] = useState<Partial<Record<Stufe, Lernhilfe>>>({});
  const [laedt, setLaedt] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);

  const [soundEnabled, setSoundEnabled] = useState(() =>
    audioEngine.isEnabled(),
  );
  const [musicVol, setMusicVol] = useState(() => audioEngine.getMusicVolume());

  const [transition, setTransition] = useState<TransitionPayload | null>(null);
  const transitionSeqRef = useRef(1);
  const pendingTimerRef = useRef<number | undefined>(undefined);

  const lernhilfe = cache[stufe] ?? null;
  const kingdom = KINGDOMS[stufe];

  useEffect(() => {
    document.documentElement.dataset.stufe = stufe;
    try {
      localStorage.setItem(STUFE_KEY, stufe);
    } catch {
      // Ignore storage access errors.
    }
  }, [stufe]);

  useEffect(() => {
    return () => {
      window.clearTimeout(pendingTimerRef.current);
      audioEngine.dispose();
    };
  }, []);

  useEffect(() => {
    if (cache[stufe]) {
      setFehler(null);
      setLaedt(false);
      return;
    }
    let abgebrochen = false;
    setLaedt(true);
    setFehler(null);
    lernhilfeLaden(stufe)
      .then((daten) => {
        if (abgebrochen) return;
        setCache((alt) => ({ ...alt, [stufe]: daten }));
      })
      .catch(() => {
        if (abgebrochen) return;
        setFehler(`Die Inhalte für ${stufe} konnten nicht geladen werden.`);
      })
      .finally(() => {
        if (!abgebrochen) setLaedt(false);
      });
    return () => {
      abgebrochen = true;
    };
  }, [stufe, cache]);

  const runTransition = useCallback(
    (targetStufe: Stufe, label: string, apply: () => void) => {
      window.clearTimeout(pendingTimerRef.current);
      const id = transitionSeqRef.current++;
      setTransition({ id, stufe: targetStufe, label });
      pendingTimerRef.current = window.setTimeout(apply, 260);
    },
    [],
  );

  const handleTransitionDone = useCallback((id: number) => {
    setTransition((curr) => (curr && curr.id === id ? null : curr));
  }, []);

  const enterKingdom = useCallback(
    (target: Stufe) => {
      const targetKingdom = KINGDOMS[target];
      runTransition(target, targetKingdom.name, () => {
        setStufe(target);
        setActiveStage(null);
        setLastStageId(null);
        setView('map');
      });
    },
    [runTransition],
  );

  const openHub = useCallback(() => {
    audioEngine.stopMusic();
    setActiveStage(null);
    setView('hub');
  }, []);

  const startStage = useCallback(
    (stage: StageDefinition) => {
      runTransition(stufe, `${stage.landmark} · ${stufe}`, () => {
        setActiveStage(stage);
        setLastStageId(stage.id);
        setPlayInstanceKey((k) => k + 1);
        setView('play');
      });
    },
    [runTransition, stufe],
  );

  const exitToMap = useCallback(() => {
    audioEngine.stopMusic();
    setActiveStage(null);
    setProgressVersion((v) => v + 1);
    setView('map');
  }, []);

  const handleStageFinish = useCallback(
    (result: {
      score: number;
      correct: number;
      total: number;
      livesLeft: number;
    }) => {
      if (!activeStage) return;
      recordStageResult(stufe, activeStage.id, result);
      setProgressVersion((v) => v + 1);
    },
    [activeStage, stufe],
  );

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      audioEngine.setEnabled(next);
      if (next && view === 'play') audioEngine.startMusic();
      return next;
    });
  }, [view]);

  const changeVolume = useCallback(
    (next: number) => {
      setMusicVol(next);
      audioEngine.setMusicVolume(next);
      if (next > 0 && !soundEnabled) {
        audioEngine.setEnabled(true);
        if (view === 'play') audioEngine.startMusic();
        setSoundEnabled(true);
      }
    },
    [soundEnabled, view],
  );

  const resetVolume = useCallback(() => {
    audioEngine.resetMusicVolume();
    setMusicVol(audioEngine.getMusicVolume());
  }, []);

  return (
    <div className="app">
      <header className="kopf kopf--dk">
        <button
          type="button"
          className="kopf__marke kopf__marke--dk"
          onClick={openHub}
        >
          Wortsprung
        </button>
        <div className="kopf__nav-center">
          <span className="kopf__modul">
            {view === 'hub'
              ? 'Dragon Kingdom'
              : view === 'map'
                ? kingdom.name
                : activeStage
                  ? activeStage.landmark
                  : kingdom.name}
          </span>
        </div>
        <AudioControl
          enabled={soundEnabled}
          volume={musicVol}
          onToggleEnabled={toggleSound}
          onVolumeChange={changeVolume}
          onResetVolume={resetVolume}
        />
      </header>

      <main
        className={`inhalt ${view === 'play' ? 'inhalt--spiel' : 'inhalt--welt'}`}
      >
        {fehler && view !== 'hub' && <p className="fehler">{fehler}</p>}

        {view === 'hub' && (
          <DragonHub
            activeStufe={stufe}
            progressVersion={progressVersion}
            onEnterKingdom={enterKingdom}
          />
        )}

        {view === 'map' && (
          <WorldMapView
            stufe={stufe}
            lernhilfe={lernhilfe}
            laedt={laedt}
            progressVersion={progressVersion}
            initialStageId={lastStageId}
            onBackToHub={openHub}
            onStartStage={startStage}
          />
        )}

        {view === 'play' && (
          <Wortsprung
            key={playInstanceKey}
            stufe={stufe}
            lernhilfe={lernhilfe}
            laedt={laedt}
            onStufe={setStufe}
            stage={activeStage}
            soundEnabled={soundEnabled}
            onExitToMap={exitToMap}
            onStageFinish={handleStageFinish}
          />
        )}
      </main>

      <WorldTransition
        transition={transition}
        onDone={handleTransitionDone}
      />
    </div>
  );
}
