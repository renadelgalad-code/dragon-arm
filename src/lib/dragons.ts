import type { Stufe } from '@pruefung/core';
import dragonA1Img from '../assets/dragons/dragon-a1.png';
import dragonA2Img from '../assets/dragons/dragon-a2.png';
import dragonB1Img from '../assets/dragons/dragon-b1.png';
import dragonB2Img from '../assets/dragons/dragon-b2.png';

export type RGB = readonly [number, number, number];

export interface DragonProfile {
  stufe: Stufe;
  name: string;
  title: string;
  portrait: string;
  /** RGB 0..1 */
  scale: RGB;
  scaleDark: RGB;
  belly: RGB;
  horn: RGB;
  wingMembrane: RGB;
  wingBone: RGB;
  hoodie: RGB;
  hoodieTrim: RGB;
  shirt: RGB;
  pants: RGB;
  shoe: RGB;
  shoeSole: RGB;
  eye: RGB;
  glow: RGB;
  glowHex: string;
  /** Sky & atmosphere palette */
  skyTop: RGB;
  skyBottom: RGB;
  fog: RGB;
  /** Unique character flavor */
  accessory: 'shorts' | 'cuffs' | 'backpack' | 'chain';
  fierceBrows: boolean;
  /** Footstep audio pitch multiplier */
  stepPitch: number;
  /** Ambient drone base frequency (Hz) */
  droneHz: number;
}

export const DRAGONS: Record<Stufe, DragonProfile> = {
  A1: {
    stufe: 'A1',
    name: 'Grüner Drache',
    title: 'Einstieg',
    portrait: dragonA1Img,
    scale: [0.44, 0.86, 0.16],
    scaleDark: [0.16, 0.56, 0.08],
    belly: [0.92, 0.94, 0.42],
    horn: [0.91, 0.72, 0.45],
    wingMembrane: [0.68, 0.94, 0.25],
    wingBone: [0.22, 0.68, 0.1],
    hoodie: [0.06, 0.62, 0.24],
    hoodieTrim: [0.96, 0.98, 0.96],
    shirt: [0.95, 0.96, 0.98],
    pants: [0.3, 0.28, 0.17],
    shoe: [0.07, 0.56, 0.25],
    shoeSole: [0.95, 0.95, 0.95],
    eye: [0.1, 0.62, 0.18],
    glow: [0.32, 0.95, 0.42],
    glowHex: '#52f26b',
    skyTop: [0.03, 0.09, 0.07],
    skyBottom: [0.09, 0.21, 0.15],
    fog: [0.08, 0.18, 0.13],
    accessory: 'shorts',
    fierceBrows: false,
    stepPitch: 1.15,
    droneHz: 65.41, // C2
  },
  A2: {
    stufe: 'A2',
    name: 'Weißer Drache',
    title: 'Grundlagen',
    portrait: dragonA2Img,
    scale: [0.95, 0.95, 0.97],
    scaleDark: [0.76, 0.77, 0.82],
    belly: [0.96, 0.92, 0.84],
    horn: [0.92, 0.66, 0.3],
    wingMembrane: [0.95, 0.86, 0.62],
    wingBone: [0.8, 0.78, 0.82],
    hoodie: [0.84, 0.86, 0.9],
    hoodieTrim: [0.98, 0.98, 1.0],
    shirt: [0.98, 0.98, 1.0],
    pants: [0.16, 0.2, 0.28],
    shoe: [0.93, 0.94, 0.97],
    shoeSole: [0.78, 0.8, 0.85],
    eye: [0.58, 0.33, 0.1],
    glow: [0.98, 0.84, 0.56],
    glowHex: '#fad68f',
    skyTop: [0.05, 0.08, 0.14],
    skyBottom: [0.15, 0.2, 0.3],
    fog: [0.13, 0.17, 0.26],
    accessory: 'cuffs',
    fierceBrows: false,
    stepPitch: 1.05,
    droneHz: 73.42, // D2
  },
  B1: {
    stufe: 'B1',
    name: 'Blauer Drache',
    title: 'Mittelstufe',
    portrait: dragonB1Img,
    scale: [0.1, 0.48, 0.96],
    scaleDark: [0.06, 0.24, 0.64],
    belly: [0.92, 0.88, 0.74],
    horn: [0.88, 0.72, 0.46],
    wingMembrane: [0.28, 0.68, 1.0],
    wingBone: [0.06, 0.3, 0.72],
    hoodie: [0.1, 0.2, 0.48],
    hoodieTrim: [0.92, 0.95, 1.0],
    shirt: [0.95, 0.96, 0.99],
    pants: [0.18, 0.2, 0.26],
    shoe: [0.08, 0.3, 0.7],
    shoeSole: [0.96, 0.96, 0.98],
    eye: [0.46, 0.28, 0.1],
    glow: [0.3, 0.72, 1.0],
    glowHex: '#4db8ff',
    skyTop: [0.03, 0.06, 0.15],
    skyBottom: [0.08, 0.16, 0.32],
    fog: [0.07, 0.13, 0.26],
    accessory: 'backpack',
    fierceBrows: false,
    stepPitch: 0.94,
    droneHz: 58.27, // Bb1
  },
  B2: {
    stufe: 'B2',
    name: 'Roter Drache',
    title: 'Fortgeschritten',
    portrait: dragonB2Img,
    scale: [0.92, 0.16, 0.09],
    scaleDark: [0.56, 0.06, 0.04],
    belly: [0.96, 0.68, 0.36],
    horn: [0.9, 0.7, 0.44],
    wingMembrane: [0.95, 0.25, 0.14],
    wingBone: [0.55, 0.05, 0.04],
    hoodie: [0.12, 0.12, 0.14],
    hoodieTrim: [0.85, 0.14, 0.1],
    shirt: [0.16, 0.16, 0.19],
    pants: [0.11, 0.1, 0.12],
    shoe: [0.84, 0.14, 0.1],
    shoeSole: [0.95, 0.93, 0.93],
    eye: [0.55, 0.22, 0.07],
    glow: [1.0, 0.35, 0.18],
    glowHex: '#ff592e',
    skyTop: [0.1, 0.03, 0.04],
    skyBottom: [0.24, 0.07, 0.08],
    fog: [0.19, 0.06, 0.07],
    accessory: 'chain',
    fierceBrows: true,
    stepPitch: 0.85,
    droneHz: 55.0, // A1
  },
};
