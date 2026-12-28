/**
 * Expanded Stage Encounter Engine for Wortsprung — Dragon Kingdom.
 *
 * Preserves classic headbutt crates (`kiste`) & stomp ducks (`ente`) while adding:
 *  - Solid & gently moving elevated PBR platforms (`Platform`)
 *  - Aimed Elemental Dragon Breath Targets (`rune_target`)
 *  - Dash-Strike Faceted Crystals (`dash_crystal`)
 *  - Runic Pressure Pedestals (`pedestal` — Ground Slam or brief charge)
 *  - Sequential Sentence-Bridge Word Stones (`word_stone` for `art === 'bauen'`)
 *  - Articulated biome enemies (`moss_beetle`, `forest_wisp`, `ice_crab`,
 *    `snow_falcon`, `wind_sentinel`, `storm_orb`, `magma_brute`, `cinder_bat`)
 *  - Live Elemental Breath Projectiles (`BreathProjectile`)
 */

import { BODEN, ENTE, KISTE, entenX, type Frage, type Station, type Stufe, type Ziel } from '@pruefung/core';
import type { RGB } from './dragons';

export type StageMechanic =
  | 'classic'
  | 'breath_hunt'
  | 'dash_crystals'
  | 'pedestal_slam'
  | 'word_bridge'
  | 'mixed_trials';

export type TargetKind =
  | 'kiste'
  | 'ente'
  | 'rune_target'
  | 'dash_crystal'
  | 'pedestal'
  | 'word_stone';

export interface ExtendedTarget extends Ziel {
  targetKind: TargetKind;
  width: number;
  height: number;
  baseX: number;
  baseY: number;
  orbitAmpY: number;
  orbitSpeed: number;
  phaseOffset: number;
  chargeProgress: number; // 0..1 for pedestal activation
  shakeTimer: number;
  wordSolved: boolean;
}

export interface Platform {
  id: number;
  baseX: number;
  y: number;
  width: number;
  height: number;
  moveAmpX: number;
  moveSpeed: number;
  phase: number;
  style: 'wood' | 'ice' | 'marble' | 'obsidian';
}

export type EnemyKind =
  | 'moss_beetle'
  | 'forest_wisp'
  | 'ice_crab'
  | 'snow_falcon'
  | 'wind_sentinel'
  | 'storm_orb'
  | 'magma_brute'
  | 'cinder_bat';

export interface BiomeEnemy {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  width: number;
  height: number;
  patrolSpan: number;
  speed: number;
  phase: number;
  facing: 1 | -1;
  vx: number;
  vy: number;
  alive: boolean;
  deathTimer: number;
  telegraphTimer: number;
  hitFlash: number;
  flying: boolean;
}

export interface BreathProjectile {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  age: number;
  life: number;
  color: RGB;
  coreColor: RGB;
  stufe: Stufe;
  hitEnemyIds: Set<number>;
}

export interface EncounterState {
  mechanic: StageMechanic;
  questionMode: TargetKind;
  targets: ExtendedTarget[];
  platforms: Platform[];
  enemies: BiomeEnemy[];
  projectiles: BreathProjectile[];
  /** For `word_bridge` (`bauen`), tracks ordered target solution words */
  expectedWords: string[];
  collectedWords: string[];
  fireCooldown: number;
  slamActive: boolean;
  slamWaves: { x: number; y: number; age: number; life: number; color: RGB }[];
  nextProjId: number;
}

export const MECHANIC_LABELS: Record<StageMechanic, string> = {
  classic: 'Klassisch · Kisten & Enten',
  breath_hunt: 'Drachenfeuer-Jagd · Zielen & Feuern',
  dash_crystals: 'Runen-Sprint · Dash-Kristalle',
  pedestal_slam: 'Tempel-Siegel · Plattformen & Stampfen',
  word_bridge: 'Satz-Brücke · Wörter in Reihenfolge',
  mixed_trials: 'Drachen-Prüfung · Alle Spielarten',
};

export const MECHANIC_HINTS: Record<StageMechanic, string> = {
  classic: 'Kiste von unten stoßen oder auf die Ente springen.',
  breath_hunt: 'Mit der Maus zielen & F / Klick auf Runen-Schild feuern (oder Label klicken).',
  dash_crystals: 'Auf die Plattformen springen & mit Shift / E (Dash) durch den Kristall rasen.',
  pedestal_slam: 'Auf die passende Steinplatte springen & ↓ / S (Stampfen) drücken.',
  word_bridge: 'Die Wort-Runen der Reihe nach einsammeln oder abschießen, bis der Satz steht!',
  mixed_trials: 'Kisten, Enten, Runen, Kristalle & Siegel — jede Frage bringt eine neue Taktik.',
};

export function platformX(p: Platform, t: number): number {
  if (p.moveAmpX === 0) return p.baseX;
  return p.baseX + Math.sin(t * p.moveSpeed + p.phase) * p.moveAmpX;
}

export function platformDx(p: Platform, t: number, dt: number): number {
  if (p.moveAmpX === 0) return 0;
  return platformX(p, t + dt) - platformX(p, t);
}

export function targetWorldPos(target: ExtendedTarget, t: number): { x: number; y: number } {
  if (target.targetKind === 'ente') {
    return { x: entenX(target, t), y: target.baseY };
  }
  if (target.targetKind === 'rune_target') {
    const x = target.baseX + Math.sin(t * (target.orbitSpeed * 0.72) + target.phaseOffset) * 24;
    const y = target.baseY + Math.sin(t * target.orbitSpeed + target.phaseOffset * 1.4) * target.orbitAmpY;
    return { x, y };
  }
  if (target.targetKind === 'dash_crystal') {
    const x = target.baseX + Math.sin(t * (target.orbitSpeed * 0.55) + target.phaseOffset) * 14;
    const y = target.baseY + Math.sin(t * 2.4 + target.phaseOffset) * 5;
    return { x, y };
  }
  if (target.targetKind === 'word_stone') {
    const y = target.baseY + Math.sin(t * 2.1 + target.phaseOffset) * 4.5;
    return { x: target.baseX, y };
  }
  return { x: target.baseX, y: target.baseY };
}

function platformStyleForStufe(stufe: Stufe): Platform['style'] {
  switch (stufe) {
    case 'A1':
      return 'wood';
    case 'A2':
      return 'ice';
    case 'B1':
      return 'marble';
    case 'B2':
      return 'obsidian';
  }
}

export function projectileColorsForStufe(stufe: Stufe): { color: RGB; core: RGB } {
  switch (stufe) {
    case 'A1':
      return { color: [0.36, 0.96, 0.42], core: [0.9, 1.0, 0.76] };
    case 'A2':
      return { color: [0.46, 0.88, 1.0], core: [0.94, 0.99, 1.0] };
    case 'B1':
      return { color: [0.38, 0.74, 1.0], core: [0.96, 0.96, 1.0] };
    case 'B2':
      return { color: [1.0, 0.44, 0.12], core: [1.0, 0.94, 0.62] };
  }
}

function enemyPairForStufe(stufe: Stufe): { ground: EnemyKind; air: EnemyKind } {
  switch (stufe) {
    case 'A1':
      return { ground: 'moss_beetle', air: 'forest_wisp' };
    case 'A2':
      return { ground: 'ice_crab', air: 'snow_falcon' };
    case 'B1':
      return { ground: 'wind_sentinel', air: 'storm_orb' };
    case 'B2':
      return { ground: 'magma_brute', air: 'cinder_bat' };
  }
}

/**
 * Chooses the active target mechanic for the current question station.
 */
function resolveQuestionMode(
  frage: Frage,
  stageMechanic: StageMechanic,
  stationNr: number,
): TargetKind {
  if (frage.art === 'bauen') {
    return 'word_stone';
  }
  switch (stageMechanic) {
    case 'classic':
      return stationNr % 3 === 1 ? 'ente' : 'kiste';
    case 'breath_hunt':
      return 'rune_target';
    case 'dash_crystals':
      return 'dash_crystal';
    case 'pedestal_slam':
      return 'pedestal';
    case 'word_bridge':
      // Fallback if non-bauen question ever lands in a mixed pool
      return stationNr % 2 === 0 ? 'rune_target' : 'kiste';
    case 'mixed_trials': {
      const cycle: TargetKind[] = ['rune_target', 'dash_crystal', 'pedestal', 'kiste', 'ente'];
      return cycle[stationNr % cycle.length]!;
    }
  }
}

/**
 * Deterministically constructs elevated platforms, varied interactive targets,
 * and fair biome enemies for a single question station.
 */
export function buildEncounterForStation(
  station: Station,
  stufe: Stufe,
  mechanic: StageMechanic,
  stationNr: number,
): EncounterState {
  const frage = station.frage;
  const questionMode = resolveQuestionMode(frage, mechanic, stationNr);
  const style = platformStyleForStufe(stufe);
  const platforms: Platform[] = [];
  const targets: ExtendedTarget[] = [];

  const arenaWidth = Math.max(station.breite, frage.art === 'bauen' ? 860 : 720);
  const options = station.ziele;

  if (questionMode === 'kiste' || questionMode === 'ente') {
    // Preserve exact core targets AND add optional scenic stepped platforms for tactical dodging!
    for (const z of options) {
      targets.push({
        ...z,
        targetKind: z.art,
        width: z.art === 'kiste' ? KISTE.breite : ENTE.breite,
        height: z.art === 'kiste' ? KISTE.hoehe : ENTE.hoehe,
        baseX: z.x,
        baseY: z.y,
        orbitAmpY: 0,
        orbitSpeed: 0,
        phaseOffset: 0,
        chargeProgress: 0,
        shakeTimer: 0,
        wordSolved: false,
      });
    }
    // High vantage stone/wood platforms that don't block crate headbutts
    if (mechanic !== 'classic' || stationNr > 0) {
      platforms.push({
        id: 0,
        baseX: 112,
        y: 236,
        width: 78,
        height: 14,
        moveAmpX: 0,
        moveSpeed: 0,
        phase: 0,
        style,
      });
      platforms.push({
        id: 1,
        baseX: arenaWidth - 150,
        y: 224,
        width: 82,
        height: 14,
        moveAmpX: stationNr % 2 === 1 ? 22 : 0,
        moveSpeed: 1.15,
        phase: stationNr * 0.7,
        style,
      });
    }
  } else if (questionMode === 'rune_target') {
    // Levitating Runic Shields arranged at scenic altitudes + stepped vantage platforms
    const count = Math.max(1, options.length);
    const leftEdge = 175;
    const rightEdge = arenaWidth - 95;
    const step = count > 1 ? (rightEdge - leftEdge) / (count - 1) : 0;

    // Scenic platforms for jumping & firing from elevated perches
    for (let p = 0; p < 3; p++) {
      const px = 140 + p * ((arenaWidth - 280) / 2);
      platforms.push({
        id: p,
        baseX: px,
        y: p === 1 ? 206 : 238,
        width: 84,
        height: 14,
        moveAmpX: p === 1 ? 24 : 0,
        moveSpeed: 1.1,
        phase: p * 1.4 + stationNr,
        style,
      });
    }

    for (let i = 0; i < options.length; i++) {
      const z = options[i]!;
      const tx = leftEdge + i * step;
      const ty = 114 + (i % 2) * 44;
      targets.push({
        ...z,
        x: tx - 21,
        y: ty - 21,
        targetKind: 'rune_target',
        width: 42,
        height: 42,
        baseX: tx - 21,
        baseY: ty - 21,
        orbitAmpY: 9 + (i % 2) * 5,
        orbitSpeed: 1.65 + (i % 3) * 0.25,
        phaseOffset: i * 1.3 + stationNr * 0.7,
        chargeProgress: 0,
        shakeTimer: 0,
        wordSolved: false,
      });
    }
  } else if (questionMode === 'dash_crystal') {
    // Faceted Dash Crystals perched along elevated rails so the dragon runs, leaps & dashes!
    const count = Math.max(1, options.length);
    const leftEdge = 160;
    const rightEdge = arenaWidth - 105;
    const step = count > 1 ? (rightEdge - leftEdge) / (count - 1) : 0;

    for (let i = 0; i < options.length; i++) {
      const z = options[i]!;
      const cx = leftEdge + i * step;
      const elevated = i % 2 === 1;
      const platY = elevated ? 216 : 244;
      platforms.push({
        id: i,
        baseX: cx - 44,
        y: platY,
        width: 88,
        height: 14,
        moveAmpX: 0,
        moveSpeed: 0,
        phase: 0,
        style,
      });
      const cy = platY - 46;
      targets.push({
        ...z,
        x: cx - 18,
        y: cy,
        targetKind: 'dash_crystal',
        width: 36,
        height: 40,
        baseX: cx - 18,
        baseY: cy,
        orbitAmpY: 5,
        orbitSpeed: 1.4,
        phaseOffset: i * 1.1,
        chargeProgress: 0,
        shakeTimer: 0,
        wordSolved: false,
      });
    }
  } else if (questionMode === 'pedestal') {
    // Solid elevated stone platforms crowned with Runic Seal Pedestals
    const count = Math.max(1, options.length);
    const leftEdge = 165;
    const rightEdge = arenaWidth - 110;
    const step = count > 1 ? (rightEdge - leftEdge) / (count - 1) : 0;

    for (let i = 0; i < options.length; i++) {
      const z = options[i]!;
      const px = leftEdge + i * step;
      const py = i % 2 === 0 ? 236 : 196;
      platforms.push({
        id: i,
        baseX: px - 48,
        y: py,
        width: 96,
        height: 15,
        moveAmpX: 0,
        moveSpeed: 0,
        phase: 0,
        style,
      });
      targets.push({
        ...z,
        x: px - 26,
        y: py - 14,
        targetKind: 'pedestal',
        width: 52,
        height: 14,
        baseX: px - 26,
        baseY: py - 14,
        orbitAmpY: 0,
        orbitSpeed: 0,
        phaseOffset: 0,
        chargeProgress: 0,
        shakeTimer: 0,
        wordSolved: false,
      });
    }
  } else {
    // `word_stone` for `art === 'bauen'` sentence assembly!
    const count = Math.max(1, options.length);
    const leftEdge = 148;
    const rightEdge = arenaWidth - 96;
    const step = count > 1 ? (rightEdge - leftEdge) / (count - 1) : 0;

    // 3 helpful intermediate sky stones so climbing feels fluid
    for (let p = 0; p < 3; p++) {
      platforms.push({
        id: p,
        baseX: 165 + p * ((arenaWidth - 340) / 2),
        y: p === 1 ? 212 : 240,
        width: 82,
        height: 13,
        moveAmpX: 0,
        moveSpeed: 0,
        phase: 0,
        style,
      });
    }

    for (let i = 0; i < options.length; i++) {
      const z = options[i]!;
      const wx = leftEdge + i * step;
      const wy = 132 + (i % 3) * 38;
      targets.push({
        ...z,
        x: wx - 21,
        y: wy,
        targetKind: 'word_stone',
        width: 42,
        height: 36,
        baseX: wx - 21,
        baseY: wy,
        orbitAmpY: 4.5,
        orbitSpeed: 2.0,
        phaseOffset: i * 0.9,
        chargeProgress: 0,
        shakeTimer: 0,
        wordSolved: false,
      });
    }
  }

  // Normalize station width if we expanded arena
  station.breite = Math.max(station.breite, arenaWidth);

  // Spawn 1-2 fair biome enemies (fewer on A1 early stages, richer on A2/B1/B2 & trials)
  const enemies: BiomeEnemy[] = [];
  const pair = enemyPairForStufe(stufe);
  const difficultyBoost = stufe === 'A1' ? 0 : stufe === 'A2' ? 1 : stufe === 'B1' ? 2 : 3;
  const enemyCount =
    mechanic === 'classic' && stationNr === 0 && stufe === 'A1'
      ? 1
      : mechanic === 'mixed_trials' || mechanic === 'dash_crystals'
        ? 2
        : 1 + (stationNr % 2 === 1 ? 1 : 0);

  for (let e = 0; e < enemyCount; e++) {
    const isAir = e === 1 || (e === 0 && stationNr % 3 === 2);
    const kind = isAir ? pair.air : pair.ground;
    const spanCenter =
      enemyCount === 1
        ? arenaWidth * 0.56
        : e === 0
          ? arenaWidth * 0.42
          : arenaWidth * 0.72;
    const patrolSpan = isAir ? 88 : 74;
    const speed = (isAir ? 62 : 52) + difficultyBoost * 9 + Math.min(18, stationNr * 2);
    const w = isAir ? 30 : 32;
    const h = isAir ? 26 : 24;
    const baseY = isAir ? 176 + (stationNr % 2) * 24 : BODEN - h;

    enemies.push({
      id: e + 1,
      kind,
      x: spanCenter,
      y: baseY,
      baseX: spanCenter,
      baseY,
      width: w,
      height: h,
      patrolSpan,
      speed,
      phase: e * 2.1 + stationNr * 0.85,
      facing: e % 2 === 0 ? 1 : -1,
      vx: speed,
      vy: 0,
      alive: true,
      deathTimer: 0,
      telegraphTimer: 0,
      hitFlash: 0,
      flying: isAir,
    });
  }

  const expectedWords =
    frage.art === 'bauen' ? frage.loesung.trim().split(/\s+/).filter(Boolean) : [];

  return {
    mechanic,
    questionMode,
    targets,
    platforms,
    enemies,
    projectiles: [],
    expectedWords,
    collectedWords: [],
    fireCooldown: 0,
    slamActive: false,
    slamWaves: [],
    nextProjId: 1,
  };
}
