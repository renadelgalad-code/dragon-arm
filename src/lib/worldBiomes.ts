/**
 * Realistic PBR biome lighting, atmosphere parameters & grounded world props
 * for Wortsprung — Dragon Kingdom.
 *
 * The sweeping environments (sky scattering, god rays, aurora, ridged mountain
 * strata, volumetric clouds, forests, crystal spires, floating islands, lava
 * rivers, waterfalls, and reflective PBR ground plane) are rendered per-pixel
 * inside real-time GLSL fragment shaders in `webglRenderer.ts`.
 *
 * This module defines each realm's physical lighting rig, color grading,
 * crate PBR materials, dynamic light emitters (lanterns/braziers), and subtle
 * metallic/stone foreground accents so every element shares one unified light.
 */

import { BODEN, type Stufe } from '@pruefung/core';
import type { RGB } from './dragons';

export const MAT_PLAIN = 0;
export const MAT_SCALE = 1;
export const MAT_STONE = 2;
export const MAT_WOOD = 3;
export const MAT_FEATHER = 4;

export const SHAPE_RECT = 0;
export const SHAPE_ELLIPSE = 1;
export const SHAPE_ROUND_RECT = 2;
export const SHAPE_RING = 4;
export const SHAPE_QUESTION_BOX = 5;

export interface PushQuadFn {
  (
    cx: number,
    cy: number,
    w: number,
    h: number,
    rot: number,
    color: RGB,
    a?: number,
    mat?: number,
    emissive?: number,
    shape?: number,
    rough?: number,
  ): void;
}

export interface PushSegFn {
  (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    thickness: number,
    color: RGB,
    a?: number,
    mat?: number,
    emissive?: number,
    rough?: number,
  ): void;
}

export interface CrateStyle {
  frame: RGB;
  body: RGB;
  bodyDark: RGB;
  metal: RGB;
  glyph: RGB;
  glyphShadow: RGB;
  glow: RGB;
  usedFrame: RGB;
  usedBody: RGB;
  tether: RGB;
}

export interface BiomeLightEmitter {
  x: number;
  y: number;
  color: RGB;
  radius: number;
  intensity: number;
}

export interface BiomeConfig {
  id: number; // 0=A1, 1=A2, 2=B1, 3=B2 for GLSL shader branching
  skyZenith: RGB;
  skyHorizon: RGB;
  fogColor: RGB;
  sunColor: RGB;
  sunDir: readonly [number, number]; // normalized screen uv direction (x, y from bottom)
  ambientLight: RGB; // cool sky fill for PBR shadows
  hemiGround: RGB; // subtle ground bounce light
  keyColor: RGB; // directional sunlight / moonlight
  rimColor: RGB; // silhouette backlight for dragon & props
  exposure: number;
  crate: CrateStyle;
  duckCrest: RGB;
  duckScarf: RGB;
  moteColor: RGB;
  moteKind: 'leaf' | 'snow' | 'wind' | 'ember';
  stageBgCss: string;
}

export const BIOMES: Record<Stufe, BiomeConfig> = {
  A1: {
    // Grüner Drachenwald — cinematic golden-hour temperate rainforest
    id: 0,
    skyZenith: [0.09, 0.21, 0.26],
    skyHorizon: [0.68, 0.62, 0.44],
    fogColor: [0.24, 0.34, 0.28],
    sunColor: [1.0, 0.84, 0.56],
    sunDir: [0.76, 0.72],
    ambientLight: [0.22, 0.28, 0.27],
    hemiGround: [0.16, 0.2, 0.11],
    keyColor: [1.0, 0.87, 0.64],
    rimColor: [0.88, 0.94, 0.62],
    exposure: 1.08,
    crate: {
      frame: [0.14, 0.1, 0.06],
      body: [0.72, 0.47, 0.17],
      bodyDark: [0.38, 0.23, 0.08],
      metal: [0.76, 0.6, 0.32],
      glyph: [1.0, 0.92, 0.68],
      glyphShadow: [0.14, 0.07, 0.02],
      glow: [1.0, 0.72, 0.28],
      usedFrame: [0.12, 0.1, 0.08],
      usedBody: [0.24, 0.21, 0.17],
      tether: [0.34, 0.27, 0.19],
    },
    duckCrest: [0.18, 0.48, 0.2],
    duckScarf: [0.68, 0.22, 0.14],
    moteColor: [0.95, 0.84, 0.48],
    moteKind: 'leaf',
    stageBgCss: '#182b29',
  },
  A2: {
    // Kristallkönigreich — crisp arctic twilight, aurora & deep glacial contrast for White Dragon
    id: 1,
    skyZenith: [0.03, 0.06, 0.14],
    skyHorizon: [0.18, 0.28, 0.42],
    fogColor: [0.11, 0.18, 0.3],
    sunColor: [0.76, 0.88, 1.0],
    sunDir: [0.24, 0.78],
    ambientLight: [0.18, 0.25, 0.38],
    hemiGround: [0.1, 0.16, 0.26],
    keyColor: [0.84, 0.91, 1.0],
    rimColor: [0.42, 0.84, 0.92],
    exposure: 1.06,
    crate: {
      frame: [0.11, 0.13, 0.19],
      body: [0.78, 0.52, 0.18],
      bodyDark: [0.38, 0.22, 0.06],
      metal: [0.68, 0.74, 0.82],
      glyph: [1.0, 0.95, 0.74],
      glyphShadow: [0.12, 0.08, 0.06],
      glow: [1.0, 0.76, 0.34],
      usedFrame: [0.14, 0.17, 0.24],
      usedBody: [0.24, 0.29, 0.36],
      tether: [0.46, 0.56, 0.68],
    },
    duckCrest: [0.34, 0.7, 0.9],
    duckScarf: [0.68, 0.2, 0.26],
    moteColor: [0.86, 0.93, 1.0],
    moteKind: 'snow',
    stageBgCss: '#0c182c',
  },
  B1: {
    // Himmelsgipfel — high-altitude Rayleigh dusk above billowing cloud sea
    id: 2,
    skyZenith: [0.06, 0.15, 0.34],
    skyHorizon: [0.66, 0.64, 0.6],
    fogColor: [0.28, 0.38, 0.52],
    sunColor: [1.0, 0.89, 0.7],
    sunDir: [0.78, 0.68],
    ambientLight: [0.22, 0.28, 0.38],
    hemiGround: [0.18, 0.22, 0.28],
    keyColor: [1.0, 0.9, 0.74],
    rimColor: [0.56, 0.88, 0.96],
    exposure: 1.08,
    crate: {
      frame: [0.11, 0.15, 0.22],
      body: [0.78, 0.52, 0.17],
      bodyDark: [0.4, 0.24, 0.07],
      metal: [0.78, 0.68, 0.44],
      glyph: [1.0, 0.95, 0.74],
      glyphShadow: [0.12, 0.09, 0.06],
      glow: [1.0, 0.78, 0.32],
      usedFrame: [0.14, 0.18, 0.25],
      usedBody: [0.24, 0.3, 0.36],
      tether: [0.42, 0.52, 0.64],
    },
    duckCrest: [0.2, 0.68, 0.78],
    duckScarf: [0.78, 0.56, 0.16],
    moteColor: [0.92, 0.96, 1.0],
    moteKind: 'wind',
    stageBgCss: '#162b4c',
  },
  B2: {
    // Feuerfestung — brooding volcanic obsidian caldera & incandescent magma bounce
    id: 3,
    skyZenith: [0.05, 0.04, 0.07],
    skyHorizon: [0.52, 0.19, 0.08],
    fogColor: [0.2, 0.09, 0.07],
    sunColor: [1.0, 0.48, 0.16],
    sunDir: [0.68, 0.46],
    ambientLight: [0.24, 0.16, 0.15],
    hemiGround: [0.38, 0.14, 0.05],
    keyColor: [1.0, 0.64, 0.34],
    rimColor: [1.0, 0.44, 0.18],
    exposure: 1.12,
    crate: {
      frame: [0.09, 0.07, 0.07],
      body: [0.8, 0.52, 0.16],
      bodyDark: [0.4, 0.22, 0.06],
      metal: [0.74, 0.56, 0.3],
      glyph: [1.0, 0.93, 0.68],
      glyphShadow: [0.16, 0.06, 0.02],
      glow: [1.0, 0.66, 0.22],
      usedFrame: [0.12, 0.1, 0.1],
      usedBody: [0.22, 0.18, 0.16],
      tether: [0.32, 0.24, 0.18],
    },
    duckCrest: [0.86, 0.32, 0.14],
    duckScarf: [0.84, 0.64, 0.22],
    moteColor: [1.0, 0.56, 0.18],
    moteKind: 'ember',
    stageBgCss: '#180c0d',
  },
};

const PROP_SPACING: Record<Stufe, number> = {
  A1: 270,
  A2: 290,
  B1: 310,
  B2: 260,
};

/**
 * Returns real dynamic point lights emitted by iron lanterns & braziers inside
 * the visible viewport so they cast genuine PBR specular & bounce lighting on
 * the floor, crates, ducks, and dragon!
 */
export function getBiomeWorldLights(
  stufe: Stufe,
  camX: number,
  viewWidth: number,
  time: number,
): BiomeLightEmitter[] {
  const space = PROP_SPACING[stufe];
  const i0 = Math.floor((camX - 120) / space);
  const i1 = Math.ceil((camX + viewWidth + 120) / space);
  const lights: BiomeLightEmitter[] = [];

  for (let i = i0; i <= i1; i++) {
    const px = i * space + 76;
    const flick = 0.88 + Math.sin(time * 7.2 + i * 2.7) * 0.08 + Math.cos(time * 13.1 + i) * 0.05;
    if (stufe === 'B2') {
      lights.push({
        x: px,
        y: BODEN - 44,
        color: [1.0, 0.46, 0.14],
        radius: 175,
        intensity: 1.05 * flick,
      });
    } else if (stufe === 'B1') {
      lights.push({
        x: px + 14,
        y: BODEN - 44,
        color: [0.54, 0.88, 1.0],
        radius: 135,
        intensity: 0.62 * flick,
      });
    } else if (stufe === 'A2') {
      lights.push({
        x: px + 14,
        y: BODEN - 42,
        color: [1.0, 0.78, 0.44],
        radius: 155,
        intensity: 0.78 * flick,
      });
    } else {
      lights.push({
        x: px + 14,
        y: BODEN - 42,
        color: [1.0, 0.78, 0.36],
        radius: 150,
        intensity: 0.72 * flick,
      });
    }
    if (lights.length >= 4) break;
  }
  return lights;
}

/**
 * Renders only crisp, realistic metallic/stone physical light fixtures on the
 * walking plane (no cartoonish oval trees/mountains — those live in the
 * high-detail GLSL landscape shader!).
 */
export function renderWorldFixtures(
  stufe: Stufe,
  pushQuad: PushQuadFn,
  camX: number,
  viewWidth: number,
  time: number,
): void {
  const space = PROP_SPACING[stufe];
  const i0 = Math.floor((camX - 100) / space);
  const i1 = Math.ceil((camX + viewWidth + 100) / space);

  for (let i = i0; i <= i1; i++) {
    const px = i * space + 76;
    const flick = 0.86 + Math.sin(time * 8.1 + i * 2.3) * 0.14;

    // Grounded contact shadow under fixture
    pushQuad(px, BODEN + 2, 24, 5, 0, [0, 0, 0], 0.56, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);

    if (stufe === 'B2') {
      // Heavy forged obsidian-and-iron brazier pedestal
      pushQuad(px, BODEN - 4, 18, 8, 0, [0.14, 0.12, 0.12], 1, MAT_STONE, 0, SHAPE_RECT, 0.62);
      pushQuad(px, BODEN - 21, 7, 28, 0, [0.18, 0.15, 0.15], 1, MAT_STONE, 0, SHAPE_RECT, 0.48);
      pushQuad(px, BODEN - 36, 20, 7, 0, [0.22, 0.17, 0.15], 1, MAT_SCALE, 0, SHAPE_RECT, 0.36);
      pushQuad(px, BODEN - 36, 16, 2, 0, [0.76, 0.56, 0.28], 0.9, MAT_PLAIN, 0.18, SHAPE_RECT, 0.28);
      // Coals & crisp glowing flame tongues
      pushQuad(px, BODEN - 40, 12, 4, 0, [0.95, 0.32, 0.06], 0.96, MAT_PLAIN, 1.05, SHAPE_ELLIPSE, 0.3);
      pushQuad(px, BODEN - 46, 9, 13 * flick, Math.sin(time * 10 + i) * 0.12, [1.0, 0.48, 0.1], 0.92, MAT_PLAIN, 1.25, SHAPE_ELLIPSE, 0.2);
      pushQuad(px + Math.sin(time * 14 + i) * 1.2, BODEN - 45, 5, 9 * flick, 0, [1.0, 0.88, 0.44], 0.95, MAT_PLAIN, 1.4, SHAPE_ELLIPSE, 0.15);
    } else {
      // Slender wrought-iron/timber hanging lantern post
      const postCol: RGB =
        stufe === 'A1'
          ? [0.2, 0.14, 0.09]
          : stufe === 'A2'
            ? [0.16, 0.2, 0.26]
            : [0.24, 0.29, 0.36];
      const glowCol: RGB =
        stufe === 'B1' ? [0.56, 0.92, 1.0] : [1.0, 0.8, 0.38];

      // Stone plinth base
      pushQuad(px, BODEN - 3, 12, 6, 0, [0.26, 0.26, 0.28], 1, MAT_STONE, 0, SHAPE_RECT, 0.72);
      // Vertical post & horizontal bracket arm
      pushQuad(px, BODEN - 29, 3.6, 48, 0, postCol, 1, MAT_WOOD, 0, SHAPE_RECT, 0.62);
      pushQuad(px + 7.5, BODEN - 52, 16, 2.8, -0.05, postCol, 1, MAT_WOOD, 0, SHAPE_RECT, 0.56);
      pushQuad(px + 4, BODEN - 47, 10, 2, -0.78, postCol, 0.92, MAT_PLAIN, 0, SHAPE_RECT, 0.56);

      // Hanging lantern cage & glass core
      const sway = Math.sin(time * 2.2 + i) * 1.2;
      const lx = px + 14 + sway * 0.4;
      const ly = BODEN - 42;
      pushQuad(lx, ly - 6.5, 1.4, 7, sway * 0.04, [0.16, 0.16, 0.18], 0.96, MAT_PLAIN, 0, SHAPE_RECT, 0.35);
      pushQuad(lx, ly - 4, 9, 2.5, sway * 0.04, [0.12, 0.12, 0.14], 1, MAT_PLAIN, 0, SHAPE_RECT, 0.32);
      pushQuad(lx, ly + 4, 8, 2, sway * 0.04, [0.12, 0.12, 0.14], 1, MAT_PLAIN, 0, SHAPE_RECT, 0.32);
      pushQuad(lx, ly, 7.2, 7.5, sway * 0.04, [0.14, 0.14, 0.16], 0.85, MAT_PLAIN, 0, SHAPE_RECT, 0.36);
      pushQuad(lx, ly, 4.8, 5.8, sway * 0.04, glowCol, 0.98, MAT_PLAIN, 1.28 * flick, SHAPE_RECT, 0.15);
    }
  }
}
