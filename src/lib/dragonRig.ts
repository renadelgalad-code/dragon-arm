/**
 * Pure math & procedural animation engine for the Wortsprung dragon hero.
 * Includes snappy platformer physics (acceleration, friction, variable jump,
 * coyote time, jump buffering, dash with i-frames), analytical 2-bone Inverse
 * Kinematics (IK) for feet planted on terrain, secondary motion (torso lean,
 * head tracking, breathing, squash & stretch, wing articulation), and Verlet
 * chains for the spiked tail and flowing scarf/hoodie strings.
 */

import {
  ABPRALL,
  BODEN,
  ENTE,
  HELD,
  KISTE,
  KOPFSTOSS,
  entenX,
  type Station,
  type Ziel,
} from '@pruefung/core';
import {
  platformDx,
  platformX,
  projectileColorsForStufe,
  targetWorldPos,
  type BiomeEnemy,
  type EncounterState,
  type ExtendedTarget,
} from './encounterSystem';

export interface Vec2 {
  x: number;
  y: number;
}

export interface VerletNode {
  x: number;
  y: number;
  px: number;
  py: number;
}

export interface VerletChain {
  nodes: VerletNode[];
  segLen: number;
  gravity: number;
  damping: number;
}

export interface DragonInput {
  left: boolean;
  right: boolean;
  jumpHeld: boolean;
  jumpPressed: boolean;
  dashPressed: boolean;
  slamPressed?: boolean;
  firePressed?: boolean;
}

export interface IKLeg {
  hip: Vec2;
  knee: Vec2;
  foot: Vec2;
  target: Vec2;
  planted: boolean;
  angleThigh: number;
  angleShin: number;
  angleFoot: number;
}

export interface DragonPose {
  rootX: number;
  rootY: number;
  facing: 1 | -1;
  squashX: number;
  squashY: number;
  torsoLean: number;
  torsoBob: number;
  breath: number;
  headAngle: number;
  wingFlap: number;
  armSwing: number;
  gaitPhase: number;
  legs: [IKLeg, IKLeg];
  tail: VerletChain;
  scarf: VerletChain;
  dashActive: boolean;
  dashCooldownRatio: number;
  invulnTimer: number;
  isHurt: boolean;
  velocity: Vec2;
  onGround: boolean;
}

export type DragonEvent =
  | { type: 'jump' }
  | { type: 'dash'; dir: 1 | -1 }
  | { type: 'land'; strength: number; x: number; y: number }
  | { type: 'footstep'; x: number; y: number; intensity: number }
  | { type: 'headbutt'; goal: Ziel; x: number; y: number }
  | { type: 'stomp'; goal: Ziel; x: number; y: number }
  | { type: 'slam'; x: number; y: number }
  | { type: 'breath_fire'; x: number; y: number }
  | { type: 'rune_hit'; target: ExtendedTarget; x: number; y: number }
  | { type: 'crystal_shatter'; target: ExtendedTarget; x: number; y: number }
  | { type: 'pedestal_activate'; target: ExtendedTarget; x: number; y: number }
  | { type: 'word_collect'; target: ExtendedTarget; x: number; y: number }
  | { type: 'enemy_defeat'; enemy: BiomeEnemy; x: number; y: number }
  | { type: 'enemy_hit'; enemy: BiomeEnemy; x: number; y: number };

export interface DragonPhysicsState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 1 | -1;
  coyoteTimer: number;
  jumpBufferTimer: number;
  jumpCutDone: boolean;
  dashTimer: number;
  dashCooldown: number;
  dashDir: 1 | -1;
  invulnTimer: number;
  knockbackTimer: number;
  /** Animation & secondary motion state */
  gaitPhase: number;
  prevStepSin: number;
  breathPhase: number;
  squashX: number;
  squashY: number;
  torsoLean: number;
  headAngle: number;
  wingFlap: number;
  wingVel: number;
  /** Previous foot contact flag to trigger step SFX once per plant */
  footPlantedPrev: [boolean, boolean];
  tail: VerletChain;
  scarf: VerletChain;
}

// Tuned platformer constants matching @pruefung/core world scale (HOEHE = 360, BODEN = 300)
const RUN_MAX_SPEED = 235;
const GROUND_ACCEL = 1850;
const GROUND_DECEL = 2200;
const AIR_ACCEL = 1320;
const AIR_DECEL = 680;
const GRAVITY_UP = 1650;
const GRAVITY_DOWN = 2250;
const JUMP_VELOCITY = -625;
const JUMP_CUT_MULT = 0.48;
const COYOTE_TIME = 0.11;
const JUMP_BUFFER_TIME = 0.12;
const DASH_SPEED = 540;
const DASH_DURATION = 0.15;
const DASH_COOLDOWN = 0.65;
const MAX_FALL_SPEED = 780;

// Skeletal limb lengths (in logical world pixels — hero slightly larger visually while hitbox matches HELD)
export const THIGH_LEN = 11.5;
export const SHIN_LEN = 11.5;

export function createChain(
  startX: number,
  startY: number,
  count: number,
  segLen: number,
  gravity: number,
  damping = 0.9,
): VerletChain {
  const nodes: VerletNode[] = [];
  for (let i = 0; i < count; i++) {
    nodes.push({
      x: startX - i * segLen,
      y: startY + i * 0.6,
      px: startX - i * segLen,
      py: startY + i * 0.6,
    });
  }
  return { nodes, segLen, gravity, damping };
}

export function stepVerlet(
  chain: VerletChain,
  anchorX: number,
  anchorY: number,
  windX: number,
  windY: number,
  dt: number,
  floorY: number,
): void {
  const n = chain.nodes;
  if (n.length === 0) return;

  // Pin head node
  n[0]!.x = anchorX;
  n[0]!.y = anchorY;
  n[0]!.px = anchorX;
  n[0]!.py = anchorY;

  const dt2 = dt * dt;
  for (let i = 1; i < n.length; i++) {
    const node = n[i]!;
    const vx = (node.x - node.px) * chain.damping;
    const vy = (node.y - node.py) * chain.damping;
    node.px = node.x;
    node.py = node.y;
    node.x += vx + windX * dt2;
    node.y += vy + (chain.gravity + windY) * dt2;
    if (node.y > floorY) node.y = floorY;
  }

  // Distance constraints (4 relaxation passes for crisp stability)
  for (let iter = 0; iter < 4; iter++) {
    n[0]!.x = anchorX;
    n[0]!.y = anchorY;
    for (let i = 0; i < n.length - 1; i++) {
      const a = n[i]!;
      const b = n[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 0.0001;
      const diff = (dist - chain.segLen) / dist;
      if (i === 0) {
        b.x -= dx * diff;
        b.y -= dy * diff;
      } else {
        a.x += dx * diff * 0.45;
        a.y += dy * diff * 0.45;
        b.x -= dx * diff * 0.55;
        b.y -= dy * diff * 0.55;
      }
      if (b.y > floorY) b.y = floorY;
    }
  }
}

/**
 * Analytical 2-bone Inverse Kinematics solver (law of cosines).
 * bendDir = 1 bends the knee forward (natural humanoid/dragon leg bend).
 */
export function solveTwoBoneIK(
  hip: Vec2,
  target: Vec2,
  len1: number,
  len2: number,
  bendDir: 1 | -1,
): { knee: Vec2; foot: Vec2; angleThigh: number; angleShin: number } {
  const dx = target.x - hip.x;
  const dy = target.y - hip.y;
  const maxReach = Math.max(0.01, len1 + len2 - 0.15);
  const minReach = Math.abs(len1 - len2) + 0.15;
  const dist = Math.max(minReach, Math.min(maxReach, Math.hypot(dx, dy)));

  const baseAngle = Math.atan2(dy, dx);
  const cosAngle = Math.max(
    -1,
    Math.min(1, (len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist)),
  );
  const kneeOffset = Math.acos(cosAngle);
  // In screen space (y down), forward knee for facing right bends toward +x (subtract angle when dy>0)
  const angleThigh = baseAngle - bendDir * kneeOffset;

  const knee: Vec2 = {
    x: hip.x + Math.cos(angleThigh) * len1,
    y: hip.y + Math.sin(angleThigh) * len1,
  };
  const foot: Vec2 = {
    x: hip.x + Math.cos(baseAngle) * dist,
    y: hip.y + Math.sin(baseAngle) * dist,
  };
  const angleShin = Math.atan2(foot.y - knee.y, foot.x - knee.x);
  return { knee, foot, angleThigh, angleShin };
}

/** Gentle procedural ground surface height undulation (visual only, keeps physics fair) */
export function terrainVisualHeight(worldX: number): number {
  return BODEN + Math.sin(worldX * 0.025) * 0.9 + Math.sin(worldX * 0.07) * 0.4;
}

export function createDragonState(station: Station): DragonPhysicsState {
  const startX = station.startX;
  const startY = BODEN - HELD.hoehe;
  return {
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
    onGround: true,
    facing: 1,
    coyoteTimer: COYOTE_TIME,
    jumpBufferTimer: 0,
    jumpCutDone: false,
    dashTimer: 0,
    dashCooldown: 0,
    dashDir: 1,
    invulnTimer: 0,
    knockbackTimer: 0,
    gaitPhase: 0,
    prevStepSin: 0,
    breathPhase: 0,
    squashX: 1,
    squashY: 1,
    torsoLean: 0,
    headAngle: 0,
    wingFlap: 0,
    wingVel: 0,
    footPlantedPrev: [true, true],
    tail: createChain(startX + 4, startY + 20, 6, 7.2, 190, 0.88),
    scarf: createChain(startX + 8, startY + 8, 5, 5.2, 260, 0.86),
  };
}

export function applyDragonKnockback(
  state: DragonPhysicsState,
  fromX: number,
  strengthX = 240,
  strengthY = -280,
): void {
  const centerX = state.x + HELD.breite * 0.5;
  const dir = centerX < fromX ? -1 : 1;
  state.vx = dir * strengthX;
  state.vy = strengthY;
  state.onGround = false;
  state.knockbackTimer = 0.22;
  state.invulnTimer = 1.25;
  state.dashTimer = 0;
  state.squashX = 0.78;
  state.squashY = 1.26;
}

function overlaps(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

/**
 * Fixed-timestep physics + procedural animation update.
 * Supports classic targets plus elevated platforms, ground slam,
 * biome enemies, dash crystals, pedestals, word stones, and breath projectiles.
 */
export function stepDragonPhysics(
  s: DragonPhysicsState,
  input: DragonInput,
  station: Station,
  t: number,
  used: ReadonlySet<number>,
  dt: number,
  aimWorld: Vec2 | null,
  encounter?: EncounterState,
  stufe: 'A1' | 'A2' | 'B1' | 'B2' = 'A1',
): DragonEvent[] {
  const events: DragonEvent[] = [];

  // Timers
  s.coyoteTimer = s.onGround ? COYOTE_TIME : Math.max(0, s.coyoteTimer - dt);
  if (input.jumpPressed) {
    s.jumpBufferTimer = JUMP_BUFFER_TIME;
  } else {
    s.jumpBufferTimer = Math.max(0, s.jumpBufferTimer - dt);
  }
  s.dashCooldown = Math.max(0, s.dashCooldown - dt);
  s.invulnTimer = Math.max(0, s.invulnTimer - dt);
  s.knockbackTimer = Math.max(0, s.knockbackTimer - dt);

  if (encounter) {
    encounter.fireCooldown = Math.max(0, encounter.fireCooldown - dt);
    for (const tgt of encounter.targets) {
      tgt.shakeTimer = Math.max(0, tgt.shakeTimer - dt);
    }
    for (const wv of encounter.slamWaves) wv.age += dt;
    encounter.slamWaves = encounter.slamWaves.filter((wv) => wv.age < wv.life);
  }

  const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

  // Dash initiation (grants i-frames & burst speed!)
  if (input.dashPressed && s.dashCooldown <= 0 && s.dashTimer <= 0 && s.knockbackTimer <= 0) {
    s.dashDir = (moveDir !== 0 ? moveDir : s.facing) as 1 | -1;
    s.facing = s.dashDir;
    s.dashTimer = DASH_DURATION;
    s.dashCooldown = DASH_COOLDOWN;
    s.invulnTimer = Math.max(s.invulnTimer, DASH_DURATION + 0.08);
    s.vx = s.dashDir * DASH_SPEED;
    s.vy = Math.min(s.vy, 0) * 0.2;
    s.squashX = 1.32;
    s.squashY = 0.76;
    s.wingVel = 16;
    if (encounter) encounter.slamActive = false;
    events.push({ type: 'dash', dir: s.dashDir });
  }

  // Fire Dragon Breath projectile toward aimWorld (or forward + slight loft)
  if (input.firePressed && encounter && encounter.fireCooldown <= 0) {
    encounter.fireCooldown = 0.26;
    const muzzleX = s.x + HELD.breite * 0.5 + s.facing * 20;
    const muzzleY = s.y + 4;
    let dx = s.facing * 1;
    let dy = -0.14;
    if (aimWorld) {
      dx = aimWorld.x - muzzleX;
      dy = aimWorld.y - muzzleY;
      if (Math.abs(dx) > 6) {
        s.facing = dx >= 0 ? 1 : -1;
      }
    }
    const dist = Math.hypot(dx, dy) || 1;
    const speed = 520;
    const cols = projectileColorsForStufe(stufe);
    encounter.projectiles.push({
      id: encounter.nextProjId++,
      x: muzzleX,
      y: muzzleY,
      vx: (dx / dist) * speed,
      vy: (dy / dist) * speed,
      radius: 8,
      age: 0,
      life: 1.45,
      color: cols.color,
      coreColor: cols.core,
      stufe,
      hitEnemyIds: new Set(),
    });
    s.squashX = 1.12;
    s.squashY = 0.92;
    events.push({ type: 'breath_fire', x: muzzleX, y: muzzleY });
  }

  // Horizontal movement
  if (s.dashTimer > 0) {
    s.dashTimer = Math.max(0, s.dashTimer - dt);
    s.vx = s.dashDir * DASH_SPEED;
    if (s.dashTimer === 0) {
      s.vx *= 0.45;
    }
  } else if (s.knockbackTimer <= 0) {
    if (moveDir !== 0) {
      const accel = s.onGround ? GROUND_ACCEL : AIR_ACCEL;
      const turning = s.vx !== 0 && Math.sign(s.vx) !== moveDir;
      s.vx += moveDir * accel * (turning ? 1.55 : 1) * dt;
      s.vx = Math.max(-RUN_MAX_SPEED, Math.min(RUN_MAX_SPEED, s.vx));
      s.facing = moveDir as 1 | -1;
    } else if (s.vx !== 0) {
      const decel = s.onGround ? GROUND_DECEL : AIR_DECEL;
      const drop = decel * dt;
      s.vx = Math.abs(s.vx) <= drop ? 0 : s.vx - Math.sign(s.vx) * drop;
    }
  }

  // Jump with coyote time & jump buffer
  if (s.jumpBufferTimer > 0 && s.coyoteTimer > 0) {
    s.vy = JUMP_VELOCITY;
    s.onGround = false;
    s.coyoteTimer = 0;
    s.jumpBufferTimer = 0;
    s.jumpCutDone = false;
    s.dashTimer = 0;
    if (encounter) encounter.slamActive = false;
    s.squashX = 0.78;
    s.squashY = 1.28;
    s.wingVel = 14;
    events.push({ type: 'jump' });
  }

  // Ground Slam when pressing Down/S in mid-air
  if (input.slamPressed && !s.onGround && encounter && !encounter.slamActive) {
    encounter.slamActive = true;
    s.dashTimer = 0;
    s.vy = Math.max(s.vy, 580);
    s.vx *= 0.35;
    s.squashX = 0.78;
    s.squashY = 1.3;
  }

  // Variable jump height
  if (!input.jumpHeld && s.vy < -140 && !s.jumpCutDone && s.dashTimer <= 0) {
    s.vy *= JUMP_CUT_MULT;
    s.jumpCutDone = true;
  }

  // Asymmetric gravity
  if (s.dashTimer <= 0) {
    const g = s.vy < 0 ? GRAVITY_UP : GRAVITY_DOWN;
    s.vy = Math.min(MAX_FALL_SPEED, s.vy + g * dt);
  } else {
    s.vy *= 0.6;
  }

  // --- Vertical integration & collisions ---
  const prevY = s.y;
  s.y += s.vy * dt;
  const wasOnGround = s.onGround;
  s.onGround = false;
  let landedImpactY: number | null = null;

  const boxes = station.ziele.filter((z) => z.art === 'kiste');
  const ducks = station.ziele.filter((z) => z.art === 'ente' && !used.has(z.index));

  if (s.y + HELD.hoehe >= BODEN) {
    s.y = BODEN - HELD.hoehe;
    if (s.vy > 80 && !wasOnGround) {
      const strength = Math.min(1, s.vy / 580);
      s.squashX = 1 + 0.28 * strength;
      s.squashY = 1 - 0.24 * strength;
      landedImpactY = BODEN;
      events.push({
        type: 'land',
        strength,
        x: s.x + HELD.breite * 0.5,
        y: BODEN,
      });
    }
    s.vy = 0;
    s.onGround = true;
  }

  // Elevated solid-top platforms (one-way pass from underneath)
  if (encounter) {
    for (const p of encounter.platforms) {
      const px = platformX(p, t);
      const horizOverlap = s.x + HELD.breite - 4 > px && s.x + 4 < px + p.width;
      const cameFromAbove = prevY + HELD.hoehe <= p.y + 7;
      if (s.vy >= 0 && horizOverlap && cameFromAbove && s.y + HELD.hoehe >= p.y) {
        s.y = p.y - HELD.hoehe;
        if (!wasOnGround && s.vy > 80) {
          const strength = Math.min(1, s.vy / 580);
          s.squashX = 1 + 0.22 * strength;
          s.squashY = 1 - 0.2 * strength;
          landedImpactY = p.y;
          events.push({
            type: 'land',
            strength,
            x: s.x + HELD.breite * 0.5,
            y: p.y,
          });
        }
        s.vy = 0;
        s.onGround = true;
        // Carry player horizontally with moving platform
        s.x += platformDx(p, t, dt);
      }
    }
  }

  if (encounter && encounter.slamActive && s.onGround) {
    encounter.slamActive = false;
    const waveY = landedImpactY ?? s.y + HELD.hoehe;
    const cx = s.x + HELD.breite * 0.5;
    encounter.slamWaves.push({
      x: cx,
      y: waveY,
      age: 0,
      life: 0.42,
      color: projectileColorsForStufe(stufe).color,
    });
    events.push({ type: 'slam', x: cx, y: waveY });

    // Instant slam activation on pedestal underneath
    for (const tgt of encounter.targets) {
      if (tgt.targetKind !== 'pedestal' || used.has(tgt.index)) continue;
      const pos = targetWorldPos(tgt, t);
      if (Math.abs(cx - (pos.x + tgt.width * 0.5)) <= tgt.width * 0.85 && Math.abs(waveY - (pos.y + tgt.height)) <= 22) {
        tgt.chargeProgress = 1;
        events.push({ type: 'pedestal_activate', target: tgt, x: pos.x + tgt.width * 0.5, y: pos.y });
      }
    }
  }

  // Boxes (headbutt from underneath, land on top)
  for (const z of boxes) {
    if (!overlaps(s.x, s.y, HELD.breite, HELD.hoehe, z.x, z.y, KISTE.breite, KISTE.hoehe)) {
      continue;
    }
    const cameFromBelow = prevY >= z.y + KISTE.hoehe - 4;
    const cameFromAbove = prevY + HELD.hoehe <= z.y + 4;
    if (s.vy < 0 && cameFromBelow) {
      s.y = z.y + KISTE.hoehe;
      s.vy = KOPFSTOSS;
      s.squashX = 1.24;
      s.squashY = 0.78;
      if (!used.has(z.index)) {
        events.push({
          type: 'headbutt',
          goal: z,
          x: z.x + KISTE.breite * 0.5,
          y: z.y + KISTE.hoehe,
        });
      }
    } else if (s.vy >= 0 && cameFromAbove) {
      s.y = z.y - HELD.hoehe;
      if (!wasOnGround && s.vy > 80) {
        const strength = Math.min(1, s.vy / 580);
        s.squashX = 1 + 0.22 * strength;
        s.squashY = 1 - 0.2 * strength;
        events.push({
          type: 'land',
          strength,
          x: s.x + HELD.breite * 0.5,
          y: z.y,
        });
      }
      s.vy = 0;
      s.onGround = true;
    }
  }

  // Ducks (stomp from above)
  for (const z of ducks) {
    const ex = entenX(z, t);
    if (!overlaps(s.x, s.y, HELD.breite, HELD.hoehe, ex, z.y, ENTE.breite, ENTE.hoehe)) {
      continue;
    }
    const cameFromAbove = prevY + HELD.hoehe <= z.y + 10;
    if (s.vy > 0 && cameFromAbove) {
      s.y = z.y - HELD.hoehe;
      s.vy = ABPRALL * 1.15;
      s.onGround = false;
      s.jumpCutDone = true;
      s.squashX = 1.25;
      s.squashY = 0.78;
      events.push({
        type: 'stomp',
        goal: z,
        x: ex + ENTE.breite * 0.5,
        y: z.y,
      });
    }
  }

  // --- Horizontal integration & box side blocking ---
  s.x += s.vx * dt;
  for (const z of boxes) {
    if (!overlaps(s.x, s.y, HELD.breite, HELD.hoehe, z.x, z.y, KISTE.breite, KISTE.hoehe)) {
      continue;
    }
    if (s.vx > 0) s.x = z.x - HELD.breite;
    else if (s.vx < 0) s.x = z.x + KISTE.breite;
    s.vx = 0;
  }
  s.x = Math.max(0, Math.min(station.breite - HELD.breite, s.x));

  // --- Expanded Targets, Biome Enemies & Breath Projectiles ---
  if (encounter) {
    const dragonCx = s.x + HELD.breite * 0.5;
    const dragonCy = s.y + HELD.hoehe * 0.5;

    // 1. Dash Crystals, Pedestals (stand charge), Word Stones, and Rune Targets (touch fallback)
    for (const tgt of encounter.targets) {
      if (used.has(tgt.index) || tgt.wordSolved) continue;
      const pos = targetWorldPos(tgt, t);

      if (tgt.targetKind === 'pedestal') {
        const standingOn =
          s.onGround &&
          Math.abs(dragonCx - (pos.x + tgt.width * 0.5)) <= tgt.width * 0.65 &&
          Math.abs(s.y + HELD.hoehe - (pos.y + tgt.height)) <= 10;
        if (standingOn) {
          tgt.chargeProgress = Math.min(1, tgt.chargeProgress + dt * 1.45);
          if (tgt.chargeProgress >= 1) {
            events.push({
              type: 'pedestal_activate',
              target: tgt,
              x: pos.x + tgt.width * 0.5,
              y: pos.y,
            });
          }
        } else {
          tgt.chargeProgress = Math.max(0, tgt.chargeProgress - dt * 1.6);
        }
      } else if (tgt.targetKind === 'dash_crystal') {
        if (
          s.dashTimer > 0 &&
          overlaps(s.x - 4, s.y - 4, HELD.breite + 8, HELD.hoehe + 8, pos.x, pos.y, tgt.width, tgt.height)
        ) {
          events.push({
            type: 'crystal_shatter',
            target: tgt,
            x: pos.x + tgt.width * 0.5,
            y: pos.y + tgt.height * 0.5,
          });
        }
      } else if (tgt.targetKind === 'word_stone') {
        if (overlaps(s.x, s.y, HELD.breite, HELD.hoehe, pos.x, pos.y, tgt.width, tgt.height)) {
          events.push({
            type: 'word_collect',
            target: tgt,
            x: pos.x + tgt.width * 0.5,
            y: pos.y + tgt.height * 0.5,
          });
        }
      } else if (tgt.targetKind === 'rune_target') {
        // Allowing dash-strike OR breath projectile hit!
        if (
          s.dashTimer > 0 &&
          overlaps(s.x, s.y, HELD.breite, HELD.hoehe, pos.x, pos.y, tgt.width, tgt.height)
        ) {
          events.push({
            type: 'rune_hit',
            target: tgt,
            x: pos.x + tgt.width * 0.5,
            y: pos.y + tgt.height * 0.5,
          });
        }
      }
    }

    // 2. Step Biome Enemies & resolve stomp / dash-through / hazard collision
    for (const en of encounter.enemies) {
      en.hitFlash = Math.max(0, en.hitFlash - dt * 3.5);
      if (!en.alive) {
        en.deathTimer += dt;
        continue;
      }

      const prevEx = en.x;
      const patrolWave = Math.sin(t * (en.speed / Math.max(32, en.patrolSpan)) + en.phase);
      en.x = en.baseX + patrolWave * en.patrolSpan;
      en.vx = (en.x - prevEx) / Math.max(0.001, dt);
      en.facing = en.vx >= 0 ? 1 : -1;

      if (en.flying) {
        // Swoop gently with slight threat telegraph when near player horizontally
        const nearPlayer = Math.abs(en.x + en.width * 0.5 - dragonCx) < 95;
        en.telegraphTimer = nearPlayer ? Math.min(1, en.telegraphTimer + dt * 2.2) : Math.max(0, en.telegraphTimer - dt * 1.8);
        const swoop = Math.sin(t * 2.8 + en.phase * 1.3) * 20;
        en.y = en.baseY + swoop + en.telegraphTimer * 16;
      } else {
        en.telegraphTimer = Math.abs(en.x + en.width * 0.5 - dragonCx) < 75 ? Math.min(1, en.telegraphTimer + dt * 2.4) : Math.max(0, en.telegraphTimer - dt * 2.0);
        en.y = BODEN - en.height;
      }

      if (overlaps(s.x + 3, s.y + 4, HELD.breite - 6, HELD.hoehe - 4, en.x + 2, en.y + 2, en.width - 4, en.height - 4)) {
        const cameFromAbove = prevY + HELD.hoehe <= en.y + 13;
        if (s.vy > 10 && cameFromAbove) {
          en.alive = false;
          en.deathTimer = 0;
          en.hitFlash = 1;
          s.vy = ABPRALL * 1.06;
          s.onGround = false;
          s.squashX = 1.25;
          s.squashY = 0.78;
          events.push({
            type: 'enemy_defeat',
            enemy: en,
            x: en.x + en.width * 0.5,
            y: en.y + en.height * 0.5,
          });
        } else if (s.dashTimer > 0) {
          en.alive = false;
          en.deathTimer = 0;
          en.hitFlash = 1;
          events.push({
            type: 'enemy_defeat',
            enemy: en,
            x: en.x + en.width * 0.5,
            y: en.y + en.height * 0.5,
          });
        } else if (s.invulnTimer <= 0 && s.knockbackTimer <= 0) {
          applyDragonKnockback(s, en.x + en.width * 0.5, 225, -265);
          events.push({
            type: 'enemy_hit',
            enemy: en,
            x: dragonCx,
            y: dragonCy,
          });
        }
      }
    }

    // 3. Step Dragon Breath Projectiles & check hits vs enemies + airborne targets
    for (const proj of encounter.projectiles) {
      proj.age += dt;
      proj.x += proj.vx * dt;
      proj.y += proj.vy * dt;

      if (proj.y >= BODEN - 4 || proj.x < -30 || proj.x > station.breite + 30) {
        proj.age = proj.life;
        continue;
      }

      // Check vs living enemies
      for (const en of encounter.enemies) {
        if (!en.alive || proj.hitEnemyIds.has(en.id)) continue;
        if (overlaps(proj.x - proj.radius, proj.y - proj.radius, proj.radius * 2, proj.radius * 2, en.x, en.y, en.width, en.height)) {
          proj.hitEnemyIds.add(en.id);
          en.alive = false;
          en.deathTimer = 0;
          en.hitFlash = 1;
          proj.age = proj.life;
          events.push({
            type: 'enemy_defeat',
            enemy: en,
            x: en.x + en.width * 0.5,
            y: en.y + en.height * 0.5,
          });
          break;
        }
      }
      if (proj.age >= proj.life) continue;

      // Check vs airborne / shootable targets (rune_target, dash_crystal, word_stone, kiste)
      for (const tgt of encounter.targets) {
        if (used.has(tgt.index) || tgt.wordSolved) continue;
        const pos = targetWorldPos(tgt, t);
        if (overlaps(proj.x - proj.radius, proj.y - proj.radius, proj.radius * 2, proj.radius * 2, pos.x - 4, pos.y - 4, tgt.width + 8, tgt.height + 8)) {
          proj.age = proj.life;
          if (tgt.targetKind === 'word_stone') {
            events.push({ type: 'word_collect', target: tgt, x: pos.x + tgt.width * 0.5, y: pos.y + tgt.height * 0.5 });
          } else if (tgt.targetKind === 'rune_target') {
            events.push({ type: 'rune_hit', target: tgt, x: pos.x + tgt.width * 0.5, y: pos.y + tgt.height * 0.5 });
          } else if (tgt.targetKind === 'dash_crystal') {
            events.push({ type: 'crystal_shatter', target: tgt, x: pos.x + tgt.width * 0.5, y: pos.y + tgt.height * 0.5 });
          } else if (tgt.targetKind === 'kiste') {
            events.push({ type: 'headbutt', goal: tgt, x: pos.x + tgt.width * 0.5, y: pos.y + tgt.height * 0.5 });
          }
          break;
        }
      }
    }
    encounter.projectiles = encounter.projectiles.filter((p) => p.age < p.life);
  }

  // --- Secondary motion & procedural animation ---
  const speedRatio = Math.min(1, Math.abs(s.vx) / RUN_MAX_SPEED);
  if (s.onGround && speedRatio > 0.08) {
    s.gaitPhase += dt * (4.2 + speedRatio * 9.2);
  } else if (s.onGround) {
    // Gently return to nearest neutral half-turn (0 or PI) without snapping
    const target = Math.round(s.gaitPhase / Math.PI) * Math.PI;
    s.gaitPhase += (target - s.gaitPhase) * (1 - Math.exp(-dt * 9));
  } else {
    s.gaitPhase += dt * 1.8;
  }

  // Breathing cycle
  s.breathPhase += dt * (s.onGround ? 2.8 : 4.2);

  // Squash & stretch elastic return to (1, 1)
  const squashReturn = 1 - Math.exp(-dt * 14);
  s.squashX += (1 - s.squashX) * squashReturn;
  s.squashY += (1 - s.squashY) * squashReturn;

  // Torso lean proportional to velocity & facing
  const targetLean = (s.vx / RUN_MAX_SPEED) * 0.24 + (s.dashTimer > 0 ? s.facing * 0.26 : 0);
  s.torsoLean += (targetLean - s.torsoLean) * (1 - Math.exp(-dt * 12));

  // Head tracking toward mouse aim point (or slight lookahead)
  const headX = s.x + HELD.breite * 0.5;
  const headY = s.y - 6;
  let desiredHeadAngle = 0;
  if (aimWorld) {
    const dx = (aimWorld.x - headX) * s.facing;
    const dy = aimWorld.y - headY;
    desiredHeadAngle = Math.atan2(dy, Math.max(24, Math.abs(dx))) * s.facing;
    desiredHeadAngle = Math.max(-0.34, Math.min(0.28, desiredHeadAngle));
  } else {
    desiredHeadAngle = s.vy * 0.00045 * s.facing;
  }
  s.headAngle += (desiredHeadAngle - s.headAngle) * (1 - Math.exp(-dt * 10));

  // Wing spring oscillation (flaps on jump/dash, glides while airborne)
  const wingTarget = s.dashTimer > 0 ? -0.9 : !s.onGround ? Math.sin(s.breathPhase * 2.6) * 0.55 - 0.15 : Math.sin(s.breathPhase * 0.9) * 0.12;
  s.wingVel += (wingTarget - s.wingFlap) * 85 * dt;
  s.wingVel *= Math.exp(-dt * 9);
  s.wingFlap += s.wingVel * dt;

  // Footstep events synced to IK gait cycle contact crossings
  const pose = computeDragonPose(s, t);
  if (s.onGround && speedRatio > 0.14) {
    for (let i = 0; i < 2; i++) {
      const plantedNow = pose.legs[i]!.planted;
      if (plantedNow && !s.footPlantedPrev[i]) {
        events.push({
          type: 'footstep',
          x: pose.legs[i]!.foot.x,
          y: pose.legs[i]!.foot.y,
          intensity: 0.45 + speedRatio * 0.6,
        });
      }
      s.footPlantedPrev[i] = plantedNow;
    }
  } else {
    s.footPlantedPrev = [s.onGround, s.onGround];
  }

  // Verlet tail & hoodie strings/scarf
  const cx = s.x + HELD.breite * 0.5;
  const feetY = s.y + HELD.hoehe;
  const tailAnchorX = cx - s.facing * 9;
  const tailAnchorY = feetY - 19;
  const tailWindX = -s.facing * (140 + Math.abs(s.vx) * 1.65) - s.vx * 1.4;
  const tailWindY = -30 + Math.sin(s.breathPhase * 1.5) * 90;
  stepVerlet(s.tail, tailAnchorX, tailAnchorY, tailWindX, tailWindY, dt, BODEN - 2);

  const scarfAnchorX = cx - s.facing * 3;
  const scarfAnchorY = feetY - 34;
  const scarfWindX = -s.facing * (110 + Math.abs(s.vx) * 2.1) - s.vx * 1.5;
  const scarfWindY = -20 + Math.sin(s.breathPhase * 2.2 + 1.1) * 70;
  stepVerlet(s.scarf, scarfAnchorX, scarfAnchorY, scarfWindX, scarfWindY, dt, BODEN - 2);

  return events;
}

/**
 * Computes full articulated bone transforms + 2-bone IK legs from current physics state.
 */
export function computeDragonPose(s: DragonPhysicsState, t: number): DragonPose {
  const cx = s.x + HELD.breite * 0.5;
  const feetY = s.y + HELD.hoehe;
  const speedRatio = Math.min(1, Math.abs(s.vx) / RUN_MAX_SPEED);
  const breath = Math.sin(s.breathPhase);

  const torsoBob =
    s.onGround && speedRatio > 0.08
      ? Math.abs(Math.sin(s.gaitPhase)) * 3.8 * speedRatio
      : breath * 0.9;

  const hipCenterY = feetY - 17.5 - torsoBob;
  const legs: [IKLeg, IKLeg] = [0, 1].map((idx) => {
    const phase = s.gaitPhase + idx * Math.PI;
    const strideX = s.onGround ? 14.5 * speedRatio : 6;
    const liftY = s.onGround ? 9.5 * speedRatio : 4;
    const hipX = cx + (idx === 0 ? -4.5 : 4.5) * s.facing;
    const hipY = hipCenterY;

    let targetX: number;
    let targetY: number;
    let planted: boolean;

    if (s.onGround && speedRatio > 0.08) {
      const wave = Math.sin(phase);
      const liftWave = Math.cos(phase);
      targetX = hipX + wave * strideX * s.facing;
      const groundAtFoot = terrainVisualHeight(targetX + t * 0);
      const lift = Math.max(0, liftWave) * liftY;
      targetY = groundAtFoot - 2.5 - lift;
      planted = lift < 2.1;
    } else if (!s.onGround) {
      const tuck = s.vy < 0 ? 1 : -1;
      targetX = hipX + (idx === 0 ? -6 : 8) * s.facing * (tuck > 0 ? 1 : 0.7);
      targetY = hipY + (idx === 0 ? 16 : 13) + Math.max(-5, Math.min(5, s.vy * 0.01));
      planted = false;
    } else {
      targetX = hipX + (idx === 0 ? -2.2 : 2.2) * s.facing;
      targetY = terrainVisualHeight(targetX) - 2.2;
      planted = true;
    }

    const ik = solveTwoBoneIK(
      { x: hipX, y: hipY },
      { x: targetX, y: targetY },
      THIGH_LEN,
      SHIN_LEN,
      s.facing,
    );

    const angleFoot = planted
      ? 0
      : Math.max(-0.4, Math.min(0.45, (s.vy * 0.0008 + Math.cos(phase) * 0.25) * s.facing));

    return {
      hip: { x: hipX, y: hipY },
      knee: ik.knee,
      foot: ik.foot,
      target: { x: targetX, y: targetY },
      planted,
      angleThigh: ik.angleThigh,
      angleShin: ik.angleShin,
      angleFoot,
    };
  }) as [IKLeg, IKLeg];

  const armSwing =
    s.onGround && speedRatio > 0.08
      ? Math.sin(s.gaitPhase) * 0.75 * speedRatio
      : !s.onGround
        ? -0.7 + s.vy * 0.001
        : breath * 0.05;

  return {
    rootX: cx,
    rootY: feetY,
    facing: s.facing,
    squashX: s.squashX,
    squashY: s.squashY,
    torsoLean: s.torsoLean,
    torsoBob,
    breath,
    headAngle: s.headAngle,
    wingFlap: s.wingFlap,
    armSwing,
    gaitPhase: s.gaitPhase,
    legs,
    tail: s.tail,
    scarf: s.scarf,
    dashActive: s.dashTimer > 0,
    dashCooldownRatio: 1 - Math.min(1, s.dashCooldown / DASH_COOLDOWN),
    invulnTimer: s.invulnTimer,
    isHurt: s.knockbackTimer > 0 || (s.invulnTimer > 0 && s.dashTimer <= 0),
    velocity: { x: s.vx, y: s.vy },
    onGround: s.onGround,
  };
}
