import type { Stufe } from '@pruefung/core';
import { KINGDOMS } from './kingdoms';

const STORAGE_KEY = 'wortsprung:kingdom-progress:v1';

export type StageState = 'completed' | 'current' | 'available' | 'locked';

export interface StageRecord {
  completed: boolean;
  stars: 0 | 1 | 2 | 3;
  bestScore: number;
  bestCorrect: number;
  totalQuestions: number;
  attempts: number;
  lastPlayedAt: number;
}

type ProgressStore = Partial<Record<Stufe, Record<string, StageRecord>>>;

const EMPTY_RECORD: StageRecord = {
  completed: false,
  stars: 0,
  bestScore: 0,
  bestCorrect: 0,
  totalQuestions: 0,
  attempts: 0,
  lastPlayedAt: 0,
};

function readStore(): ProgressStore {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ProgressStore) : {};
  } catch {
    return {};
  }
}

function writeStore(store: ProgressStore): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function getStageRecord(stufe: Stufe, stageId: string): StageRecord {
  const store = readStore();
  const saved = store[stufe]?.[stageId];
  if (!saved) return { ...EMPTY_RECORD };
  return {
    ...EMPTY_RECORD,
    ...saved,
  };
}

export function computeStars(
  correct: number,
  total: number,
  livesLeft: number,
): 0 | 1 | 2 | 3 {
  if (total <= 0) return 0;
  const ratio = correct / total;
  if (livesLeft <= 0 && ratio < 0.5) return 0;
  if (ratio >= 0.92 && livesLeft >= 2) return 3;
  if (ratio >= 0.72) return 2;
  if (livesLeft > 0 || ratio >= 0.5) return 1;
  return 0;
}

export function recordStageResult(
  stufe: Stufe,
  stageId: string,
  result: {
    score: number;
    correct: number;
    total: number;
    livesLeft: number;
  },
): StageRecord {
  const store = readStore();
  const prev = store[stufe]?.[stageId] ?? EMPTY_RECORD;
  const stars = computeStars(result.correct, result.total, result.livesLeft);
  const completedNow = stars > 0;
  const next: StageRecord = {
    completed: prev.completed || completedNow,
    stars: Math.max(prev.stars, stars) as 0 | 1 | 2 | 3,
    bestScore: Math.max(prev.bestScore, result.score),
    bestCorrect: Math.max(prev.bestCorrect, result.correct),
    totalQuestions: result.total > 0 ? result.total : prev.totalQuestions,
    attempts: prev.attempts + 1,
    lastPlayedAt: Date.now(),
  };

  store[stufe] = {
    ...(store[stufe] ?? {}),
    [stageId]: next,
  };
  writeStore(store);
  return next;
}

export interface StageStatusInfo {
  state: StageState;
  record: StageRecord;
}

/**
 * Returns unlock status for every stage inside a kingdom.
 * Main route stages unlock sequentially (Stage 1 always unlocked; each
 * subsequent main stage unlocks once its preceding main stage is completed).
 * Optional Trial/Bonus stages unlock via `alwaysUnlocked` or `unlockAfterId`.
 */
export function getKingdomStageStatuses(stufe: Stufe): StageStatusInfo[] {
  const stages = KINGDOMS[stufe].stages;
  const store = readStore();
  const records = store[stufe] ?? {};

  const mainStages = stages.filter((s) => !s.isTrial);
  const mainIndexMap = new Map<string, number>();
  mainStages.forEach((s, i) => mainIndexMap.set(s.id, i));

  let currentAssigned = false;
  return stages.map((stage) => {
    const record: StageRecord = {
      ...EMPTY_RECORD,
      ...(records[stage.id] ?? {}),
    };
    if (record.completed) {
      return { state: 'completed', record };
    }

    let unlocked = false;
    if (stage.isTrial) {
      if (stage.alwaysUnlocked) {
        unlocked = true;
      } else if (stage.unlockAfterId) {
        unlocked = Boolean(records[stage.unlockAfterId]?.completed);
      } else {
        unlocked = true;
      }
    } else {
      const mIdx = mainIndexMap.get(stage.id) ?? 0;
      unlocked =
        mIdx === 0 || Boolean(records[mainStages[mIdx - 1]!.id]?.completed);
    }

    if (unlocked && !currentAssigned && !stage.isTrial) {
      currentAssigned = true;
      return { state: 'current', record };
    }
    if (unlocked) {
      return { state: 'available', record };
    }
    return { state: 'locked', record };
  });
}

export interface KingdomSummary {
  stufe: Stufe;
  completedCount: number;
  totalStages: number;
  totalStars: number;
  maxStars: number;
  isComplete: boolean;
  currentStageIndex: number;
}

export function getKingdomSummary(stufe: Stufe): KingdomSummary {
  const statuses = getKingdomStageStatuses(stufe);
  const totalStages = statuses.length;
  const completedCount = statuses.filter((s) => s.state === 'completed').length;
  const totalStars = statuses.reduce((sum, s) => sum + s.record.stars, 0);
  const currentIdx = statuses.findIndex((s) => s.state === 'current');
  return {
    stufe,
    completedCount,
    totalStages,
    totalStars,
    maxStars: totalStages * 3,
    isComplete: totalStages > 0 && completedCount === totalStages,
    currentStageIndex:
      currentIdx >= 0 ? currentIdx : Math.max(0, totalStages - 1),
  };
}
