/**
 * Custom GLSL multi-pass WebGL renderer for Wortsprung.
 *
 * Renders the EXACT uploaded dragon artwork PNGs (A1 Green, A2 White, B1 Blue,
 * B2 Red) as subdivided, procedurally animated GPU meshes with:
 * - Automatic border flood-fill alpha cutout (preserving inner whites like A2's
 *   white scales, eyes, hoodies & shoes) and tight feet-anchored cropping.
 * - Per-dragon GPU Normal Map & Roughness Map generated from the artwork's
 *   luminance & silhouette bevel via Sobel gradients.
 * - Vertex-shader deformation: squash & stretch, torso lean, breathing chest,
 *   running gait shear/bounce, flapping outer wings, and cursor-tracking head.
 * - Fragment-shader PBR lighting (directional key + moving player/aim orb +
 *   dynamic world point lights + Fresnel rim + dash elemental afterimages).
 * - Multi-pass FBO post-processing: bright-pass, separable Gaussian bloom,
 *   impact/dash chromatic aberration, dash smear, ACES tone map, and vignette.
 */

import {
  BODEN,
  ENTE,
  HOEHE,
  KISTE,
  STUFEN_REIHE,
  entenBlick,
  entenX,
  type Station,
  type Stufe,
} from '@pruefung/core';
import { DRAGONS, type DragonProfile, type RGB } from './dragons';
import {
  BIOMES,
  MAT_FEATHER,
  MAT_PLAIN,
  MAT_SCALE,
  MAT_STONE,
  MAT_WOOD,
  SHAPE_ELLIPSE,
  SHAPE_QUESTION_BOX,
  SHAPE_RECT,
  SHAPE_RING,
  SHAPE_ROUND_RECT,
  getBiomeWorldLights,
  renderWorldFixtures,
} from './worldBiomes';
import type { DragonPose, Vec2 } from './dragonRig';
import {
  platformX,
  targetWorldPos,
  type BiomeEnemy,
  type BreathProjectile,
  type EncounterState,
  type ExtendedTarget,
  type Platform,
} from './encounterSystem';

export interface Particle {
  kind: 'dust' | 'spark' | 'coin' | 'heart' | 'ember' | 'ring' | 'rocket' | 'twinkle' | 'ribbon';
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  age: number;
  life: number;
  color: RGB;
  emissive: number;
  phase?: number;
  drag?: number;
  gravity?: number;
}

export interface Afterimage {
  x: number;
  y: number;
  facing: 1 | -1;
  alpha: number;
  color: RGB;
}

export interface DynamicLight {
  x: number;
  y: number;
  color: RGB;
  radius: number;
  intensity: number;
}

export interface RenderFrameState {
  station: Station;
  pose: DragonPose;
  cameraX: number;
  viewWidth: number;
  time: number;
  worldTime: number;
  dragon: DragonProfile;
  used: ReadonlySet<number>;
  boxBounce: ReadonlyMap<number, number>;
  duckSquish: ReadonlyMap<number, number>;
  particles: readonly Particle[];
  afterimages: readonly Afterimage[];
  lights: readonly DynamicLight[];
  aimWorld: Vec2 | null;
  shakeX: number;
  shakeY: number;
  chroma: number;
  dashBlur: number;
  hurtFlash: number;
  blinkHidden: boolean;
  encounter?: EncounterState;
}

// World material atlas cells (5 procedural PBR materials in horizontal strip)
const MAT_COUNT = 5;

const MAX_LIGHTS = 12;
const MAX_BOXES = 8;
const MAX_QUADS = 3600;
const FLOATS_PER_VERT = 12;

// Dragon visual height in logical world units (px on 360px-tall stage)
const DRAGON_DRAW_HEIGHT = 76;
const DRAGON_GRID_X = 24;
const DRAGON_GRID_Y = 28;

interface DragonTexSet {
  albedo: WebGLTexture;
  normal: WebGLTexture;
  rough: WebGLTexture;
  aspect: number; // width / height after tight crop
}

// --- Shaders -------------------------------------------------------------------

const SKY_VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const SKY_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform float uTime;
uniform float uCameraX;
uniform vec2 uViewSize;
uniform float uFloorY;
uniform float uWorldH;
uniform int uBiome; // 0=A1 Forest, 1=A2 Ice, 2=B1 Sky, 3=B2 Fire

uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uFog;
uniform vec3 uSunColor;
uniform vec2 uSunPos;
uniform vec3 uKeyColor;
uniform vec3 uAmbient;
uniform vec3 uHemiGround;

uniform int uLightCount;
uniform vec4 uLightPosRad[${MAX_LIGHTS}];
uniform vec4 uLightColInt[${MAX_LIGHTS}];

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float vnoise1(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
}

const mat2 ROT2 = mat2(0.80, -0.60, 0.60, 0.80);

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = ROT2 * p * 2.04 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float ridgedFbm1(float x) {
  float v = 0.0;
  float a = 0.54;
  float f = 1.0;
  for (int i = 0; i < 4; i++) {
    float n = 1.0 - abs(vnoise1(x * f + float(i) * 13.7) * 2.0 - 1.0);
    v += n * n * a;
    f *= 2.08;
    a *= 0.48;
  }
  return v;
}

// Fast Voronoi edge distance for rock flagstones, ice cracks & magma crust
vec2 voronoi(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) {
        md2 = md;
        md = d;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  float d1 = sqrt(md);
  float d2 = sqrt(md2);
  return vec2(d1, d2 - d1); // x=cell center dist, y=edge crack dist
}

// Realistic conifer tree-line silhouette for A1/A2
float pineSilhouette(float x, float freq) {
  float cell = floor(x * freq);
  float fx = fract(x * freq) - 0.5;
  float h = 0.35 + hash11(cell * 17.3 + freq) * 0.65;
  float cone = max(0.0, 1.0 - abs(fx) * 2.55);
  float boughs = 0.8 + 0.2 * sin(cone * 18.0 + hash11(cell) * 6.0);
  return h * pow(max(0.0001, cone), 0.72) * boughs;
}

// Volumetric sunlit mountain ridge helper with analytical slope lighting & fog
vec3 shadeMountain(
  vec2 worldPos,
  float heightPx,
  float slope,
  float dist01,
  vec3 rockCol,
  vec3 capCol,
  vec2 sunScreenDir
) {
  float depthBelow = max(0.0, heightPx - (uWorldH - worldPos.y));
  vec3 N = normalize(vec3(-slope * 2.2, 0.48, 0.72));
  vec3 L = normalize(vec3(sunScreenDir.x - 0.5, sunScreenDir.y * 0.65 + 0.25, 0.58));
  float ndl = max(0.0, dot(N, L));

  // Fine rock stratification & micro bump noise
  float strata = fbm(vec2(worldPos.x * 0.018, worldPos.y * 0.065 + sin(worldPos.x * 0.008) * 1.4));
  float micro = fbm(vec2(worldPos.x * 0.055, worldPos.y * 0.055));
  float capMask = smoothstep(26.0, 4.0, depthBelow) * smoothstep(0.65, 0.08, abs(slope));
  vec3 albedo = mix(rockCol * (0.68 + strata * 0.62), capCol * (0.8 + micro * 0.32), capMask);

  // Subtle ambient occlusion deeper down the cliff face
  float ao = mix(0.55, 1.0, smoothstep(85.0, 8.0, depthBelow));
  vec3 lit = albedo * (uAmbient * 1.15 + uKeyColor * ndl * 1.05) * ao;
  // Soft sunlit rim right along the ridge crest
  float crest = exp(-depthBelow * 0.16) * max(0.0, ndl + 0.2);
  lit += uSunColor * crest * 0.24;

  // Exponential aerial perspective fog into sky horizon
  float fogAmt = clamp(dist01 * 0.78 + smoothstep(0.0, 140.0, worldPos.y - (uWorldH - heightPx)) * 0.08, 0.0, 0.88);
  return mix(lit, mix(uFog, uSkyHorizon, 0.35), fogAmt);
}

// Compute real dynamic light contribution from dragon, aim orb, crates & lanterns
vec3 evalWorldLights(vec2 worldPos, vec3 N, vec3 baseCol, float rough) {
  vec3 sum = vec3(0.0);
  vec3 V = vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec2 lp = uLightPosRad[i].xy;
    float rad = max(1.0, uLightPosRad[i].z);
    vec2 toL = lp - worldPos;
    float d = length(toL);
    if (d < rad) {
      float att = pow(max(0.0001, 1.0 - d / rad), 1.95);
      vec3 L = normalize(vec3(toL.x, -toL.y, 38.0));
      float ndl = max(0.0, dot(N, L));
      vec3 H = normalize(L + V);
      float specPow = mix(46.0, 6.0, rough);
      float spec = pow(max(0.0001, dot(N, H)), specPow) * mix(0.65, 0.06, rough);
      vec3 lc = uLightColInt[i].rgb * uLightColInt[i].a * att;
      sum += baseCol * lc * (0.28 + ndl * 0.92) + lc * spec;
    }
  }
  return sum;
}

// Realistic per-pixel PBR Ground Plane (y >= BODEN)
vec3 shadeGround(vec2 worldPos) {
  float depth = worldPos.y - uFloorY; // 0 at walking surface, 60 at bottom edge
  float d01 = clamp(depth / max(1.0, uWorldH - uFloorY), 0.0, 1.0);

  vec3 N = vec3(0.0, 0.15, 0.98);
  vec3 baseCol = vec3(0.16);
  float rough = 0.72;
  vec3 emissive = vec3(0.0);

  if (uBiome == 0) {
    // A1: Mossy carved forest stone flagstones + damp specular puddles + turf edge
    vec2 uvS = vec2(worldPos.x * 0.032, depth * 0.068 + 0.25);
    vec2 vor = voronoi(uvS);
    float micro = fbm(worldPos * 0.12);
    float crack = smoothstep(0.03, 0.13, vor.y);
    float moss = smoothstep(0.46, 0.72, fbm(vec2(worldPos.x * 0.045, depth * 0.09))) * (1.0 - smoothstep(0.0, 26.0, depth));
    float stoneShade = 0.74 + 0.34 * hash21(floor(uvS)) + (micro - 0.5) * 0.22;
    vec3 stone = vec3(0.22, 0.21, 0.18) * stoneShade;
    vec3 soil = vec3(0.09, 0.08, 0.06);
    vec3 turf = vec3(0.17, 0.34, 0.13) * (0.78 + micro * 0.42);
    baseCol = mix(soil, stone, crack);
    baseCol = mix(baseCol, turf, max(moss, smoothstep(7.5, 0.0, depth) * 0.92));
    // Wet micro-puddle specular near top edge (single-pass Voronoi + cheap micro slope)
    rough = mix(0.82, 0.26, smoothstep(10.0, 2.0, depth) * (0.4 + 0.6 * micro));
    float hR = fbm((worldPos + vec2(2.0, 0.0)) * 0.12);
    N = normalize(vec3((micro - hR) * 3.4, 0.38, 0.88));
  } else if (uBiome == 1) {
    // A2: Deep polished glacial slate & translucent frozen ice with subsurface fractures
    vec2 uvI = vec2(worldPos.x * 0.028, depth * 0.055);
    vec2 vor = voronoi(uvI);
    float micro = fbm(worldPos * 0.09);
    float fracture = 1.0 - smoothstep(0.0, 0.09, vor.y);
    float frostRim = smoothstep(8.0, 0.0, depth);
    vec3 deepIce = vec3(0.08, 0.15, 0.26) * (0.78 + micro * 0.35);
    vec3 glaze = vec3(0.2, 0.34, 0.5);
    vec3 snowLip = vec3(0.62, 0.74, 0.86);
    baseCol = mix(deepIce, glaze, (1.0 - d01) * 0.5 + micro * 0.25);
    baseCol = mix(baseCol, vec3(0.36, 0.64, 0.86), fracture * 0.65);
    baseCol = mix(baseCol, snowLip, frostRim * 0.72);
    emissive = vec3(0.08, 0.28, 0.46) * fracture * (0.35 + 0.2 * sin(uTime * 0.8 + worldPos.x * 0.02));
    rough = mix(0.18, 0.62, frostRim * 0.7 + (1.0 - micro) * 0.2);
    float hR = fbm((worldPos + vec2(2.0, 0.0)) * 0.09);
    N = normalize(vec3((micro - hR) * 2.8, 0.34, 0.9));
  } else if (uBiome == 2) {
    // B1: Carved weathered sky-limestone slabs with luminous turquoise rune joints
    vec2 uvB = vec2(worldPos.x * 0.024, depth * 0.075);
    float seamX = abs(fract(uvB.x) - 0.5);
    float seamY = abs(fract(uvB.y + 0.5 * floor(uvB.x)) - 0.5);
    float mortar = smoothstep(0.45, 0.485, max(seamX, seamY));
    float micro = fbm(worldPos * 0.11);
    vec3 slab = vec3(0.26, 0.32, 0.41) * (0.78 + micro * 0.36);
    vec3 rimGold = vec3(0.56, 0.54, 0.48);
    baseCol = mix(slab, vec3(0.1, 0.15, 0.22), mortar);
    baseCol = mix(baseCol, rimGold, smoothstep(5.0, 0.0, depth) * 0.62);
    float runePulse = 0.55 + 0.25 * sin(uTime * 1.8 + worldPos.x * 0.015);
    emissive = vec3(0.14, 0.56, 0.68) * mortar * (1.0 - d01 * 0.6) * runePulse;
    rough = mix(0.42, 0.78, micro * 0.65);
    N = normalize(vec3((micro - 0.5) * 1.4, 0.36, 0.9));
  } else {
    // B2: Chiseled cracked basalt & obsidian with molten magma veins glowing underneath!
    vec2 uvM = vec2(worldPos.x * 0.032, depth * 0.068);
    vec2 vor = voronoi(uvM + vec2(fbm(uvM * 1.4) * 0.25, 0.0));
    float crack = 1.0 - smoothstep(0.015, 0.1, vor.y);
    float micro = fbm(worldPos * 0.13);
    vec3 basalt = vec3(0.1, 0.09, 0.09) * (0.7 + micro * 0.55);
    vec3 bronzeLip = vec3(0.58, 0.39, 0.18);
    baseCol = mix(basalt, bronzeLip, smoothstep(5.0, 0.0, depth) * 0.78);
    float magmaHeat = (0.65 + 0.35 * sin(uTime * 2.3 + worldPos.x * 0.025 + micro * 3.0)) * smoothstep(2.0, 24.0, depth);
    vec3 magmaCol = mix(vec3(0.95, 0.24, 0.04), vec3(1.0, 0.78, 0.28), smoothstep(0.04, 0.0, vor.y));
    emissive = magmaCol * crack * magmaHeat * 1.15;
    rough = mix(0.68, 0.22, smoothstep(6.0, 0.0, depth) * 0.7);
    float hR = fbm((worldPos + vec2(2.0, 0.0)) * 0.13);
    N = normalize(vec3((micro - hR) * 3.6, 0.35, 0.88));
  }

  // Sun/moon key lighting + hemisphere bounce + crisp walking-edge rim
  vec3 L = normalize(vec3(uSunPos.x - 0.5, 0.58, 0.65));
  float ndl = max(0.0, dot(N, L));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(0.0001, dot(N, H)), mix(42.0, 8.0, rough)) * mix(0.45, 0.04, rough);
  float topEdge = exp(-depth * 0.35);

  vec3 lit = baseCol * (uAmbient * 0.95 + uHemiGround * d01 * 0.75 + uKeyColor * ndl * 0.85);
  lit += uKeyColor * spec * 0.55;
  lit += mix(uSunColor, uKeyColor, 0.5) * topEdge * 0.16;
  lit += emissive;

  // Real dynamic point lights (glowing crates, dragon, cursor orb & lanterns/braziers!)
  lit += evalWorldLights(worldPos, N, baseCol, rough);

  // Subtle grounded contact darkening underneath the lower viewport edge
  lit *= mix(1.0, 0.52, pow(max(0.0001, d01), 1.45));
  return lit;
}

void main() {
  vec2 uv = vUv;
  float aspect = uViewSize.x / max(1.0, uViewSize.y);
  vec2 worldPos = vec2(uv.x * uViewSize.x + uCameraX, (1.0 - uv.y) * uWorldH);

  // Seamless pixel-perfect transition into the PBR Ground Plane at BODEN
  if (worldPos.y >= uFloorY) {
    gl_FragColor = vec4(shadeGround(worldPos), 1.0);
    return;
  }

  // --- 1. Physical Rayleigh/Mie Sky Scattering ---
  float hSky = clamp((uFloorY - worldPos.y) / uFloorY, 0.0, 1.0);
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(max(0.0001, hSky), 0.62));

  // Solar / lunar Mie halo & soft atmospheric disc
  vec2 dp = (uv - uSunPos) * vec2(aspect, 1.0);
  float sunDist = length(dp);
  float mie = exp(-sunDist * 2.8) * 0.42 + exp(-sunDist * 9.5) * 0.55;
  float sunDisc = smoothstep(0.068, 0.032, sunDist);
  col += uSunColor * (mie * 0.72 + sunDisc * 1.15);

  // Subtle volumetric crepuscular god-rays slanting from the sun across the realm
  float rayCoord = (uv.x - uSunPos.x) * aspect - (uv.y - uSunPos.y) * (uSunPos.x - 0.5) * 1.1;
  float rayWave = fbm(vec2(rayCoord * 9.0 + uCameraX * 0.0005, uTime * 0.025));
  float rays = smoothstep(0.46, 0.85, rayWave) * exp(-sunDist * 1.65) * smoothstep(0.05, 0.35, hSky);
  col += uSunColor * rays * (uBiome == 1 ? 0.14 : 0.24);

  // Animated ray-striated Aurora Borealis in A2 Kristallkönigreich
  if (uBiome == 1) {
    float aWave1 = sin(uv.x * 4.2 + uCameraX * 0.0009 + uTime * 0.22) * 0.065;
    float aWave2 = cos(uv.x * 6.8 - uCameraX * 0.0006 + uTime * 0.17) * 0.045;
    float curtain1 = smoothstep(0.56 + aWave1, 0.67 + aWave1, uv.y) * exp(-max(0.0, uv.y - (0.67 + aWave1)) * 6.8);
    float curtain2 = smoothstep(0.48 + aWave2, 0.59 + aWave2, uv.y) * exp(-max(0.0, uv.y - (0.59 + aWave2)) * 7.6);
    float streaks = 0.52 + 0.48 * fbm(vec2(uv.x * 22.0 + uCameraX * 0.001 + uTime * 0.04, uv.y * 1.8));
    col += vec3(0.18, 0.84, 0.72) * curtain1 * streaks * 0.52;
    col += vec3(0.36, 0.48, 0.96) * curtain2 * streaks * 0.38;
    // Crisp high-altitude twinkling stars
    vec2 starGrid = floor(vec2((uv.x * aspect + uCameraX * 0.0002) * 90.0, uv.y * 55.0));
    vec2 starF = fract(vec2((uv.x * aspect + uCameraX * 0.0002) * 90.0, uv.y * 55.0)) - 0.5;
    float sr = hash21(starGrid);
    if (sr > 0.972 && uv.y > 0.42) {
      float tw = 0.45 + 0.55 * sin(uTime * (2.0 + sr * 5.0) + sr * 90.0);
      float star = smoothstep(0.22, 0.02, length(starF)) * tw * smoothstep(0.42, 0.75, uv.y);
      col += vec3(0.86, 0.93, 1.0) * star * 1.2;
    }
  }

  // Painted volumetric cirrus / cumulus cloud bank with sunlit silver-lining tops
  vec2 cUv = vec2((worldPos.x * 0.0022 + uCameraX * -0.0019) + uTime * 0.009, uv.y * 4.4);
  float c1 = fbm(cUv);
  float c2 = fbm(cUv + vec2(0.06, 0.14));
  float cloudDens = smoothstep(0.45, 0.78, c1) * smoothstep(0.26, 0.58, uv.y) * smoothstep(1.02, 0.72, uv.y);
  float cloudLight = clamp((c1 - c2) * 2.8 + 0.48, 0.0, 1.0);
  vec3 cloudDark = mix(uFog, uSkyZenith, 0.35);
  vec3 cloudBright = mix(uSunColor, vec3(0.95, 0.96, 0.98), 0.42);
  vec3 cloudCol = mix(cloudDark, cloudBright, cloudLight);
  col = mix(col, cloudCol, cloudDens * (uBiome == 3 ? 0.48 : 0.42));

  // Volcanic incandescent ember haze rising from caldera horizon in B2
  if (uBiome == 3) {
    float vHaze = exp(-abs(hSky - 0.08) * 3.8);
    float pulse = 0.86 + 0.14 * sin(uTime * 0.9 + uv.x * 4.0);
    col += vec3(0.92, 0.3, 0.08) * vHaze * 0.52 * pulse;
  }

  // --- 2. Multi-Layer Parallax Ridged-Multifractal Terrain Shader ---
  float altFromFloor = uFloorY - worldPos.y;

  // Far Mountain Range (0.11x parallax)
  float xFar = (worldPos.x - uCameraX * 0.89) * 0.0036;
  float hFar = 72.0 + ridgedFbm1(xFar + float(uBiome) * 7.1) * 145.0;
  float sFar = (ridgedFbm1(xFar + 0.015 + float(uBiome) * 7.1) - ridgedFbm1(xFar - 0.015 + float(uBiome) * 7.1)) * 68.0;
  if (altFromFloor < hFar) {
    vec3 rCol = uBiome == 0 ? vec3(0.18, 0.28, 0.26)
              : uBiome == 1 ? vec3(0.14, 0.22, 0.36)
              : uBiome == 2 ? vec3(0.24, 0.34, 0.48)
              : vec3(0.14, 0.09, 0.1);
    vec3 cCol = uBiome == 0 ? vec3(0.32, 0.44, 0.32)
              : uBiome == 1 ? vec3(0.56, 0.7, 0.86)
              : uBiome == 2 ? vec3(0.72, 0.8, 0.9)
              : vec3(0.36, 0.16, 0.11);
    col = shadeMountain(worldPos, hFar, sFar, 0.68, rCol, cCol, uSunPos);
  }

  // B1 Cloud Sea swirling below distant spires + Floating Rock Monoliths & Sky Waterfalls!
  if (uBiome == 2) {
    float seaTop = 36.0 + fbm(vec2((worldPos.x - uCameraX * 0.78) * 0.009 + uTime * 0.03, 1.3)) * 34.0;
    if (altFromFloor < seaTop) {
      float cd = clamp((seaTop - altFromFloor) / 42.0, 0.0, 1.0);
      float cn = fbm(vec2((worldPos.x - uCameraX * 0.78) * 0.014, altFromFloor * 0.05));
      vec3 cSea = mix(vec3(0.28, 0.38, 0.54), vec3(0.86, 0.91, 0.96), (1.0 - cd * 0.6) * (0.65 + cn * 0.35));
      col = mix(col, cSea, 0.76);
    }

    // Craggy floating monolith islands with striated cliff undersides & sky waterfalls
    float islX = worldPos.x - uCameraX * 0.72;
    float islPeriod = 330.0;
    float islId = floor(islX / islPeriod);
    float islLocalX = mod(islX, islPeriod) - islPeriod * 0.5;
    float bob = sin(uTime * 0.85 + islId * 2.1) * 6.0;
    float islCenterY = 176.0 + (hash11(islId * 11.3) - 0.5) * 44.0 + bob;
    float halfW = 54.0 + hash11(islId * 7.7) * 26.0;
    float dxI = abs(islLocalX) / halfW;
    if (dxI < 1.05) {
      float topSurf = islCenterY - 8.0 + fbm(vec2(islX * 0.05, 0.5)) * 7.0;
      float botSurf = islCenterY + (1.0 - dxI * dxI) * (44.0 + fbm(vec2(islX * 0.08, islId)) * 22.0);
      if (worldPos.y > topSurf && worldPos.y < botSurf) {
        float edgeShade = fbm(vec2(islX * 0.09, worldPos.y * 0.09));
        float isGrass = smoothstep(topSurf + 11.0, topSurf + 2.0, worldPos.y);
        vec3 rockI = vec3(0.18, 0.24, 0.33) * (0.65 + edgeShade * 0.55);
        vec3 mossI = vec3(0.24, 0.44, 0.4);
        col = mix(rockI, mossI, isGrass);
        col += uSunColor * smoothstep(topSurf + 6.0, topSurf, worldPos.y) * 0.22;
      }
      // Animated sky waterfall spilling off floating cliff edge into cloud sea!
      float fallDx = abs(islLocalX - halfW * 0.45);
      if (fallDx < 6.0 && worldPos.y > topSurf + 4.0 && worldPos.y < uFloorY) {
        float fNoise = fbm(vec2(islLocalX * 0.4, worldPos.y * 0.08 - uTime * 2.2));
        float fallA = smoothstep(6.0, 1.5, fallDx) * (0.35 + fNoise * 0.55);
        col = mix(col, vec3(0.68, 0.9, 0.98), fallA * 0.58);
      }
    }
  }

  // Midground Ridge (0.28x parallax) with biome-specific architecture & waterfalls/lava
  float xMid = (worldPos.x - uCameraX * 0.72) * 0.0054;
  float hMid = 34.0 + ridgedFbm1(xMid + 19.3 + float(uBiome) * 5.2) * 92.0;
  float sMid = (ridgedFbm1(xMid + 0.018 + 19.3 + float(uBiome) * 5.2) - ridgedFbm1(xMid - 0.018 + 19.3 + float(uBiome) * 5.2)) * 54.0;

  if (uBiome == 0) {
    // A1: Lush dense conifer pine line + cliff waterfall ribbons
    float pines = pineSilhouette(worldPos.x - uCameraX * 0.68, 0.042) * 58.0;
    float forestH = hMid * 0.75 + pines * 0.68;
    if (altFromFloor < forestH) {
      float depthF = max(0.0, forestH - altFromFloor);
      float nF = fbm(vec2((worldPos.x - uCameraX * 0.68) * 0.08, altFromFloor * 0.08));
      vec3 fCol = vec3(0.09, 0.21, 0.14) * (0.65 + nF * 0.55);
      // Warm golden-hour subsurface edge scatter along treetops
      fCol += vec3(0.32, 0.48, 0.16) * exp(-depthF * 0.22) * 0.65;
      col = mix(fCol, uFog, 0.34);
    }
    // Cascading cliffside waterfalls pouring into mist behind forest lane
    float wfX = mod(worldPos.x - uCameraX * 0.72, 460.0) - 230.0;
    if (abs(wfX) < 15.0 && altFromFloor < hMid * 0.92) {
      float wFlow = fbm(vec2(wfX * 0.38, worldPos.y * 0.075 - uTime * 2.4));
      float wEdge = smoothstep(15.0, 4.0, abs(wfX));
      vec3 waterCol = mix(vec3(0.24, 0.48, 0.52), vec3(0.84, 0.95, 0.94), smoothstep(0.32, 0.76, wFlow));
      col = mix(col, waterCol, wEdge * 0.56);
    }
  } else if (uBiome == 1) {
    // A2: Deep slate glacier cliff + Ice Citadel spires + subtle warm sanctuary windows
    if (altFromFloor < hMid) {
      col = shadeMountain(worldPos, hMid, sMid, 0.44, vec3(0.09, 0.15, 0.27), vec3(0.36, 0.52, 0.7), uSunPos);
    }
    float cX = worldPos.x - uCameraX * 0.72;
    float cPeriod = 460.0;
    float cLx = mod(cX, cPeriod) - cPeriod * 0.5;
    // Gothic castle keep & tall slender crystal towers
    float spireH = 0.0;
    if (abs(cLx) < 42.0) spireH = 112.0;
    if (abs(cLx) < 14.0) spireH = 188.0 - abs(cLx) * 2.2;
    if (abs(cLx + 30.0) < 10.0) spireH = 152.0 - abs(cLx + 30.0) * 2.4;
    if (abs(cLx - 30.0) < 10.0) spireH = 148.0 - abs(cLx - 30.0) * 2.4;
    if (spireH > 0.0 && altFromFloor < spireH) {
      float tex = fbm(vec2(cX * 0.08, worldPos.y * 0.08));
      vec3 iceStone = mix(vec3(0.11, 0.2, 0.34), vec3(0.28, 0.46, 0.68), tex);
      col = mix(iceStone, uFog, 0.32);
      // Warm golden-amber glowing sanctuary windows on citadel
      float win = step(abs(cLx), 3.0) * step(abs(altFromFloor - 110.0), 8.0)
                + step(abs(cLx + 30.0), 2.5) * step(abs(altFromFloor - 96.0), 6.0)
                + step(abs(cLx - 30.0), 2.5) * step(abs(altFromFloor - 94.0), 6.0);
      col += vec3(1.0, 0.76, 0.38) * win * 0.9;
    }
  } else if (uBiome == 2) {
    if (altFromFloor < hMid * 0.72) {
      col = shadeMountain(worldPos, hMid * 0.72, sMid, 0.48, vec3(0.16, 0.24, 0.36), vec3(0.46, 0.62, 0.76), uSunPos);
    }
  } else {
    // B2: Volcanic obsidian caldera ridge with glowing Voronoi magma fissures + Fortress Keep
    if (altFromFloor < hMid) {
      col = shadeMountain(worldPos, hMid, sMid, 0.38, vec3(0.1, 0.07, 0.08), vec3(0.2, 0.12, 0.11), uSunPos);
      vec2 vM = voronoi(vec2((worldPos.x - uCameraX * 0.72) * 0.025, worldPos.y * 0.025));
      float vein = 1.0 - smoothstep(0.0, 0.06, vM.y);
      col += vec3(1.0, 0.36, 0.08) * vein * (0.45 + 0.35 * sin(uTime * 1.4 + vM.x * 5.0));
    }
    // Brutalist spiked dragon fortress silhouette
    float fX = worldPos.x - uCameraX * 0.72;
    float fLx = mod(fX, 460.0) - 230.0;
    float towerH = 0.0;
    if (abs(fLx) < 48.0) towerH = 104.0;
    if (abs(fLx) < 16.0) towerH = 166.0 - abs(fLx) * 1.5;
    if (abs(fLx + 34.0) < 12.0) towerH = 136.0 - abs(fLx + 34.0) * 1.8;
    if (abs(fLx - 34.0) < 12.0) towerH = 136.0 - abs(fLx - 34.0) * 1.8;
    if (towerH > 0.0 && altFromFloor < towerH) {
      float masonry = fbm(vec2(fX * 0.09, worldPos.y * 0.09));
      col = mix(vec3(0.07, 0.05, 0.06), vec3(0.16, 0.11, 0.1), masonry);
      float slit = step(abs(fLx), 3.2) * step(abs(altFromFloor - 118.0), 10.0)
                 + step(abs(fLx + 34.0), 2.4) * step(abs(altFromFloor - 92.0), 7.0)
                 + step(abs(fLx - 34.0), 2.4) * step(abs(altFromFloor - 92.0), 7.0);
      col += vec3(1.0, 0.48, 0.12) * slit * (0.85 + 0.15 * sin(uTime * 5.0 + fX));
    }
    // Slow glowing lava falls cascading from fortress cliff
    float lfX = mod(fX + 165.0, 460.0) - 230.0;
    if (abs(lfX) < 11.0 && altFromFloor < hMid * 0.85) {
      float flow = fbm(vec2(lfX * 0.34, worldPos.y * 0.06 - uTime * 0.9));
      float lEdge = smoothstep(11.0, 3.0, abs(lfX));
      vec3 lava = mix(vec3(0.55, 0.12, 0.02), vec3(1.0, 0.68, 0.2), smoothstep(0.32, 0.72, flow));
      col = mix(col, lava, lEdge * 0.86);
    }
  }

  // --- 3. Mid-Foreground Atmospheric Silhouette Framing (0.55x parallax) ---
  float xNear = worldPos.x - uCameraX * 0.45;
  if (uBiome == 0) {
    // Ancient gnarled forest trunks with subtle warm bark rim light (keeping play-band calm!)
    float trunkCell = floor(xNear / 240.0);
    float trunkLx = mod(xNear, 240.0) - 120.0 + (hash11(trunkCell * 9.3) - 0.5) * 40.0;
    float sway = sin(worldPos.y * 0.015 + trunkCell) * 5.0;
    float tw = 16.0 + smoothstep(120.0, 0.0, altFromFloor) * 9.0;
    if (abs(trunkLx + sway) < tw) {
      float bark = fbm(vec2(trunkLx * 0.3, worldPos.y * 0.06));
      float sideLit = smoothstep(-tw, tw, (trunkLx + sway) * sign(uSunPos.x - 0.5));
      vec3 barkCol = vec3(0.08, 0.07, 0.05) * (0.65 + bark * 0.55);
      barkCol += uSunColor * sideLit * sideLit * 0.18;
      col = mix(col, barkCol, 0.72);
    }
  } else if (uBiome == 1) {
    // Faceted translucent glacial crystal spires along mid-edge
    float cCell = floor(xNear / 220.0);
    float cLx = mod(xNear, 220.0) - 110.0;
    float cH = (58.0 + hash11(cCell * 4.7) * 52.0) * max(0.0, 1.0 - abs(cLx) / 22.0);
    if (altFromFloor < cH && cH > 2.0) {
      float edgeFres = smoothstep(2.0, 0.0, abs(abs(cLx) - 18.0 * (1.0 - altFromFloor / (cH + 0.01))));
      vec3 crys = mix(vec3(0.1, 0.24, 0.42), vec3(0.28, 0.62, 0.88), altFromFloor / max(1.0, cH));
      crys += vec3(0.55, 0.88, 1.0) * edgeFres * 0.6;
      col = mix(col, crys, 0.78);
    }
  }

  // Soft horizon atmospheric scattering right behind the playable lane so dragon, crates & ducks POP!
  float bandD = (worldPos.y - 216.0) / 86.0;
  float bandMask = exp(-(bandD * bandD));
  vec3 calmTint = uBiome == 1 ? vec3(0.06, 0.11, 0.2) : uBiome == 3 ? vec3(0.09, 0.05, 0.05) : uFog * 0.55;
  col = mix(col, calmTint, bandMask * (uBiome == 1 ? 0.36 : 0.24));

  // Real dynamic light scatter through misty air behind dragon, crates & lanterns!
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec2 lp = uLightPosRad[i].xy;
    float rad = max(1.0, uLightPosRad[i].z) * 1.1;
    float d = length(worldPos - lp);
    if (d < rad) {
      float g = pow(max(0.0001, 1.0 - d / rad), 2.4);
      col += uLightColInt[i].rgb * uLightColInt[i].a * g * 0.16;
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

const SPRITE_VERT = `
attribute vec2 aPos;
attribute vec2 aUv;
attribute vec4 aColor;
attribute float aMat;
attribute float aEmissive;
attribute float aShape;
attribute float aRough;

uniform vec2 uViewSize;
uniform vec2 uCamera;

varying vec2 vWorldPos;
varying vec2 vLocalUv;
varying vec4 vColor;
varying float vMat;
varying float vEmissive;
varying float vShape;
varying float vRough;

void main() {
  vWorldPos = aPos;
  vLocalUv = aUv;
  vColor = aColor;
  vMat = aMat;
  vEmissive = aEmissive;
  vShape = aShape;
  vRough = aRough;

  vec2 screen = aPos - uCamera;
  vec2 clip = vec2(
    (screen.x / uViewSize.x) * 2.0 - 1.0,
    1.0 - (screen.y / uViewSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

const SPRITE_FRAG = `
precision mediump float;

varying vec2 vWorldPos;
varying vec2 vLocalUv;
varying vec4 vColor;
varying float vMat;
varying float vEmissive;
varying float vShape;
varying float vRough;

uniform sampler2D uNormalAtlas;
uniform sampler2D uRoughAtlas;
uniform float uFloorY;
uniform vec3 uAmbient;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform int uLightCount;
uniform vec4 uLightPosRad[${MAX_LIGHTS}];
uniform vec4 uLightColInt[${MAX_LIGHTS}];
uniform int uBoxCount;
uniform vec4 uBoxes[${MAX_BOXES}];

float sdBox(vec2 p, vec4 b) {
  vec2 c = b.xy + b.zw * 0.5;
  vec2 d = abs(p - c) - b.zw * 0.5;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

float computeShadow(vec2 fragPos, vec2 lightPos, float skipSelf) {
  if (uBoxCount == 0 || skipSelf > 0.5) return 1.0;
  vec2 dir = lightPos - fragPos;
  float maxDist = length(dir);
  if (maxDist < 2.0) return 1.0;
  dir /= maxDist;

  float shadow = 1.0;
  float t = 4.0;
  for (int i = 0; i < 6; i++) {
    vec2 p = fragPos + dir * t;
    float minD = 999.0;
    for (int j = 0; j < ${MAX_BOXES}; j++) {
      if (j >= uBoxCount) break;
      minD = min(minD, sdBox(p, uBoxes[j]));
    }
    if (minD < 0.0) {
      shadow = 0.28;
      break;
    }
    shadow = min(shadow, clamp(0.32 + minD * 0.06, 0.28, 1.0));
    t += max(6.0, min(minD * 0.9, maxDist * 0.24));
    if (t >= maxDist) break;
  }
  return shadow;
}

float pbrSpec(vec3 N, vec3 L, vec3 V, float rough) {
  vec3 H = normalize(L + V);
  float ndh = max(0.0, dot(N, H));
  float r = max(0.08, rough);
  float a2 = r * r * r * r;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(0.0001, 3.14159 * denom * denom);
  float fresnel = 0.04 + 0.96 * pow(max(0.0001, 1.0 - max(0.0, dot(H, V))), 5.0);
  return min(2.2, D * fresnel * 0.45);
}

void main() {
  vec2 uv = vLocalUv;
  float alphaMask = 1.0;
  float shapeEdgeLight = 0.0;

  if (abs(vShape - ${SHAPE_ELLIPSE.toFixed(1)}) < 0.1) {
    vec2 p = (uv - 0.5) * 2.0;
    float d = dot(p, p);
    if (d > 1.0) discard;
    alphaMask = smoothstep(1.0, 0.84, d);
    shapeEdgeLight = d;
  } else if (abs(vShape - ${SHAPE_ROUND_RECT.toFixed(1)}) < 0.1) {
    vec2 p = abs(uv - 0.5) - vec2(0.32);
    float d = length(max(p, 0.0)) - 0.18;
    if (d > 0.0) discard;
    alphaMask = smoothstep(0.0, -0.06, d);
  } else if (abs(vShape - ${SHAPE_RING.toFixed(1)}) < 0.1) {
    vec2 p = (uv - 0.5) * 2.0;
    float r = length(p);
    float ring = abs(r - 0.72);
    if (ring > 0.28) discard;
    alphaMask = smoothstep(0.28, 0.06, ring);
  }

  float a = vColor.a * alphaMask;
  if (a < 0.01) discard;

  float matSlot = floor(vMat + 0.5);
  float atlasU = (matSlot + clamp(uv.x, 0.01, 0.99)) / ${MAT_COUNT.toFixed(1)};
  vec2 atlasUv = vec2(atlasU, clamp(uv.y, 0.01, 0.99));
  vec3 mapN = texture2D(uNormalAtlas, atlasUv).rgb * 2.0 - 1.0;
  float texRough = texture2D(uRoughAtlas, atlasUv).r;

  if (abs(vShape - ${SHAPE_ELLIPSE.toFixed(1)}) < 0.1) {
    vec2 sp = (uv - 0.5) * 2.0;
    vec3 sphereN = normalize(vec3(sp.x * 0.65, -sp.y * 0.65, max(0.25, 1.0 - shapeEdgeLight * 0.5)));
    mapN = normalize(mapN * 0.45 + sphereN * 0.85);
  } else {
    mapN = normalize(vec3(mapN.x * 1.15, -mapN.y * 1.15, max(0.35, mapN.z)));
  }

  vec3 baseCol = vColor.rgb;
  float emissive = vEmissive;
  float rough = clamp(mix(vRough, texRough, 0.55), 0.08, 0.98);
  if (abs(vShape - ${SHAPE_QUESTION_BOX.toFixed(1)}) < 0.1) {
    float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    float frame = 1.0 - smoothstep(0.08, 0.13, edge);
    baseCol = mix(baseCol, baseCol * 0.52 + vec3(0.18, 0.12, 0.05), frame);
    rough = mix(rough, 0.28, frame);
    float rv = smoothstep(0.22, 0.14, length(abs(uv - 0.5) - vec2(0.36)));
    baseCol = mix(baseCol, baseCol * 0.4 + vec3(0.45, 0.34, 0.16), rv);
    emissive *= (1.0 - frame * 0.4);
  }

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 Lk = normalize(uKeyDir);
  float ndlKey = max(0.0, dot(mapN, Lk));
  float specKey = pbrSpec(mapN, Lk, V, rough);
  vec3 lit = baseCol * (uAmbient + uKeyColor * ndlKey * 0.72) + uKeyColor * specKey * 0.38;

  float skipShadow = vEmissive > 0.65 ? 1.0 : 0.0;
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec2 lp = uLightPosRad[i].xy;
    float rad = max(1.0, uLightPosRad[i].z);
    vec2 toL = lp - vWorldPos;
    float d = length(toL);
    if (d < rad) {
      float att = pow(max(0.0001, 1.0 - d / rad), 1.85);
      vec3 L = normalize(vec3(toL.x, -toL.y, 46.0));
      float ndl = max(0.0, dot(mapN, L));
      float spec = pbrSpec(mapN, L, V, rough);
      float sh = 1.0;
      if (vWorldPos.y >= uFloorY - 2.0 || i < 2) {
        sh = computeShadow(vWorldPos, lp, skipShadow);
      }
      vec3 lc = uLightColInt[i].rgb * uLightColInt[i].a * att * sh;
      lit += baseCol * lc * (0.35 + ndl * 0.95) + lc * spec * 0.55;
    }
  }

  float rim = pow(max(0.0001, 1.0 - max(0.0, mapN.z)), 3.0);
  lit += uKeyColor * rim * 0.22 * (1.0 - rough * 0.5);
  lit += baseCol * emissive;

  gl_FragColor = vec4(lit, a);
}
`;

// Subdivided Animated Dragon Mesh Shader — renders the user's EXACT dragon artwork!
const DRAGON_VERT = `
attribute vec2 aGrid; // x in [-0.5..0.5], y in [0..1] (0 = feet/bottom, 1 = horns/top)

uniform vec2 uViewSize;
uniform vec2 uCamera;
uniform vec2 uRoot;       // world (centerX, feetY)
uniform vec2 uSize;       // world (width, height)
uniform float uFacing;    // +1 or -1
uniform vec2 uSquash;     // (sx, sy)
uniform float uLean;      // radians
uniform float uBreath;    // -1..1
uniform float uGaitPhase; // monotonic integrated phase from physics
uniform float uSpeed;     // 0..1
uniform float uVelY;      // normalized vertical velocity (-1 rising .. +1 falling)
uniform float uWingFlap;  // radians
uniform float uHeadAngle; // radians
uniform float uAirborne;  // 0..1

varying vec2 vUv;
varying vec2 vWorldPos;

void main() {
  vUv = vec2(aGrid.x + 0.5, 1.0 - aGrid.y);

  float grounded = 1.0 - uAirborne;
  float runAmt = uSpeed * grounded;

  // Normalized local coordinate anchored at feet (0,0)
  float lx = aGrid.x * uSize.x;
  float ly = -aGrid.y * uSize.y;

  // 1. Breathing chest expansion (gentle alive idle)
  float chestD = (aGrid.y - 0.48) * 3.2;
  float chestMask = exp(-(chestD * chestD));
  lx *= 1.0 + uBreath * 0.028 * chestMask;
  ly *= 1.0 + uBreath * 0.014 * aGrid.y;

  // 2. Smooth side-to-side stride split (ZERO seam discontinuity!)
  float side = smoothstep(-0.22, 0.22, aGrid.x) * 2.0 - 1.0; // smooth -1 (left) -> +1 (right)
  float legMask = smoothstep(0.36, 0.05, aGrid.y);
  float shoeMask = smoothstep(0.24, 0.0, aGrid.y);

  // Elliptical running gait: feet swing forward+up in recovery, sweep back flat on ground
  float phaseL = uGaitPhase;
  float phaseR = uGaitPhase + 3.1415926;
  float swingL = sin(phaseL);
  float liftL = max(0.0, cos(phaseL));
  float swingR = sin(phaseR);
  float liftR = max(0.0, cos(phaseR));
  float footWeight = side * 0.5 + 0.5; // 0 = left leg, 1 = right leg

  float strideX = mix(swingL, swingR, footWeight) * 6.8 * runAmt * legMask;
  float strideY = mix(liftL, liftR, footWeight) * 5.8 * runAmt * shoeMask;
  lx += strideX;
  ly -= strideY;

  // Airborne foot tuck when jumping, slight reach when landing
  float tuckLift = clamp(-uVelY, 0.0, 1.0) * 5.5 * shoeMask * uAirborne;
  float fallDrag = clamp(uVelY, 0.0, 1.0) * 3.2 * legMask * uAirborne;
  ly -= tuckLift;
  lx -= fallDrag * (0.25 + abs(aGrid.x));

  // 3. Synchronized wing flutter + stride bounce dip
  float wingX = smoothstep(0.18, 0.5, abs(aGrid.x));
  float wingD = (aGrid.y - 0.5) * 2.6;
  float wingY = exp(-(wingD * wingD));
  float wingMask = wingX * wingY;
  float runWingBounce = sin(uGaitPhase * 2.0 - 0.85) * 4.2 * runAmt;
  float wingLift = (sin(uWingFlap * 1.4) * (5.2 + uAirborne * 4.8) + runWingBounce) * wingMask;
  ly += wingLift * (0.4 + abs(aGrid.x));
  lx += sign(aGrid.x) * (cos(uWingFlap) * 1.8 * wingMask * uAirborne - runWingBounce * 0.2 * wingMask);

  // 4. Phase-lagged torso bounce & rhythmic athletic counter-rock
  float strideWave = sin(uGaitPhase);
  float bounceWave = abs(strideWave); // double frequency: 2 hops per full cycle
  float runSquash = (0.5 - bounceWave) * 0.09 * runAmt;
  float bodyRock = strideWave * 0.085 * runAmt;

  // 5. Phase-lagged head follow-through bob + mouse cursor tracking
  float headMask = smoothstep(0.56, 0.82, aGrid.y);
  float headBobY = sin(uGaitPhase * 2.0 - 0.7) * 2.1 * runAmt * headMask;
  float ha = (uHeadAngle * 0.42 + strideWave * 0.045 * runAmt) * headMask;
  float ch = cos(ha);
  float sh = sin(ha);
  vec2 headPivot = vec2(0.0, -uSize.y * 0.62);
  vec2 hp = vec2(lx, ly) - headPivot;
  lx = headPivot.x + hp.x * ch - hp.y * sh;
  ly = headPivot.y + hp.x * sh + hp.y * ch + headBobY;

  // 6. Squash & stretch anchored at ground (feet)
  lx *= uSquash.x * (1.0 + runSquash * 0.75);
  ly *= uSquash.y * (1.0 - runSquash * 0.75);

  // 7. Flip horizontally for facing direction + forward sprint lean + stride rock
  lx *= uFacing;
  float totalTilt = uLean * 0.72 + uFacing * bodyRock;
  float cl = cos(totalTilt);
  float sl = sin(totalTilt);
  vec2 rot = vec2(lx * cl - ly * sl, lx * sl + ly * cl);

  // Energetic spring hop height synced to foot contact
  float bob = bounceWave * 5.6 * runAmt;
  vec2 world = uRoot + rot + vec2(0.0, -bob);
  vWorldPos = world;

  vec2 screen = world - uCamera;
  vec2 clip = vec2(
    (screen.x / uViewSize.x) * 2.0 - 1.0,
    1.0 - (screen.y / uViewSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

const DRAGON_FRAG = `
precision mediump float;

varying vec2 vUv;
varying vec2 vWorldPos;

uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uRough;
uniform float uAlpha;
uniform float uIsGhost;
uniform vec3 uGlow;
uniform vec3 uRimColor;
uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform float uDashActive;
uniform int uLightCount;
uniform vec4 uLightPosRad[${MAX_LIGHTS}];
uniform vec4 uLightColInt[${MAX_LIGHTS}];

float pbrSpec(vec3 N, vec3 L, vec3 V, float rough) {
  vec3 H = normalize(L + V);
  float ndh = max(0.0, dot(N, H));
  float r = max(0.12, rough);
  float a2 = r * r * r * r;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(0.0001, 3.14159 * denom * denom);
  return min(1.2, D * 0.08);
}

void main() {
  vec4 tex = texture2D(uAlbedo, vUv);
  if (tex.a < 0.04) discard;

  // Dash elemental afterimage ghost uses exact dragon silhouette!
  if (uIsGhost > 0.5) {
    vec3 gCol = mix(tex.rgb, uGlow * 1.4, 0.72);
    gl_FragColor = vec4(gCol, tex.a * uAlpha);
    return;
  }

  vec3 N = normalize(texture2D(uNormal, vUv).rgb * 2.0 - 1.0);
  N.y = -N.y;
  float rough = clamp(texture2D(uRough, vUv).r, 0.16, 0.92);
  vec3 V = vec3(0.0, 0.0, 1.0);

  // Balanced PBR lighting tying exact dragon artwork into each world's key/fill/rim rig
  vec3 Lk = normalize(uKeyDir);
  float ndlKey = max(0.0, dot(N, Lk));
  float specKey = pbrSpec(N, Lk, V, rough);
  vec3 lit = tex.rgb * (0.64 + ndlKey * 0.48) + uKeyColor * specKey * 0.46;

  // Real-time moving point lights (lanterns, braziers, glowing crates, cursor aim, FX)
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec2 lp = uLightPosRad[i].xy;
    float rad = max(1.0, uLightPosRad[i].z);
    vec2 toL = lp - vWorldPos;
    float d = length(toL);
    if (d < rad) {
      float att = pow(max(0.0001, 1.0 - d / rad), 1.85);
      vec3 L = normalize(vec3(toL.x, -toL.y, 44.0));
      float ndl = max(0.0, dot(N, L));
      float spec = pbrSpec(N, L, V, rough);
      vec3 lc = uLightColInt[i].rgb * uLightColInt[i].a * att;
      lit += tex.rgb * lc * (0.14 + ndl * 0.34) + lc * spec * 0.52;
    }
  }

  // Crisp silhouette Fresnel rim light unifying dragon with world sun/aurora/magma
  float rim = pow(max(0.0001, 1.0 - max(0.0, N.z)), 2.5);
  lit += uRimColor * rim * (0.32 + uDashActive * 0.78);

  gl_FragColor = vec4(lit, tex.a * uAlpha);
}
`;

const POST_VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const BRIGHT_FRAG = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float soft = smoothstep(0.76, 1.24, lum);
  gl_FragColor = vec4(c * soft * 0.68, 1.0);
}
`;

const BLUR_FRAG = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  vec3 sum = texture2D(uTex, vUv).rgb * 0.227027;
  sum += texture2D(uTex, vUv + uDir * 1.384615).rgb * 0.316216;
  sum += texture2D(uTex, vUv - uDir * 1.384615).rgb * 0.316216;
  sum += texture2D(uTex, vUv + uDir * 3.230769).rgb * 0.070270;
  sum += texture2D(uTex, vUv - uDir * 3.230769).rgb * 0.070270;
  gl_FragColor = vec4(sum, 1.0);
}
`;

const COMPOSITE_FRAG = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uChroma;
uniform float uDashBlur;
uniform float uHurtFlash;
uniform float uTime;
uniform float uExposure;

vec3 acesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 centered = vUv - 0.5;
  float edge = length(centered);
  vec2 caOffset = centered * (uChroma * 0.018 + 0.0008);

  float r = texture2D(uScene, vUv + caOffset).r;
  float g = texture2D(uScene, vUv).g;
  float b = texture2D(uScene, vUv - caOffset).b;
  vec3 col = vec3(r, g, b);

  if (uDashBlur > 0.01) {
    vec3 smear = vec3(0.0);
    for (int i = 1; i <= 3; i++) {
      float fi = float(i) * uDashBlur * 0.0055;
      smear += texture2D(uScene, vUv + vec2(fi, 0.0)).rgb;
      smear += texture2D(uScene, vUv - vec2(fi, 0.0)).rgb;
    }
    col = mix(col, (col + smear) / 7.0, 0.48);
  }

  vec3 bloom = texture2D(uBloom, vUv).rgb;
  col += bloom * 0.58;

  if (uHurtFlash > 0.01) {
    col = mix(col, vec3(1.0, 0.16, 0.18), uHurtFlash * smoothstep(0.15, 0.85, edge) * 0.65);
  }

  col = acesToneMap(col * uExposure);

  float vig = smoothstep(1.02, 0.34, edge);
  col *= mix(0.76, 1.0, vig);
  float grain = (fract(sin(dot(vUv * 512.0 + uTime * 7.3, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.011;
  col = max(vec3(0.0), col + grain);

  gl_FragColor = vec4(col, 1.0);
}
`;

// --- Procedural World Material Atlas ------------------------------------------

function hash2(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileNoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

interface CachedAtlasData {
  normalBytes: Uint8Array;
  roughBytes: Uint8Array;
  w: number;
  h: number;
}
let cachedAtlasData: CachedAtlasData | null = null;

function buildMaterialAtlas(gl: WebGLRenderingContext): {
  normalTex: WebGLTexture;
  roughTex: WebGLTexture;
} {
  if (cachedAtlasData) {
    return {
      normalTex: uploadRGBATexture(gl, cachedAtlasData.normalBytes, cachedAtlasData.w, cachedAtlasData.h),
      roughTex: uploadRGBATexture(gl, cachedAtlasData.roughBytes, cachedAtlasData.w, cachedAtlasData.h),
    };
  }
  const cell = 128;
  const w = cell * MAT_COUNT;
  const h = cell;
  const normalBytes = new Uint8Array(w * h * 4);
  const roughBytes = new Uint8Array(w * h * 4);
  const heightBuf = new Float32Array(cell * cell);
  const roughBuf = new Float32Array(cell * cell);

  for (let mat = 0; mat < MAT_COUNT; mat++) {
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const u = x / cell;
        const v = y / cell;
        let height = 0.5;
        let rough = 0.65;

        if (mat === MAT_PLAIN) {
          const weave = Math.sin(u * Math.PI * 36) * Math.cos(v * Math.PI * 36) * 0.14;
          const micro = tileNoise(u * 16, v * 16, 16, 1) * 0.25;
          height = 0.5 + weave + micro * 0.35;
          rough = 0.78 + micro * 0.16;
        } else if (mat === MAT_SCALE) {
          const rows = 10;
          const cols = 10;
          const sy = v * rows;
          const rowIdx = Math.floor(sy);
          const sx = u * cols + (rowIdx % 2) * 0.5;
          const fx = sx - Math.floor(sx) - 0.5;
          const fy = sy - rowIdx - 0.5;
          const dist = Math.hypot(fx * 1.15, fy * 0.95);
          const ridge = Math.max(0, 1 - dist * 1.75);
          const fine = tileNoise(u * 24, v * 24, 24, 3) * 0.12;
          height = ridge * 0.8 + fine;
          rough = 0.28 + (1 - ridge) * 0.42;
        } else if (mat === MAT_STONE) {
          const rows = 4;
          const cols = 2;
          const by = v * rows;
          const rowIdx = Math.floor(by);
          const bx = u * cols + (rowIdx % 2) * 0.5;
          const fx = bx - Math.floor(bx);
          const fy = by - rowIdx;
          const mortarX = Math.min(fx, 1 - fx);
          const mortarY = Math.min(fy, 1 - fy);
          const bevel = Math.min(1, Math.min(mortarX * 14, mortarY * 10));
          const n1 = tileNoise(u * 8, v * 8, 8, 5);
          const n2 = tileNoise(u * 24, v * 24, 24, 8);
          height = bevel * (0.58 + n1 * 0.28 + n2 * 0.14);
          rough = 0.88 - bevel * 0.22 + n2 * 0.1;
        } else if (mat === MAT_WOOD) {
          const plank = Math.sin(u * Math.PI * 10) * 0.08;
          const grain = tileNoise(u * 6, v * 28, 28, 12) * 0.3;
          const edge = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v));
          const border = edge < 0.11 ? 0.92 : 0.48;
          height = border + plank + grain * (edge < 0.11 ? 0.1 : 0.6);
          rough = edge < 0.11 ? 0.24 : 0.62 + grain * 0.2;
        } else {
          const vein = Math.pow(Math.abs(Math.sin((u + v * 0.4) * Math.PI * 14)), 0.45);
          const n = tileNoise(u * 12, v * 12, 12, 19);
          height = 0.35 + vein * 0.45 + n * 0.2;
          rough = 0.44 + (1 - vein) * 0.28;
        }

        heightBuf[y * cell + x] = height;
        roughBuf[y * cell + x] = Math.max(0.05, Math.min(0.98, rough));
      }
    }

    const strength = mat === MAT_STONE ? 3.2 : mat === MAT_SCALE ? 2.8 : 2.1;
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const xm = (x - 1 + cell) % cell;
        const xp = (x + 1) % cell;
        const ym = (y - 1 + cell) % cell;
        const yp = (y + 1) % cell;

        const tl = heightBuf[ym * cell + xm]!;
        const t = heightBuf[ym * cell + x]!;
        const tr = heightBuf[ym * cell + xp]!;
        const l = heightBuf[y * cell + xm]!;
        const r = heightBuf[y * cell + xp]!;
        const bl = heightBuf[yp * cell + xm]!;
        const b = heightBuf[yp * cell + x]!;
        const br = heightBuf[yp * cell + xp]!;

        const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
        const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
        const dz = 1.0;
        const inv = 1 / Math.hypot(dx, dy, dz);

        const idx = (y * w + (mat * cell + x)) * 4;
        normalBytes[idx] = Math.round((dx * inv * 0.5 + 0.5) * 255);
        normalBytes[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
        normalBytes[idx + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
        normalBytes[idx + 3] = 255;

        const rg = Math.round(roughBuf[y * cell + x]! * 255);
        roughBytes[idx] = rg;
        roughBytes[idx + 1] = rg;
        roughBytes[idx + 2] = rg;
        roughBytes[idx + 3] = 255;
      }
    }
  }

  cachedAtlasData = { normalBytes, roughBytes, w, h };
  return {
    normalTex: uploadRGBATexture(gl, normalBytes, w, h),
    roughTex: uploadRGBATexture(gl, roughBytes, w, h),
  };
}

// --- Dragon Artwork -> GPU Albedo + Normal + Roughness Textures ---------------

function uploadRGBATexture(
  gl: WebGLRenderingContext,
  bytes: Uint8Array,
  w: number,
  h: number,
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/**
 * Loads one of the user's exact dragon PNGs, strips any outer white background
 * via border BFS flood-fill (preserving interior whites like A2's white body,
 * shirts & eyes), crops tightly to feet, and builds Normal & Roughness maps.
 */
interface CachedDragonCPU {
  albedoBytes: Uint8Array;
  normalBytes: Uint8Array;
  roughBytes: Uint8Array;
  cw: number;
  ch: number;
  aspect: number;
}
const dragonCPUCache = new Map<string, CachedDragonCPU>();

function buildDragonTexSet(
  gl: WebGLRenderingContext,
  img: HTMLImageElement,
  cacheKey: string,
): DragonTexSet {
  const hit = dragonCPUCache.get(cacheKey);
  if (hit) {
    return {
      albedo: uploadRGBATexture(gl, hit.albedoBytes, hit.cw, hit.ch),
      normal: uploadRGBATexture(gl, hit.normalBytes, hit.cw, hit.ch),
      rough: uploadRGBATexture(gl, hit.roughBytes, hit.cw, hit.ch),
      aspect: hit.aspect,
    };
  }
  const maxDim = 384;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const sw = Math.max(1, Math.round(img.naturalWidth * scale));
  const sh = Math.max(1, Math.round(img.naturalHeight * scale));

  const cvs = document.createElement('canvas');
  cvs.width = sw;
  cvs.height = sh;
  const ctx = cvs.getContext('2d')!;
  ctx.drawImage(img, 0, 0, sw, sh);
  const id = ctx.getImageData(0, 0, sw, sh);
  const px = id.data;

  // Check if corners are opaque white; if so, remove ONLY outer connected white background
  const isWhiteBg = (i: number) => {
    const r = px[i]!;
    const g = px[i + 1]!;
    const b = px[i + 2]!;
    const a = px[i + 3]!;
    if (a < 30) return true;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return maxC > 240 && minC > 230 && maxC - minC < 18;
  };

  const cornersOpaqueWhite =
    px[3]! > 220 && isWhiteBg(0) && isWhiteBg((sw - 1) * 4);

  if (cornersOpaqueWhite) {
    const visited = new Uint8Array(sw * sh);
    const queue = new Int32Array(sw * sh);
    let qh = 0;
    let qt = 0;
    const push = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= sw || y >= sh) return;
      const idx = y * sw + x;
      if (visited[idx]) return;
      if (isWhiteBg(idx * 4)) {
        visited[idx] = 1;
        queue[qt++] = idx;
      }
    };
    for (let x = 0; x < sw; x++) {
      push(x, 0);
      push(x, sh - 1);
    }
    for (let y = 0; y < sh; y++) {
      push(0, y);
      push(sw - 1, y);
    }
    while (qh < qt) {
      const idx = queue[qh++]!;
      const x = idx % sw;
      const y = (idx / sw) | 0;
      px[idx * 4 + 3] = 0;
      push(x + 1, y);
      push(x - 1, y);
      push(x, y + 1);
      push(x, y - 1);
    }
    // Soft 1px edge de-fringe
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const idx = y * sw + x;
        const p4 = idx * 4;
        if (px[p4 + 3]! === 0) continue;
        const touchesBg =
          px[(idx - 1) * 4 + 3] === 0 ||
          px[(idx + 1) * 4 + 3] === 0 ||
          px[(idx - sw) * 4 + 3] === 0 ||
          px[(idx + sw) * 4 + 3] === 0;
        if (touchesBg && isWhiteBg(p4)) {
          px[p4 + 3] = 0;
        }
      }
    }
  }

  // Tight opaque bounding box so feet sit flush on BODEN
  let minX = sw;
  let minY = sh;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (px[(y * sw + x) * 4 + 3]! > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) {
    minX = 0;
    minY = 0;
    maxX = sw - 1;
    maxY = sh - 1;
  }
  const pad = 4;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(sw - 1, maxX + pad);
  maxY = Math.min(sh - 1, maxY + pad);

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const albedoBytes = new Uint8Array(cw * ch * 4);
  const normalBytes = new Uint8Array(cw * ch * 4);
  const roughBytes = new Uint8Array(cw * ch * 4);
  const lumBuf = new Float32Array(cw * ch);

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((minY + y) * sw + (minX + x)) * 4;
      const di = (y * cw + x) * 4;
      const r = px[si]!;
      const g = px[si + 1]!;
      const b = px[si + 2]!;
      const a = px[si + 3]!;
      albedoBytes[di] = r;
      albedoBytes[di + 1] = g;
      albedoBytes[di + 2] = b;
      albedoBytes[di + 3] = a;

      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const alphaF = a / 255;
      // Blend luminance height with subtle cylindrical dome for crisp 3D shading
      const nx = (x / Math.max(1, cw - 1)) * 2 - 1;
      const ny = (y / Math.max(1, ch - 1)) * 2 - 1;
      const dome = Math.max(0, 1 - (nx * nx * 0.45 + ny * ny * 0.25));
      lumBuf[y * cw + x] = (lum * 0.55 + dome * 0.45) * alphaF;

      const maxC = Math.max(r, g, b) / 255;
      const minC = Math.min(r, g, b) / 255;
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const rg = Math.round(
        Math.max(0.18, Math.min(0.92, 0.78 - lum * 0.28 - sat * 0.15)) * 255,
      );
      roughBytes[di] = rg;
      roughBytes[di + 1] = rg;
      roughBytes[di + 2] = rg;
      roughBytes[di + 3] = 255;
    }
  }

  // Sobel gradients -> tangent-space Normal Map
  const strength = 2.6;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(cw - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(ch - 1, y + 1);

      const tl = lumBuf[ym * cw + xm]!;
      const t = lumBuf[ym * cw + x]!;
      const tr = lumBuf[ym * cw + xp]!;
      const l = lumBuf[y * cw + xm]!;
      const r = lumBuf[y * cw + xp]!;
      const bl = lumBuf[yp * cw + xm]!;
      const b = lumBuf[yp * cw + x]!;
      const br = lumBuf[yp * cw + xp]!;

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);

      const di = (y * cw + x) * 4;
      normalBytes[di] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      normalBytes[di + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      normalBytes[di + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      normalBytes[di + 3] = 255;
    }
  }

  const aspect = cw / ch;
  dragonCPUCache.set(cacheKey, {
    albedoBytes,
    normalBytes,
    roughBytes,
    cw,
    ch,
    aspect,
  });

  return {
    albedo: uploadRGBATexture(gl, albedoBytes, cw, ch),
    normal: uploadRGBATexture(gl, normalBytes, cw, ch),
    rough: uploadRGBATexture(gl, roughBytes, cw, ch),
    aspect,
  };
}

function buildDragonGridBuffer(gl: WebGLRenderingContext): {
  buf: WebGLBuffer;
  vertCount: number;
} {
  const verts: number[] = [];
  for (let iy = 0; iy < DRAGON_GRID_Y; iy++) {
    const y0 = iy / DRAGON_GRID_Y;
    const y1 = (iy + 1) / DRAGON_GRID_Y;
    for (let ix = 0; ix < DRAGON_GRID_X; ix++) {
      const x0 = ix / DRAGON_GRID_X - 0.5;
      const x1 = (ix + 1) / DRAGON_GRID_X - 0.5;
      verts.push(x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1);
    }
  }
  const buf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  return { buf, vertCount: verts.length / 2 };
}

// --- WebGL Helpers -------------------------------------------------------------

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'Shader compile failed';
    gl.deleteShader(sh);
    throw new Error(log);
  }
  return sh;
}

function linkProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const prog = gl.createProgram()!;
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Program link failed';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

interface FBO {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

function createFBO(gl: WebGLRenderingContext, w: number, h: number): FBO {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fb, tex, w, h };
}

// --- Main Renderer Class -------------------------------------------------------

export class WebGLDragonRenderer {
  private gl: WebGLRenderingContext;
  private skyProg: WebGLProgram;
  private spriteProg: WebGLProgram;
  private dragonProg: WebGLProgram;
  private brightProg: WebGLProgram;
  private blurProg: WebGLProgram;
  private compProg: WebGLProgram;

  private fsQuadBuf: WebGLBuffer;
  private dragonGridBuf: WebGLBuffer;
  private dragonGridVerts: number;
  private batchBuf: WebGLBuffer;
  private batchData: Float32Array;
  private vertCount = 0;

  private normalTex: WebGLTexture;
  private roughTex: WebGLTexture;
  private dragonTextures: Partial<Record<Stufe, DragonTexSet>> = {};
  private dragonLoading = new Set<Stufe>();
  private uniformCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private attribCache = new Map<WebGLProgram, Map<string, number>>();
  private posRadBuf = new Float32Array(MAX_LIGHTS * 4);
  private colIntBuf = new Float32Array(MAX_LIGHTS * 4);
  private boxUniformBuf = new Float32Array(MAX_BOXES * 4);
  private disposed = false;

  private sceneFBO: FBO | null = null;
  private bloomFBO1: FBO | null = null;
  private bloomFBO2: FBO | null = null;

  constructor(canvas: HTMLCanvasElement, initialStufe?: Stufe) {
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false, // FBO post-pass already smooths output & saves major GPU cost
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL wird in diesem Browser nicht unterstützt.');
    }
    this.gl = gl;

    this.skyProg = linkProgram(gl, SKY_VERT, SKY_FRAG);
    this.spriteProg = linkProgram(gl, SPRITE_VERT, SPRITE_FRAG);
    this.dragonProg = linkProgram(gl, DRAGON_VERT, DRAGON_FRAG);
    this.brightProg = linkProgram(gl, POST_VERT, BRIGHT_FRAG);
    this.blurProg = linkProgram(gl, POST_VERT, BLUR_FRAG);
    this.compProg = linkProgram(gl, POST_VERT, COMPOSITE_FRAG);

    this.fsQuadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const grid = buildDragonGridBuffer(gl);
    this.dragonGridBuf = grid.buf;
    this.dragonGridVerts = grid.vertCount;

    this.batchData = new Float32Array(MAX_QUADS * 6 * FLOATS_PER_VERT);
    this.batchBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.batchBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.batchData.byteLength, gl.DYNAMIC_DRAW);

    const atlas = buildMaterialAtlas(gl);
    this.normalTex = atlas.normalTex;
    this.roughTex = atlas.roughTex;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // Load ONLY the active dragon immediately to prevent startup freezes; others load on demand
    if (initialStufe) {
      this.ensureDragonTexture(initialStufe);
    } else {
      for (const s of STUFEN_REIHE) this.ensureDragonTexture(s);
    }
  }

  private uLoc(prog: WebGLProgram, name: string): WebGLUniformLocation | null {
    let map = this.uniformCache.get(prog);
    if (!map) {
      map = new Map();
      this.uniformCache.set(prog, map);
    }
    if (map.has(name)) return map.get(name)!;
    const loc = this.gl.getUniformLocation(prog, name);
    map.set(name, loc);
    return loc;
  }

  private aLoc(prog: WebGLProgram, name: string): number {
    let map = this.attribCache.get(prog);
    if (!map) {
      map = new Map();
      this.attribCache.set(prog, map);
    }
    if (map.has(name)) return map.get(name)!;
    const loc = this.gl.getAttribLocation(prog, name);
    map.set(name, loc);
    return loc;
  }

  private ensureDragonTexture(s: Stufe): void {
    if (this.dragonTextures[s] || this.dragonLoading.has(s)) return;
    const src = DRAGONS[s].portrait;
    // Fast synchronous upload if CPU bytes are already cached!
    const cached = dragonCPUCache.get(src);
    if (cached) {
      this.dragonTextures[s] = {
        albedo: uploadRGBATexture(this.gl, cached.albedoBytes, cached.cw, cached.ch),
        normal: uploadRGBATexture(this.gl, cached.normalBytes, cached.cw, cached.ch),
        rough: uploadRGBATexture(this.gl, cached.roughBytes, cached.cw, cached.ch),
        aspect: cached.aspect,
      };
      return;
    }
    this.dragonLoading.add(s);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (this.disposed) return;
      this.dragonTextures[s] = buildDragonTexSet(this.gl, img, src);
    };
    img.onerror = () => {
      this.dragonLoading.delete(s);
    };
    img.src = src;
  }

  private ensureFBOs(w: number, h: number): void {
    const gl = this.gl;
    const bw = Math.max(2, Math.floor(w * 0.5));
    const bh = Math.max(2, Math.floor(h * 0.5));
    if (this.sceneFBO && this.sceneFBO.w === w && this.sceneFBO.h === h) return;

    const kill = (f: FBO | null) => {
      if (!f) return;
      gl.deleteTexture(f.tex);
      gl.deleteFramebuffer(f.fb);
    };
    kill(this.sceneFBO);
    kill(this.bloomFBO1);
    kill(this.bloomFBO2);
    this.sceneFBO = createFBO(gl, w, h);
    this.bloomFBO1 = createFBO(gl, bw, bh);
    this.bloomFBO2 = createFBO(gl, bw, bh);
  }

  public dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    gl.deleteProgram(this.skyProg);
    gl.deleteProgram(this.spriteProg);
    gl.deleteProgram(this.dragonProg);
    gl.deleteProgram(this.brightProg);
    gl.deleteProgram(this.blurProg);
    gl.deleteProgram(this.compProg);
    gl.deleteBuffer(this.fsQuadBuf);
    gl.deleteBuffer(this.dragonGridBuf);
    gl.deleteBuffer(this.batchBuf);
    gl.deleteTexture(this.normalTex);
    gl.deleteTexture(this.roughTex);
    for (const set of Object.values(this.dragonTextures)) {
      if (set) {
        gl.deleteTexture(set.albedo);
        gl.deleteTexture(set.normal);
        gl.deleteTexture(set.rough);
      }
    }
    this.dragonTextures = {};
    this.dragonLoading.clear();
    this.uniformCache.clear();
    this.attribCache.clear();
    for (const f of [this.sceneFBO, this.bloomFBO1, this.bloomFBO2]) {
      if (f) {
        gl.deleteTexture(f.tex);
        gl.deleteFramebuffer(f.fb);
      }
    }
  }

  // --- Geometry batch builders ---

  private pushVert(
    x: number,
    y: number,
    u: number,
    v: number,
    color: RGB,
    a: number,
    mat: number,
    emissive: number,
    shape: number,
    rough: number,
  ): void {
    const o = this.vertCount * FLOATS_PER_VERT;
    if (o + FLOATS_PER_VERT > this.batchData.length) return;
    const d = this.batchData;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = u;
    d[o + 3] = v;
    d[o + 4] = color[0];
    d[o + 5] = color[1];
    d[o + 6] = color[2];
    d[o + 7] = a;
    d[o + 8] = mat;
    d[o + 9] = emissive;
    d[o + 10] = shape;
    d[o + 11] = rough;
    this.vertCount++;
  }

  private pushQuad(
    cx: number,
    cy: number,
    w: number,
    h: number,
    rot: number,
    color: RGB,
    a = 1,
    mat = MAT_PLAIN,
    emissive = 0,
    shape = SHAPE_RECT,
    rough = 0.65,
  ): void {
    if (this.vertCount + 6 > MAX_QUADS * 6) return;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const rx = (lx: number, ly: number) => cx + lx * c - ly * s;
    const ry = (lx: number, ly: number) => cy + lx * s + ly * c;

    const x0 = rx(-hw, -hh), y0 = ry(-hw, -hh);
    const x1 = rx(hw, -hh), y1 = ry(hw, -hh);
    const x2 = rx(hw, hh), y2 = ry(hw, hh);
    const x3 = rx(-hw, hh), y3 = ry(-hw, hh);

    this.pushVert(x0, y0, 0, 0, color, a, mat, emissive, shape, rough);
    this.pushVert(x1, y1, 1, 0, color, a, mat, emissive, shape, rough);
    this.pushVert(x2, y2, 1, 1, color, a, mat, emissive, shape, rough);

    this.pushVert(x0, y0, 0, 0, color, a, mat, emissive, shape, rough);
    this.pushVert(x2, y2, 1, 1, color, a, mat, emissive, shape, rough);
    this.pushVert(x3, y3, 0, 1, color, a, mat, emissive, shape, rough);
  }

  private pushSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    thickness: number,
    color: RGB,
    a = 1,
    mat = MAT_PLAIN,
    emissive = 0,
    rough = 0.65,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) return;
    this.pushQuad(
      (x0 + x1) * 0.5,
      (y0 + y1) * 0.5,
      len + thickness * 0.35,
      thickness,
      Math.atan2(dy, dx),
      color,
      a,
      mat,
      emissive,
      SHAPE_ELLIPSE,
      rough,
    );
  }

  private drawDuck(
    x: number,
    y: number,
    facing: 1 | -1,
    t: number,
    squish: number,
    alpha: number,
    stufe: Stufe,
  ): void {
    const biome = BIOMES[stufe];
    const cx = x + ENTE.breite * 0.5;
    const floor = y + ENTE.hoehe;
    const h = ENTE.hoehe * squish;
    const step = Math.sin(t * 9) * 3.5;

    // Feet
    this.pushQuad(cx - 6 + step, floor - 2, 8, 4.4, 0, [0.95, 0.46, 0.08], alpha, MAT_PLAIN, 0, SHAPE_ROUND_RECT, 0.55);
    this.pushQuad(cx + 6 - step, floor - 2, 8, 4.4, 0, [0.95, 0.46, 0.08], alpha, MAT_PLAIN, 0, SHAPE_ROUND_RECT, 0.55);
    // Dark outline silhouette behind body for crisp separation against any world biome
    this.pushQuad(cx, floor - h * 0.45, ENTE.breite + 3.5, h * 0.86 + 3.5, 0, [0.1, 0.08, 0.06], alpha * 0.85, MAT_PLAIN, 0, SHAPE_ELLIPSE, 0.9);
    // Plump sunlit body & wing
    this.pushQuad(cx, floor - h * 0.45, ENTE.breite, h * 0.82, 0, [0.99, 0.82, 0.28], alpha, MAT_FEATHER, 0.14, SHAPE_ELLIPSE, 0.44);
    this.pushQuad(cx - facing * 3.5, floor - h * 0.44, 14.5, h * 0.46, -facing * 0.28, [0.86, 0.62, 0.14], alpha, MAT_FEATHER, 0.04, SHAPE_ELLIPSE, 0.5);
    // World-matched adventure scarf
    this.pushQuad(cx + facing * 3.5, floor - h * 0.64, 14, 4.5, -facing * 0.1, biome.duckScarf, alpha, MAT_PLAIN, 0.08, SHAPE_ROUND_RECT, 0.7);
    this.pushQuad(cx - facing * 6, floor - h * 0.56, 7, 4, -facing * 0.45, biome.duckScarf, alpha, MAT_PLAIN, 0.06, SHAPE_ROUND_RECT, 0.7);
    // Head + tiny biome crest tuft
    const hx = cx + facing * (ENTE.breite * 0.34);
    const hy = floor - h * 0.84;
    this.pushQuad(hx, hy, 17.5, Math.max(7.5, h * 0.68), 0, [0.1, 0.08, 0.06], alpha * 0.85, MAT_PLAIN, 0, SHAPE_ELLIPSE, 0.9);
    this.pushQuad(hx, hy, 15, Math.max(6, h * 0.62), 0, [1.0, 0.86, 0.34], alpha, MAT_FEATHER, 0.16, SHAPE_ELLIPSE, 0.4);
    this.pushQuad(hx - facing * 2.5, hy - h * 0.3, 6.5, 5.5, -facing * 0.4, biome.duckCrest, alpha, MAT_FEATHER, 0.12, SHAPE_ELLIPSE, 0.5);
    // Beak & bright eye
    this.pushQuad(hx + facing * 8.5, hy + 1, 9.5, 4.5, 0, [0.98, 0.44, 0.06], alpha, MAT_PLAIN, 0.08, SHAPE_ROUND_RECT, 0.36);
    this.pushQuad(hx + facing * 2.5, hy - 2, 3.0, 3.0, 0, [0.06, 0.06, 0.08], alpha, MAT_PLAIN, 0, SHAPE_ELLIPSE, 0.08);
    this.pushQuad(hx + facing * 3.1, hy - 2.6, 1.2, 1.2, 0, [1, 1, 1], alpha, MAT_PLAIN, 0.95, SHAPE_ELLIPSE, 0.05);
  }

  private drawBox(x: number, y: number, used: boolean, pulse: number, stufe: Stufe): void {
    const biome = BIOMES[stufe];
    const cs = biome.crate;
    const cx = x + KISTE.breite * 0.5;
    const cy = y + KISTE.hoehe * 0.5;

    // 1. Anchored contact shadow directly underneath crate on BODEN
    this.pushQuad(cx, BODEN + 2, KISTE.breite * 1.18, 6.5, 0, [0, 0, 0], used ? 0.28 : 0.48, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);

    // 2. Slender braided iron/rope suspension tether anchored high above (realistic, zero glowing blob!)
    if (!used) {
      const shimmer = 0.78 + Math.sin(pulse * 3.6 + x * 0.03) * 0.18;
      this.pushQuad(cx - 8, y - 48, 1.3, 94, 0, cs.tether, 0.34, MAT_PLAIN, 0, SHAPE_RECT, 0.52);
      this.pushQuad(cx + 8, y - 48, 1.3, 94, 0, cs.tether, 0.34, MAT_PLAIN, 0, SHAPE_RECT, 0.52);
      // Small wrought-iron hanging rings on top corners
      this.pushQuad(cx - 8, y - 1, 5.2, 4.2, 0, cs.metal, 0.96, MAT_PLAIN, 0, SHAPE_RING, 0.28);
      this.pushQuad(cx + 8, y - 1, 5.2, 4.2, 0, cs.metal, 0.96, MAT_PLAIN, 0, SHAPE_RING, 0.28);
      // Subtle under-rim warm rune line showing headbutt zone clearly
      this.pushQuad(cx, y + KISTE.hoehe + 2.5, KISTE.breite * 0.8, 2.2, 0, cs.glow, 0.52 * shimmer, MAT_PLAIN, 0.95, SHAPE_ROUND_RECT, 0.2);
    }

    // 3. Heavy dark-iron outer frame for crisp physical silhouette against any terrain
    this.pushQuad(cx, cy, KISTE.breite + 3.2, KISTE.hoehe + 3.2, 0, used ? cs.usedFrame : cs.frame, 1, MAT_STONE, 0, SHAPE_RECT, 0.52);

    // 4. Main beveled oak-and-brass treasure crate panel (PBR wood normal map + specular rim)
    const bodyCol = used ? cs.usedBody : cs.body;
    const bodyEm = used ? 0 : 0.14 + Math.sin(pulse * 4.0) * 0.05;
    this.pushQuad(cx, cy, KISTE.breite - 1.5, KISTE.hoehe - 1.5, 0, bodyCol, 1, MAT_WOOD, bodyEm, SHAPE_QUESTION_BOX, used ? 0.82 : 0.38);

    if (!used) {
      // Recessed timber center plank border + metallic diagonal reinforcement bars
      this.pushQuad(cx, cy, KISTE.breite - 8, KISTE.hoehe - 8, 0, cs.bodyDark, 0.42, MAT_WOOD, 0, SHAPE_RECT, 0.58);
      this.pushQuad(cx, cy - KISTE.hoehe * 0.45, KISTE.breite, 3.0, 0, cs.metal, 0.96, MAT_PLAIN, 0.08, SHAPE_RECT, 0.28);
      this.pushQuad(cx, cy + KISTE.hoehe * 0.45, KISTE.breite, 3.0, 0, cs.metal, 0.96, MAT_PLAIN, 0.08, SHAPE_RECT, 0.28);
      // Four brushed metallic corner rivets
      const rOff = KISTE.breite * 0.38;
      this.pushQuad(cx - rOff, cy - rOff, 3.2, 3.2, 0, cs.metal, 1, MAT_PLAIN, 0.16, SHAPE_ELLIPSE, 0.22);
      this.pushQuad(cx + rOff, cy - rOff, 3.2, 3.2, 0, cs.metal, 1, MAT_PLAIN, 0.16, SHAPE_ELLIPSE, 0.22);
      this.pushQuad(cx - rOff, cy + rOff, 3.2, 3.2, 0, cs.metal, 1, MAT_PLAIN, 0.16, SHAPE_ELLIPSE, 0.22);
      this.pushQuad(cx + rOff, cy + rOff, 3.2, 3.2, 0, cs.metal, 1, MAT_PLAIN, 0.16, SHAPE_ELLIPSE, 0.22);

      // Embossed drop-shadowed '?' emblem inlaid with glowing amber-gold
      const sc = 1 + Math.sin(pulse * 4.2) * 0.025;
      const drawGlyph = (ox: number, oy: number, col: RGB, em: number) => {
        this.pushQuad(cx + ox, cy + oy - 5.4 * sc, 9.2 * sc, 3.2 * sc, 0, col, 1, MAT_PLAIN, em, SHAPE_ROUND_RECT, 0.22);
        this.pushQuad(cx + ox + 3.2 * sc, cy + oy - 2.7 * sc, 3.2 * sc, 5.4 * sc, 0, col, 1, MAT_PLAIN, em, SHAPE_ROUND_RECT, 0.22);
        this.pushQuad(cx + ox + 1.0 * sc, cy + oy - 0.1 * sc, 6.2 * sc, 3.0 * sc, 0, col, 1, MAT_PLAIN, em, SHAPE_ROUND_RECT, 0.22);
        this.pushQuad(cx + ox, cy + oy + 2.4 * sc, 3.2 * sc, 3.6 * sc, 0, col, 1, MAT_PLAIN, em, SHAPE_ROUND_RECT, 0.22);
        this.pushQuad(cx + ox, cy + oy + 7.2 * sc, 3.6 * sc, 3.6 * sc, 0, col, 1, MAT_PLAIN, em, SHAPE_ELLIPSE, 0.22);
      };
      drawGlyph(1.0, 1.2, cs.glyphShadow, 0);
      drawGlyph(0, 0, cs.glyph, 1.02);
    } else {
      // Used forged iron latch across opened crate
      this.pushQuad(cx, cy, KISTE.breite - 4, 4.0, 0, cs.usedFrame, 0.92, MAT_STONE, 0, SHAPE_RECT, 0.5);
      this.pushQuad(cx, cy, 7.5, 7.5, 0, cs.metal, 0.72, MAT_PLAIN, 0, SHAPE_RECT, 0.36);
    }
  }

  private drawPlatform(p: Platform, x: number, time: number): void {
    const cx = x + p.width * 0.5;
    const cy = p.y + p.height * 0.5;
    // Soft ambient occlusion shadow projected down to BODEN
    this.pushQuad(cx, BODEN + 2, p.width * 0.94, 7, 0, [0, 0, 0], 0.32, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);

    if (p.style === 'wood') {
      // Enchanted mossy timber bridge platform
      this.pushQuad(cx, cy + 2, p.width + 2, p.height, 0, [0.16, 0.11, 0.06], 1, MAT_WOOD, 0, SHAPE_ROUND_RECT, 0.65);
      this.pushQuad(cx, cy, p.width, p.height - 2, 0, [0.54, 0.36, 0.18], 1, MAT_WOOD, 0.04, SHAPE_ROUND_RECT, 0.52);
      // Top moss rim + wrought-iron corner brackets
      this.pushQuad(cx, p.y + 2, p.width - 4, 3.5, 0, [0.24, 0.52, 0.2], 0.94, MAT_PLAIN, 0.06, SHAPE_ROUND_RECT, 0.76);
      this.pushQuad(x + 6, cy, 6, p.height, 0, [0.28, 0.28, 0.3], 0.95, MAT_STONE, 0, SHAPE_RECT, 0.34);
      this.pushQuad(x + p.width - 6, cy, 6, p.height, 0, [0.28, 0.28, 0.3], 0.95, MAT_STONE, 0, SHAPE_RECT, 0.34);
    } else if (p.style === 'ice') {
      // Specular crystal-glacier shelf
      this.pushQuad(cx, cy + 2, p.width + 2, p.height + 2, 0, [0.12, 0.2, 0.32], 1, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.48);
      this.pushQuad(cx, cy, p.width, p.height - 1, 0, [0.46, 0.72, 0.9], 1, MAT_SCALE, 0.12, SHAPE_ROUND_RECT, 0.24);
      this.pushQuad(cx, p.y + 2, p.width - 6, 3.5, 0, [0.82, 0.95, 1.0], 0.95, MAT_PLAIN, 0.24, SHAPE_ROUND_RECT, 0.16);
    } else if (p.style === 'marble') {
      // Elevated sky-temple marble & bronze terrace
      this.pushQuad(cx, cy + 2, p.width + 2, p.height + 1, 0, [0.14, 0.18, 0.26], 1, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.58);
      this.pushQuad(cx, cy, p.width, p.height - 2, 0, [0.64, 0.7, 0.78], 1, MAT_STONE, 0.08, SHAPE_ROUND_RECT, 0.38);
      this.pushQuad(cx, p.y + 2.5, p.width - 4, 2.5, 0, [0.85, 0.7, 0.34], 0.96, MAT_PLAIN, 0.24, SHAPE_RECT, 0.22);
      const pulse = 0.7 + Math.sin(time * 3 + p.id) * 0.2;
      this.pushQuad(cx, cy + 6, p.width * 0.55, 3, 0, [0.44, 0.88, 1.0], 0.65 * pulse, MAT_PLAIN, 0.95, SHAPE_ELLIPSE, 0.2);
    } else {
      // Volcanic basalt bridge with glowing molten seam
      this.pushQuad(cx, cy + 2, p.width + 2, p.height + 1, 0, [0.08, 0.06, 0.06], 1, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.68);
      this.pushQuad(cx, cy, p.width, p.height - 2, 0, [0.22, 0.18, 0.18], 1, MAT_STONE, 0.04, SHAPE_ROUND_RECT, 0.56);
      const heat = 0.82 + Math.sin(time * 4.5 + p.id) * 0.18;
      this.pushQuad(cx, cy + 3, p.width - 14, 2.5, 0, [1.0, 0.42, 0.12], 0.92 * heat, MAT_PLAIN, 1.1, SHAPE_RECT, 0.25);
    }
  }

  private drawRuneTarget(tgt: ExtendedTarget, x: number, y: number, used: boolean, stufe: Stufe, time: number): void {
    const biome = BIOMES[stufe];
    const cx = x + tgt.width * 0.5;
    const cy = y + tgt.height * 0.5;
    const rot = time * 1.4 + tgt.phaseOffset;
    const alpha = used ? 0.36 : 1;

    this.pushQuad(cx, BODEN + 2, 34, 6, 0, [0, 0, 0], used ? 0.18 : 0.36, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);
    // Outer rotating rune halo
    if (!used) {
      this.pushQuad(cx, cy, tgt.width + 12, tgt.height + 12, rot, biome.crate.glow, 0.45, MAT_PLAIN, 1.15, SHAPE_RING, 0.2);
      for (let i = 0; i < 3; i++) {
        const a = rot * 1.2 + (i * Math.PI * 2) / 3;
        this.pushQuad(cx + Math.cos(a) * 23, cy + Math.sin(a) * 23, 5.5, 5.5, a, biome.crate.metal, 0.95, MAT_SCALE, 0.55, SHAPE_RECT, 0.25);
      }
    }
    // Carved stone/metallic shield core
    this.pushQuad(cx, cy, tgt.width, tgt.height, 0, [0.1, 0.11, 0.14], alpha, MAT_STONE, 0, SHAPE_ELLIPSE, 0.55);
    this.pushQuad(cx, cy, tgt.width - 6, tgt.height - 6, 0, used ? biome.crate.usedBody : biome.crate.body, alpha, MAT_SCALE, used ? 0 : 0.24, SHAPE_ELLIPSE, 0.34);
    this.pushQuad(cx, cy, 18, 18, Math.PI * 0.25, used ? biome.crate.usedFrame : biome.crate.glyph, alpha, MAT_PLAIN, used ? 0 : 1.08, SHAPE_RECT, 0.2);
    if (!used) {
      this.pushQuad(cx, cy, 8, 8, 0, [1, 1, 1], 0.92, MAT_PLAIN, 1.35, SHAPE_ELLIPSE, 0.1);
    }
  }

  private drawDashCrystal(tgt: ExtendedTarget, x: number, y: number, used: boolean, stufe: Stufe, time: number): void {
    const cx = x + tgt.width * 0.5;
    const cy = y + tgt.height * 0.5;
    const cols = stufe === 'A1'
      ? { edge: [0.22, 0.85, 0.48] as RGB, core: [0.76, 1.0, 0.82] as RGB }
      : stufe === 'A2'
        ? { edge: [0.35, 0.84, 1.0] as RGB, core: [0.92, 0.99, 1.0] as RGB }
        : stufe === 'B1'
          ? { edge: [0.32, 0.68, 1.0] as RGB, core: [0.88, 0.95, 1.0] as RGB }
          : { edge: [1.0, 0.42, 0.16] as RGB, core: [1.0, 0.88, 0.52] as RGB };

    if (used) {
      this.pushQuad(cx, cy, 20, 20, 0.3, [0.24, 0.26, 0.3], 0.42, MAT_STONE, 0, SHAPE_ELLIPSE, 0.7);
      return;
    }

    // Horizontal dash rail indicator
    this.pushQuad(cx, cy, 52, 2.2, 0, cols.edge, 0.48, MAT_PLAIN, 0.85, SHAPE_RECT, 0.2);
    this.pushQuad(cx, cy, tgt.width + 10, 14, 0, cols.edge, 0.55, MAT_PLAIN, 1.05, SHAPE_RING, 0.18);

    // Tall diamond prism crystal (2 rotated beveled quads)
    const bob = Math.sin(time * 4.5 + tgt.phaseOffset) * 0.08;
    this.pushQuad(cx, cy, 22, 34, Math.PI * 0.25 + bob, [0.08, 0.12, 0.16], 0.96, MAT_STONE, 0, SHAPE_RECT, 0.3);
    this.pushQuad(cx, cy, 18, 29, Math.PI * 0.25 + bob, cols.edge, 0.95, MAT_SCALE, 0.75, SHAPE_RECT, 0.18);
    this.pushQuad(cx - 2, cy - 2, 10, 18, Math.PI * 0.25 + bob, cols.core, 0.96, MAT_PLAIN, 1.25, SHAPE_RECT, 0.12);
  }

  private drawPedestal(tgt: ExtendedTarget, x: number, y: number, used: boolean, stufe: Stufe, time: number): void {
    const biome = BIOMES[stufe];
    const cx = x + tgt.width * 0.5;
    const cy = y + tgt.height * 0.5;
    const prog = tgt.chargeProgress;

    this.pushQuad(cx, cy, tgt.width + 4, tgt.height + 2, 0, [0.12, 0.12, 0.14], 1, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.56);
    this.pushQuad(cx, cy - 1, tgt.width - 4, tgt.height - 4, 0, used ? biome.crate.usedBody : [0.36, 0.38, 0.44], 1, MAT_STONE, used ? 0 : 0.14, SHAPE_ROUND_RECT, 0.4);

    if (!used) {
      const glow = 0.65 + Math.sin(time * 4 + tgt.index) * 0.2 + prog * 0.8;
      this.pushQuad(cx, y - 1.5, tgt.width * (0.28 + prog * 0.68), 4.5, 0, prog > 0.1 ? [0.42, 1.0, 0.62] : biome.crate.glow, 0.94, MAT_PLAIN, 1.15 * glow, SHAPE_ROUND_RECT, 0.18);
      // Floating seal glyph hovering gently over the slab
      this.pushQuad(cx, y - 12 + Math.sin(time * 3 + tgt.index) * 2.5, 16, 16, Math.PI * 0.25, biome.crate.glow, 0.62 + prog * 0.38, MAT_PLAIN, 1.05, SHAPE_RING, 0.2);
    }
  }

  private drawWordStone(tgt: ExtendedTarget, x: number, y: number, solved: boolean, stufe: Stufe, time: number): void {
    const biome = BIOMES[stufe];
    const cx = x + tgt.width * 0.5;
    const cy = y + tgt.height * 0.5;
    const shakeX = tgt.shakeTimer > 0 ? Math.sin(tgt.shakeTimer * 45) * 4 : 0;
    const alpha = solved ? 0.28 : 1;

    this.pushQuad(cx + shakeX, BODEN + 2, 28, 5, 0, [0, 0, 0], solved ? 0.14 : 0.34, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);
    // Stone rune tablet
    this.pushQuad(cx + shakeX, cy, tgt.width + 2, tgt.height + 2, 0, [0.1, 0.11, 0.14], alpha, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.55);
    this.pushQuad(cx + shakeX, cy, tgt.width - 4, tgt.height - 4, 0, solved ? [0.24, 0.56, 0.34] : biome.crate.body, alpha, MAT_STONE, solved ? 0.45 : 0.22, SHAPE_ROUND_RECT, 0.38);
    this.pushQuad(cx + shakeX, cy, tgt.width - 10, tgt.height - 10, 0, solved ? [0.5, 0.96, 0.64] : biome.crate.glow, alpha * 0.72, MAT_PLAIN, solved ? 0.9 : 0.85 + Math.sin(time * 3.5 + tgt.index) * 0.2, SHAPE_RING, 0.2);
  }

  private drawEnemy(en: BiomeEnemy, stufe: Stufe, time: number): void {
    if (!en.alive && en.deathTimer > 0.35) return;
    const vanish = en.alive ? 1 : Math.max(0, 1 - en.deathTimer / 0.35);
    const scaleY = en.alive ? 1 : 0.35 + 0.65 * vanish;
    const cx = en.x + en.width * 0.5;
    const cy = en.y + en.height * 0.5;
    const f = en.facing;
    const step = Math.sin(time * 13 + en.id * 2) * 3.5;

    // Grounded contact shadow on BODEN
    this.pushQuad(cx, BODEN + 2, en.width * 1.05 * vanish, 6, 0, [0, 0, 0], (en.flying ? 0.26 : 0.48) * vanish, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);

    // Threat telegraph halo when approaching dragon
    if (en.alive && en.telegraphTimer > 0.25) {
      this.pushQuad(cx, cy, en.width + 14, en.height + 14, time * 2.5, [1.0, 0.34, 0.22], en.telegraphTimer * 0.48, MAT_PLAIN, 1.15, SHAPE_RING, 0.2);
    }

    const flash = en.hitFlash;
    const tint = (c: RGB): RGB => [
      c[0] + (1 - c[0]) * flash,
      c[1] + (1 - c[1]) * flash,
      c[2] + (1 - c[2]) * flash,
    ];

    if (en.kind === 'moss_beetle') {
      // Articulated 6-leg forest armored beetle
      for (let i = -1; i <= 1; i++) {
        this.pushQuad(cx + i * 9 + step * (i % 2 === 0 ? 1 : -1), en.y + en.height - 2, 5, 6, i * 0.2, tint([0.14, 0.24, 0.12]), vanish, MAT_PLAIN, 0, SHAPE_ROUND_RECT, 0.6);
      }
      this.pushQuad(cx, cy + 2, en.width + 2, en.height * 0.72 * scaleY, 0, [0.08, 0.1, 0.06], vanish, MAT_STONE, 0, SHAPE_ELLIPSE, 0.8);
      this.pushQuad(cx, cy + 1, en.width - 2, en.height * 0.66 * scaleY, 0, tint([0.22, 0.56, 0.28]), vanish, MAT_SCALE, 0.1, SHAPE_ELLIPSE, 0.38);
      this.pushQuad(cx - f * 3, cy - 2, 16, 8 * scaleY, -f * 0.12, tint([0.36, 0.66, 0.26]), vanish, MAT_STONE, 0.08, SHAPE_ELLIPSE, 0.65);
      // Horn & glowing amber eye
      this.pushQuad(cx + f * 15, cy + 2, 8, 4, -f * 0.35, tint([0.84, 0.66, 0.28]), vanish, MAT_WOOD, 0.25, SHAPE_ROUND_RECT, 0.35);
      this.pushQuad(cx + f * 9, cy - 1, 3.6, 3.6, 0, [1.0, 0.82, 0.24], vanish, MAT_PLAIN, 1.3, SHAPE_ELLIPSE, 0.1);
    } else if (en.kind === 'forest_wisp' || en.kind === 'storm_orb') {
      const col: RGB = en.kind === 'storm_orb' ? [0.36, 0.76, 1.0] : [0.48, 0.96, 0.62];
      const core: RGB = en.kind === 'storm_orb' ? [0.95, 0.95, 1.0] : [0.95, 1.0, 0.76];
      for (let i = 0; i < 3; i++) {
        const a = time * 4.2 + (i * Math.PI * 2) / 3 + en.id;
        this.pushQuad(cx + Math.cos(a) * 14, cy + Math.sin(a) * 11, 7, 7, a, tint(col), vanish * 0.9, MAT_SCALE, 0.95, SHAPE_RECT, 0.25);
      }
      this.pushQuad(cx, cy, 20 * vanish, 20 * scaleY, 0, tint(col), vanish * 0.85, MAT_PLAIN, 1.15, SHAPE_ELLIPSE, 0.2);
      this.pushQuad(cx, cy, 10 * vanish, 10 * scaleY, 0, tint(core), vanish, MAT_PLAIN, 1.45, SHAPE_ELLIPSE, 0.1);
    } else if (en.kind === 'ice_crab') {
      for (let i = -1; i <= 1; i++) {
        this.pushQuad(cx + i * 10 - step * (i % 2 === 0 ? 1 : -1), en.y + en.height - 2, 5.5, 8, -i * 0.35, tint([0.38, 0.68, 0.9]), vanish, MAT_SCALE, 0.2, SHAPE_ROUND_RECT, 0.25);
      }
      this.pushQuad(cx, cy + 2, en.width, en.height * 0.68 * scaleY, 0, [0.1, 0.16, 0.26], vanish, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.5);
      this.pushQuad(cx, cy + 1, en.width - 4, en.height * 0.6 * scaleY, 0, tint([0.62, 0.88, 1.0]), vanish, MAT_SCALE, 0.22, SHAPE_ROUND_RECT, 0.18);
      // Dorsal ice spikes + sapphire eye
      this.pushQuad(cx - 5, cy - 8, 6, 10 * scaleY, -0.25, tint([0.85, 0.97, 1.0]), vanish, MAT_SCALE, 0.45, SHAPE_RECT, 0.15);
      this.pushQuad(cx + 5, cy - 9, 6, 11 * scaleY, 0.25, tint([0.85, 0.97, 1.0]), vanish, MAT_SCALE, 0.45, SHAPE_RECT, 0.15);
      this.pushQuad(cx + f * 8, cy + 1, 4, 4, 0, [0.22, 0.94, 1.0], vanish, MAT_PLAIN, 1.4, SHAPE_ELLIPSE, 0.08);
    } else if (en.kind === 'snow_falcon' || en.kind === 'cinder_bat') {
      const flap = Math.sin(time * 16 + en.id) * 0.65;
      const bodyCol: RGB = en.kind === 'snow_falcon' ? [0.84, 0.92, 0.98] : [0.22, 0.16, 0.18];
      const wingCol: RGB = en.kind === 'snow_falcon' ? [0.48, 0.78, 0.96] : [0.46, 0.16, 0.12];
      const eyeCol: RGB = en.kind === 'snow_falcon' ? [0.24, 0.9, 1.0] : [1.0, 0.44, 0.12];
      // Flapping wings
      this.pushQuad(cx - 10, cy - 3 + flap * 6, 18, 7, -0.45 + flap, tint(wingCol), vanish, MAT_FEATHER, 0.14, SHAPE_ELLIPSE, 0.42);
      this.pushQuad(cx + 10, cy - 3 + flap * 6, 18, 7, 0.45 - flap, tint(wingCol), vanish, MAT_FEATHER, 0.14, SHAPE_ELLIPSE, 0.42);
      // Body & eyes
      this.pushQuad(cx, cy, 18, 14 * scaleY, 0, tint(bodyCol), vanish, MAT_FEATHER, 0.12, SHAPE_ELLIPSE, 0.36);
      this.pushQuad(cx + f * 7, cy - 1, 3.6, 3.6, 0, eyeCol, vanish, MAT_PLAIN, 1.4, SHAPE_ELLIPSE, 0.08);
    } else if (en.kind === 'wind_sentinel') {
      const spin = time * 2.6 + en.id;
      this.pushQuad(cx, cy, 30, 30 * scaleY, spin, tint([0.78, 0.64, 0.34]), vanish, MAT_SCALE, 0.25, SHAPE_RING, 0.24);
      this.pushQuad(cx, cy, 20, 20 * scaleY, 0, tint([0.28, 0.36, 0.46]), vanish, MAT_STONE, 0.1, SHAPE_ELLIPSE, 0.42);
      this.pushQuad(cx + f * 3, cy, 7, 7, 0, [0.36, 0.96, 1.0], vanish, MAT_PLAIN, 1.45, SHAPE_ELLIPSE, 0.1);
    } else {
      // `magma_brute`: heavy volcanic boulder torso with molten fissure glow
      this.pushQuad(cx - 6 + step, en.y + en.height - 3, 9, 7, 0, tint([0.16, 0.12, 0.12]), vanish, MAT_STONE, 0.1, SHAPE_ROUND_RECT, 0.65);
      this.pushQuad(cx + 6 - step, en.y + en.height - 3, 9, 7, 0, tint([0.16, 0.12, 0.12]), vanish, MAT_STONE, 0.1, SHAPE_ROUND_RECT, 0.65);
      this.pushQuad(cx, cy, en.width + 2, en.height * 0.85 * scaleY, 0, [0.1, 0.07, 0.07], vanish, MAT_STONE, 0, SHAPE_ROUND_RECT, 0.72);
      this.pushQuad(cx, cy, en.width - 3, en.height * 0.78 * scaleY, 0, tint([0.26, 0.19, 0.18]), vanish, MAT_STONE, 0.12, SHAPE_ROUND_RECT, 0.56);
      this.pushQuad(cx, cy + 1, en.width * 0.55, 4 * scaleY, 0.15, [1.0, 0.44, 0.1], vanish, MAT_PLAIN, 1.35, SHAPE_ROUND_RECT, 0.2);
      this.pushQuad(cx + f * 8, cy - 4, 4, 3.5, 0, [1.0, 0.78, 0.24], vanish, MAT_PLAIN, 1.45, SHAPE_ELLIPSE, 0.08);
    }
    void stufe;
  }

  private drawProjectile(proj: BreathProjectile): void {
    const pulse = 1 + Math.sin(proj.age * 38) * 0.14;
    const ang = Math.atan2(proj.vy, proj.vx);
    // Elongated elemental trail comet
    this.pushQuad(proj.x - proj.vx * 0.018, proj.y - proj.vy * 0.018, 22, 11 * pulse, ang, proj.color, 0.72, MAT_PLAIN, 1.35, SHAPE_ELLIPSE, 0.2);
    this.pushQuad(proj.x, proj.y, 16 * pulse, 16 * pulse, ang, proj.color, 0.92, MAT_PLAIN, 1.45, SHAPE_ELLIPSE, 0.15);
    this.pushQuad(proj.x + proj.vx * 0.005, proj.y + proj.vy * 0.005, 8.5, 8.5, 0, proj.coreColor, 1, MAT_PLAIN, 1.75, SHAPE_ELLIPSE, 0.08);
  }

  private drawDragonMesh(
    texSet: DragonTexSet,
    rootX: number,
    rootY: number,
    facing: 1 | -1,
    pose: DragonPose,
    dragon: DragonProfile,
    viewWidth: number,
    camX: number,
    camY: number,
    keyDir: RGB,
    keyColor: RGB,
    time: number,
    alpha: number,
    isGhost: boolean,
    posRad: Float32Array,
    colInt: Float32Array,
    lightCount: number,
  ): void {
    const gl = this.gl;
    // Disable any extra vertex attribute arrays left enabled by spriteProg
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(this.dragonProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dragonGridBuf);
    const loc = this.aLoc(this.dragonProg, 'aGrid');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texSet.albedo);
    gl.uniform1i(this.uLoc(this.dragonProg, 'uAlbedo'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texSet.normal);
    gl.uniform1i(this.uLoc(this.dragonProg, 'uNormal'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, texSet.rough);
    gl.uniform1i(this.uLoc(this.dragonProg, 'uRough'), 2);

    const h = DRAGON_DRAW_HEIGHT;
    const w = h * texSet.aspect;
    const speedRatio = Math.min(1, Math.abs(pose.velocity.x) / 220);

    gl.uniform2f(this.uLoc(this.dragonProg, 'uViewSize'), viewWidth, HOEHE);
    gl.uniform2f(this.uLoc(this.dragonProg, 'uCamera'), camX, camY);
    gl.uniform2f(this.uLoc(this.dragonProg, 'uRoot'), rootX, rootY);
    gl.uniform2f(this.uLoc(this.dragonProg, 'uSize'), w, h);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uFacing'), facing);
    gl.uniform2f(this.uLoc(this.dragonProg, 'uSquash'), pose.squashX, pose.squashY);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uLean'), pose.torsoLean);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uBreath'), pose.breath);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uGaitPhase'), pose.gaitPhase);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uSpeed'), speedRatio);
    gl.uniform1f(
      this.uLoc(this.dragonProg, 'uVelY'),
      Math.max(-1, Math.min(1, pose.velocity.y / 480)),
    );
    gl.uniform1f(this.uLoc(this.dragonProg, 'uWingFlap'), pose.wingFlap + Math.sin(time * 4.4) * 0.18);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uHeadAngle'), pose.headAngle);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uAirborne'), pose.onGround ? 0 : 1);

    gl.uniform1f(this.uLoc(this.dragonProg, 'uAlpha'), alpha);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uIsGhost'), isGhost ? 1 : 0);
    gl.uniform3fv(this.uLoc(this.dragonProg, 'uGlow'), dragon.glow);
    gl.uniform3fv(this.uLoc(this.dragonProg, 'uRimColor'), BIOMES[dragon.stufe].rimColor);
    gl.uniform3fv(this.uLoc(this.dragonProg, 'uKeyDir'), keyDir);
    gl.uniform3fv(this.uLoc(this.dragonProg, 'uKeyColor'), keyColor);
    gl.uniform1f(this.uLoc(this.dragonProg, 'uDashActive'), pose.dashActive ? 1 : 0);
    gl.uniform1i(this.uLoc(this.dragonProg, 'uLightCount'), lightCount);
    gl.uniform4fv(this.uLoc(this.dragonProg, 'uLightPosRad'), posRad);
    gl.uniform4fv(this.uLoc(this.dragonProg, 'uLightColInt'), colInt);

    gl.drawArrays(gl.TRIANGLES, 0, this.dragonGridVerts);
  }

  // --- Full Multi-Pass Render ---

  public render(state: RenderFrameState, canvasW: number, canvasH: number): void {
    const gl = this.gl;
    this.ensureFBOs(canvasW, canvasH);
    const {
      station,
      pose,
      cameraX,
      viewWidth,
      time,
      worldTime,
      dragon,
      used,
      boxBounce,
      duckSquish,
      particles,
      afterimages,
      lights,
      aimWorld,
      shakeX,
      shakeY,
      chroma,
      dashBlur,
      hurtFlash,
      blinkHidden,
    } = state;

    const camX = cameraX + shakeX;
    const camY = shakeY;

    const biome = BIOMES[dragon.stufe];
    const keyAngle = 0.62 + Math.sin(time * 0.14) * 0.1;
    const keyDir: RGB = [Math.cos(keyAngle), Math.sin(keyAngle), 0.72];
    const keyColor: RGB = biome.keyColor;

    // Pack dynamic lights ONCE so the GLSL ground shader, air haze, crates, lanterns & dragon share EXACT lighting!
    const packedLights: DynamicLight[] = [
      {
        x: pose.rootX + pose.facing * 22,
        y: pose.rootY - 46,
        color: dragon.glow,
        radius: 175,
        intensity: pose.dashActive ? 1.55 : 0.78,
      },
    ];
    if (aimWorld) {
      packedLights.push({
        x: aimWorld.x,
        y: aimWorld.y,
        color: biome.sunColor,
        radius: 145,
        intensity: 0.65,
      });
    }
    for (const wl of getBiomeWorldLights(dragon.stufe, camX, viewWidth, time)) {
      if (packedLights.length < MAX_LIGHTS - 3) packedLights.push(wl);
    }
    for (const z of station.ziele) {
      if (z.art === 'kiste' && !used.has(z.index) && packedLights.length < MAX_LIGHTS - 3) {
        packedLights.push({
          x: z.x + KISTE.breite * 0.5,
          y: z.y + KISTE.hoehe * 0.5,
          color: biome.crate.glow,
          radius: 138,
          intensity: 0.85 + Math.sin(time * 3.8 + z.index) * 0.14,
        });
      }
    }
    if (state.encounter) {
      for (const proj of state.encounter.projectiles) {
        if (packedLights.length < MAX_LIGHTS - 1) {
          packedLights.push({
            x: proj.x,
            y: proj.y,
            color: proj.color,
            radius: 145,
            intensity: 1.55,
          });
        }
      }
      for (const tgt of state.encounter.targets) {
        if (tgt.targetKind !== 'kiste' && tgt.targetKind !== 'ente' && !used.has(tgt.index) && !tgt.wordSolved && packedLights.length < MAX_LIGHTS - 1) {
          const pos = targetWorldPos(tgt, worldTime);
          packedLights.push({
            x: pos.x + tgt.width * 0.5,
            y: pos.y + tgt.height * 0.5,
            color: dragon.glow,
            radius: 120,
            intensity: 0.72,
          });
        }
      }
    }
    for (const l of lights) {
      if (packedLights.length < MAX_LIGHTS) packedLights.push(l);
    }

    this.ensureDragonTexture(dragon.stufe);

    const posRad = this.posRadBuf;
    const colInt = this.colIntBuf;
    posRad.fill(0);
    colInt.fill(0);
    for (let i = 0; i < packedLights.length; i++) {
      const l = packedLights[i]!;
      posRad[i * 4] = l.x;
      posRad[i * 4 + 1] = l.y;
      posRad[i * 4 + 2] = l.radius;
      posRad[i * 4 + 3] = 1;
      colInt[i * 4] = l.color[0];
      colInt[i * 4 + 1] = l.color[1];
      colInt[i * 4 + 2] = l.color[2];
      colInt[i * 4 + 3] = l.intensity;
    }

    // --- PASS 1: Render lit scene into sceneFBO ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFBO!.fb);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(biome.skyZenith[0], biome.skyZenith[1], biome.skyZenith[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // 1a. REAL Full-Screen GLSL Mapped World & PBR Ground Shader
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(this.skyProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadBuf);
    const skyPosLoc = this.aLoc(this.skyProg, 'aPos');
    gl.enableVertexAttribArray(skyPosLoc);
    gl.vertexAttribPointer(skyPosLoc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(this.uLoc(this.skyProg, 'uTime'), time);
    gl.uniform1f(this.uLoc(this.skyProg, 'uCameraX'), camX);
    gl.uniform2f(this.uLoc(this.skyProg, 'uViewSize'), viewWidth, HOEHE);
    gl.uniform1f(this.uLoc(this.skyProg, 'uFloorY'), BODEN);
    gl.uniform1f(this.uLoc(this.skyProg, 'uWorldH'), HOEHE);
    gl.uniform1i(this.uLoc(this.skyProg, 'uBiome'), biome.id);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uSkyZenith'), biome.skyZenith);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uSkyHorizon'), biome.skyHorizon);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uFog'), biome.fogColor);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uSunColor'), biome.sunColor);
    gl.uniform2f(this.uLoc(this.skyProg, 'uSunPos'), biome.sunDir[0], biome.sunDir[1]);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uKeyColor'), biome.keyColor);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uAmbient'), biome.ambientLight);
    gl.uniform3fv(this.uLoc(this.skyProg, 'uHemiGround'), biome.hemiGround);
    gl.uniform1i(this.uLoc(this.skyProg, 'uLightCount'), packedLights.length);
    gl.uniform4fv(this.uLoc(this.skyProg, 'uLightPosRad'), posRad);
    gl.uniform4fv(this.uLoc(this.skyProg, 'uLightColInt'), colInt);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 1b. World PBR fixtures (iron lanterns, forged braziers), platforms, shadows, crates, ducks & new enemies/targets
    this.vertCount = 0;

    renderWorldFixtures(
      dragon.stufe,
      (cx, cy, w, h, rot, col, a, mat, em, shape, rough) =>
        this.pushQuad(cx, cy, w, h, rot, col, a, mat, em, shape, rough),
      camX,
      viewWidth,
      time,
    );

    if (state.encounter) {
      for (const p of state.encounter.platforms) {
        this.drawPlatform(p, platformX(p, worldTime), time);
      }
      for (const wv of state.encounter.slamWaves) {
        const k = 1 - wv.age / wv.life;
        const rad = 24 + wv.age * 240;
        this.pushQuad(wv.x, wv.y - 2, rad, 14, 0, wv.color, k * 0.85, MAT_PLAIN, 1.35, SHAPE_RING, 0.2);
      }
    }

    // Soft ground contact shadow under dragon
    this.pushQuad(
      pose.rootX,
      BODEN + 2,
      54 * (pose.onGround ? 1 : Math.max(0.45, 1 - (BODEN - pose.rootY) / 170)),
      10,
      0,
      [0, 0, 0],
      pose.onGround ? 0.52 : 0.24,
      MAT_PLAIN,
      0,
      SHAPE_ELLIPSE,
      1.0,
    );

    // Subtle Verlet elemental energy ribbon trailing behind the dragon!
    const sNodes = pose.scarf.nodes;
    for (let i = 0; i < sNodes.length - 1; i++) {
      const a = sNodes[i]!;
      const b = sNodes[i + 1]!;
      const fade = 1 - i / sNodes.length;
      this.pushSegment(a.x, a.y - 6, b.x, b.y - 6, 4.2 * fade + 1.2, dragon.glow, fade * (pose.dashActive ? 0.75 : 0.36), MAT_PLAIN, 0.9, 0.2);
    }

    // Boxes, ducks & new expanded targets
    const boxBuf = this.boxUniformBuf;
    let boxCount = 0;
    const drawTargetList: readonly (ExtendedTarget | typeof station.ziele[number])[] =
      state.encounter ? state.encounter.targets : station.ziele;

    for (const z of drawTargetList) {
      const kind = 'targetKind' in z ? z.targetKind : z.art;
      if (kind === 'kiste') {
        const bAge = boxBounce.get(z.index);
        const lift = bAge !== undefined && bAge < 0.28 ? -11 * Math.sin((bAge / 0.28) * Math.PI) : 0;
        const bx = z.x;
        const by = z.y + lift;
        this.drawBox(bx, by, used.has(z.index), time, dragon.stufe);
        if (boxCount < MAX_BOXES) {
          boxBuf[boxCount * 4] = bx;
          boxBuf[boxCount * 4 + 1] = by;
          boxBuf[boxCount * 4 + 2] = KISTE.breite;
          boxBuf[boxCount * 4 + 3] = KISTE.hoehe;
          boxCount++;
        }
      } else if (kind === 'ente') {
        const sqAge = duckSquish.get(z.index);
        if (sqAge !== undefined) {
          if (sqAge > 0.6) continue;
          this.drawDuck(entenX(z, worldTime), z.y, 1, time, Math.max(0.22, 1 - sqAge / 0.6), 1 - sqAge / 0.6, dragon.stufe);
          continue;
        }
        if (used.has(z.index)) continue;
        const dx = entenX(z, worldTime);
        this.pushQuad(dx + ENTE.breite * 0.5, BODEN + 2, 28, 7, 0, [0, 0, 0], 0.42, MAT_PLAIN, 0, SHAPE_ELLIPSE, 1.0);
        this.drawDuck(dx, z.y, entenBlick(z, worldTime), worldTime, 1, 1, dragon.stufe);
      } else if ('targetKind' in z) {
        const pos = targetWorldPos(z, worldTime);
        const isUsed = used.has(z.index);
        if (kind === 'rune_target') {
          this.drawRuneTarget(z, pos.x, pos.y, isUsed, dragon.stufe, time);
        } else if (kind === 'dash_crystal') {
          this.drawDashCrystal(z, pos.x, pos.y, isUsed, dragon.stufe, time);
        } else if (kind === 'pedestal') {
          this.drawPedestal(z, pos.x, pos.y, isUsed, dragon.stufe, time);
        } else if (kind === 'word_stone') {
          this.drawWordStone(z, pos.x, pos.y, z.wordSolved, dragon.stufe, time);
        }
      }
    }

    if (state.encounter) {
      for (const en of state.encounter.enemies) {
        this.drawEnemy(en, dragon.stufe, worldTime);
      }
      for (const proj of state.encounter.projectiles) {
        this.drawProjectile(proj);
      }
    }

    for (let i = boxCount; i < MAX_BOXES; i++) {
      boxBuf[i * 4] = -9999;
      boxBuf[i * 4 + 1] = -9999;
      boxBuf[i * 4 + 2] = 1;
      boxBuf[i * 4 + 3] = 1;
    }

    // Flush world layer before drawing the dragon artwork mesh
    const flushWorld = () => {
      if (this.vertCount === 0) return;
      for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
      gl.useProgram(this.spriteProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.batchBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.batchData.subarray(0, this.vertCount * FLOATS_PER_VERT));

      const stride = FLOATS_PER_VERT * 4;
      const bindAttr = (name: string, size: number, offsetFloats: number) => {
        const loc = this.aLoc(this.spriteProg, name);
        if (loc >= 0) {
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offsetFloats * 4);
        }
      };
      bindAttr('aPos', 2, 0);
      bindAttr('aUv', 2, 2);
      bindAttr('aColor', 4, 4);
      bindAttr('aMat', 1, 8);
      bindAttr('aEmissive', 1, 9);
      bindAttr('aShape', 1, 10);
      bindAttr('aRough', 1, 11);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
      gl.uniform1i(this.uLoc(this.spriteProg, 'uNormalAtlas'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.roughTex);
      gl.uniform1i(this.uLoc(this.spriteProg, 'uRoughAtlas'), 1);

      gl.uniform2f(this.uLoc(this.spriteProg, 'uViewSize'), viewWidth, HOEHE);
      gl.uniform2f(this.uLoc(this.spriteProg, 'uCamera'), camX, camY);
      gl.uniform1f(this.uLoc(this.spriteProg, 'uFloorY'), BODEN);
      gl.uniform3fv(this.uLoc(this.spriteProg, 'uAmbient'), biome.ambientLight);
      gl.uniform3fv(this.uLoc(this.spriteProg, 'uKeyDir'), keyDir);
      gl.uniform3fv(this.uLoc(this.spriteProg, 'uKeyColor'), keyColor);
      gl.uniform1i(this.uLoc(this.spriteProg, 'uLightCount'), packedLights.length);
      gl.uniform4fv(this.uLoc(this.spriteProg, 'uLightPosRad'), posRad);
      gl.uniform4fv(this.uLoc(this.spriteProg, 'uLightColInt'), colInt);
      gl.uniform1i(this.uLoc(this.spriteProg, 'uBoxCount'), boxCount);
      gl.uniform4fv(this.uLoc(this.spriteProg, 'uBoxes'), boxBuf);

      gl.drawArrays(gl.TRIANGLES, 0, this.vertCount);
      this.vertCount = 0;
    };

    flushWorld();

    // 1c. Draw the EXACT dragon artwork PNG with subdivided PBR & animation shader!
    const texSet = this.dragonTextures[dragon.stufe];
    if (texSet) {
      for (const ghost of afterimages) {
        this.drawDragonMesh(
          texSet,
          ghost.x,
          ghost.y,
          ghost.facing,
          pose,
          dragon,
          viewWidth,
          camX,
          camY,
          keyDir,
          keyColor,
          time,
          ghost.alpha * 0.52,
          true,
          posRad,
          colInt,
          packedLights.length,
        );
      }

      if (!blinkHidden) {
        this.drawDragonMesh(
          texSet,
          pose.rootX,
          pose.rootY,
          pose.facing,
          pose,
          dragon,
          viewWidth,
          camX,
          camY,
          keyDir,
          keyColor,
          time,
          1.0,
          false,
          posRad,
          colInt,
          packedLights.length,
        );
      }
    }

    // 1d. Draw particles & dash energy ring ON TOP of dragon
    if (pose.dashActive && !blinkHidden) {
      this.pushQuad(pose.rootX, pose.rootY - DRAGON_DRAW_HEIGHT * 0.45, 76, 86, pose.torsoLean, dragon.glow, 0.34, MAT_PLAIN, 1.15, SHAPE_RING, 0.15);
    }
    for (const p of particles) {
      const tLeft = 1 - p.age / p.life;
      const alpha = Math.max(0, Math.min(1, tLeft * 1.35));
      const phase = p.phase ?? 0;
      if (p.kind === 'ring') {
        this.pushQuad(p.x, p.y, p.size * (1 + p.age * 4.5), p.size * (1 + p.age * 4.5), 0, p.color, alpha * 0.85, MAT_PLAIN, p.emissive, SHAPE_RING, 0.2);
      } else if (p.kind === 'coin') {
        const spin = Math.max(0.2, Math.abs(Math.cos(p.age * 14)));
        this.pushQuad(p.x, p.y, p.size * spin, p.size, 0, p.color, alpha, MAT_WOOD, p.emissive, SHAPE_ELLIPSE, 0.12);
      } else if (p.kind === 'dust') {
        this.pushQuad(p.x, p.y, p.size * (1 + p.age * 2.1), p.size * 0.65 * (1 + p.age), 0, p.color, alpha * 0.55, MAT_PLAIN, 0, SHAPE_ELLIPSE, 0.96);
      } else if (p.kind === 'rocket') {
        const ang = Math.atan2(p.vy, p.vx) + Math.PI * 0.5;
        this.pushQuad(p.x, p.y, p.size * 0.55, p.size * 3.0, ang, p.color, alpha * 0.95, MAT_PLAIN, p.emissive * 1.25, SHAPE_ELLIPSE, 0.15);
        this.pushQuad(p.x, p.y, p.size * 0.85, p.size * 0.85, 0, [1, 0.98, 0.9], alpha, MAT_PLAIN, p.emissive * 1.5, SHAPE_ELLIPSE, 0.1);
      } else if (p.kind === 'twinkle') {
        const flicker = 0.62 + 0.38 * Math.sin(p.age * 26 + phase);
        const s = p.size * (0.75 + 0.45 * flicker) * (0.65 + 0.35 * tLeft);
        this.pushQuad(p.x, p.y, s * 2.15, s * 0.42, 0, p.color, alpha * flicker, MAT_PLAIN, p.emissive * 1.15, SHAPE_ELLIPSE, 0.15);
        this.pushQuad(p.x, p.y, s * 0.42, s * 2.15, 0, p.color, alpha * flicker, MAT_PLAIN, p.emissive * 1.15, SHAPE_ELLIPSE, 0.15);
        this.pushQuad(p.x, p.y, s * 0.72, s * 0.72, 0, [1, 0.99, 0.92], alpha * flicker, MAT_PLAIN, p.emissive * 1.35, SHAPE_ELLIPSE, 0.1);
      } else if (p.kind === 'ribbon') {
        const spin = Math.max(0.22, Math.abs(Math.cos(p.age * 11 + phase)));
        const rot = Math.sin(p.age * 3.5 + phase) * 0.75 + p.age * 2.4;
        this.pushQuad(p.x, p.y, p.size * 1.55, p.size * 0.62 * spin, rot, p.color, alpha * 0.92, MAT_SCALE, p.emissive, SHAPE_ROUND_RECT, 0.18);
      } else {
        this.pushQuad(p.x, p.y, p.size, p.size, p.age * 3, p.color, alpha, MAT_PLAIN, p.emissive, SHAPE_ELLIPSE, 0.3);
      }
    }
    flushWorld();

    // --- PASS 2: Bright-Pass & Separable Gaussian Bloom ---
    const b1 = this.bloomFBO1!;
    const b2 = this.bloomFBO2!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadBuf);

    gl.bindFramebuffer(gl.FRAMEBUFFER, b1.fb);
    gl.viewport(0, 0, b1.w, b1.h);
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(this.brightProg);
    const bpLoc = this.aLoc(this.brightProg, 'aPos');
    gl.enableVertexAttribArray(bpLoc);
    gl.vertexAttribPointer(bpLoc, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFBO!.tex);
    gl.uniform1i(this.uLoc(this.brightProg, 'uTex'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.bindFramebuffer(gl.FRAMEBUFFER, b2.fb);
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(this.blurProg);
    const blLoc = this.aLoc(this.blurProg, 'aPos');
    gl.enableVertexAttribArray(blLoc);
    gl.vertexAttribPointer(blLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, b1.tex);
    gl.uniform1i(this.uLoc(this.blurProg, 'uTex'), 0);
    gl.uniform2f(this.uLoc(this.blurProg, 'uDir'), 1 / b1.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.bindFramebuffer(gl.FRAMEBUFFER, b1.fb);
    gl.bindTexture(gl.TEXTURE_2D, b2.tex);
    gl.uniform2f(this.uLoc(this.blurProg, 'uDir'), 0, 1 / b1.h);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // --- PASS 3: Final Composite (Bloom + Chromatic Aberration + ACES + Vignette) ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(this.compProg);
    const cpLoc = this.aLoc(this.compProg, 'aPos');
    gl.enableVertexAttribArray(cpLoc);
    gl.vertexAttribPointer(cpLoc, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFBO!.tex);
    gl.uniform1i(this.uLoc(this.compProg, 'uScene'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, b1.tex);
    gl.uniform1i(this.uLoc(this.compProg, 'uBloom'), 1);
    gl.uniform1f(this.uLoc(this.compProg, 'uChroma'), chroma);
    gl.uniform1f(this.uLoc(this.compProg, 'uDashBlur'), dashBlur);
    gl.uniform1f(this.uLoc(this.compProg, 'uHurtFlash'), hurtFlash);
    gl.uniform1f(this.uLoc(this.compProg, 'uTime'), time);
    gl.uniform1f(this.uLoc(this.compProg, 'uExposure'), biome.exposure);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
