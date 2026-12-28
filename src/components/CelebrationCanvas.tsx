import { useEffect, useRef } from 'react';
import type { Stufe } from '@pruefung/core';
import { audioEngine } from '../lib/audioEngine';

interface Props {
  active: boolean;
  stufe: Stufe;
  intensity?: 'normal' | 'grand' | 'ambient';
  playAudio?: boolean;
  className?: string;
}

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fuse: number;
  age: number;
  color: string;
  pattern: 'peony' | 'willow' | 'crackle';
  trail: { x: number; y: number }[];
}

interface Spark {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  age: number;
  life: number;
  size: number;
  color: string;
  twinkle: boolean;
  crackleChild: boolean;
}

interface SilkRibbon {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  phase: number;
  spin: number;
  sway: number;
  age: number;
  life: number;
  color: string;
}

interface FlashHalo {
  x: number;
  y: number;
  radius: number;
  age: number;
  life: number;
  color: string;
}

const PALETTES: Record<Stufe, readonly string[]> = {
  A1: ['#ffe699', '#86efac', '#d9f99d', '#f5c451'],
  A2: ['#f0f9ff', '#93c5fd', '#ddd6fe', '#ffe699'],
  B1: ['#fde68a', '#7dd3fc', '#c7d2fe', '#ffffff'],
  B2: ['#ffdf85', '#fb923c', '#fda4af', '#fef3c7'],
};

export function CelebrationCanvas({
  active,
  stufe,
  intensity = 'normal',
  playAudio = true,
  className = '',
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!active) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = PALETTES[stufe];
    const rockets: Rocket[] = [];
    const sparks: Spark[] = [];
    const ribbons: SilkRibbon[] = [];
    const halos: FlashHalo[] = [];

    let cssW = canvas.clientWidth || 720;
    let cssH = canvas.clientHeight || 420;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      if (!canvas) return;
      cssW = Math.max(200, canvas.clientWidth);
      cssH = Math.max(160, canvas.clientHeight);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const pickColor = () => palette[Math.floor(Math.random() * palette.length)]!;

    const spawnSilkRibbons = (count: number, originX?: number, originY?: number) => {
      for (let i = 0; i < count; i++) {
        const fromBurst = originX !== undefined && originY !== undefined;
        ribbons.push({
          x: fromBurst ? originX + (Math.random() - 0.5) * 34 : cssW * (0.1 + Math.random() * 0.8),
          y: fromBurst ? originY + (Math.random() - 0.5) * 24 : -12 - Math.random() * 40,
          vx: fromBurst ? (Math.random() - 0.5) * 150 : (Math.random() - 0.5) * 28,
          vy: fromBurst ? -80 - Math.random() * 120 : 38 + Math.random() * 48,
          w: 7 + Math.random() * 5,
          h: 3.2 + Math.random() * 2.2,
          phase: Math.random() * Math.PI * 2,
          spin: 4.5 + Math.random() * 5,
          sway: 1.6 + Math.random() * 1.8,
          age: 0,
          life: fromBurst ? 2.4 + Math.random() * 1.2 : 3.8 + Math.random() * 1.6,
          color: pickColor(),
        });
      }
    };

    const launchRocket = (xNorm?: number, patternOverride?: Rocket['pattern']) => {
      const startX = cssW * (xNorm ?? 0.16 + Math.random() * 0.68);
      const startY = cssH + 8;
      const targetY = cssH * (0.16 + Math.random() * 0.28);
      const flight = 0.44 + Math.random() * 0.22;
      const gravity = 240;
      const vy = (targetY - startY - 0.5 * gravity * flight * flight) / flight;
      const patterns: Rocket['pattern'][] = ['peony', 'willow', 'crackle'];
      const pattern = patternOverride ?? patterns[Math.floor(Math.random() * patterns.length)]!;
      rockets.push({
        x: startX,
        y: startY,
        vx: (cssW * 0.5 - startX) * (0.12 + Math.random() * 0.22),
        vy,
        fuse: flight,
        age: 0,
        color: pattern === 'willow' ? '#ffe699' : pickColor(),
        pattern,
        trail: [],
      });
    };

    const burstRocket = (r: Rocket, allowAudio: boolean) => {
      if (allowAudio && playAudio && audioEngine.isEnabled()) {
        audioEngine.playFireworkPop(intensity === 'grand');
      }

      halos.push({
        x: r.x,
        y: r.y,
        radius: r.pattern === 'willow' ? 88 : 74,
        age: 0,
        life: 0.42,
        color: r.color,
      });

      const primaryCount =
        r.pattern === 'willow'
          ? 28
          : intensity === 'grand'
            ? 36
            : intensity === 'ambient'
              ? 20
              : 28;
      const secondaryColor = pickColor();

      for (let i = 0; i < primaryCount; i++) {
        const ang = (Math.PI * 2 * i) / primaryCount + (Math.random() - 0.5) * 0.14;
        const spd =
          r.pattern === 'willow'
            ? 92 + Math.random() * 58
            : 125 + Math.random() * 82;
        sparks.push({
          x: r.x,
          y: r.y,
          px: r.x,
          py: r.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          gravity: r.pattern === 'willow' ? 148 : 88,
          drag: r.pattern === 'willow' ? 2.1 : 2.7,
          age: 0,
          life: r.pattern === 'willow' ? 1.35 + Math.random() * 0.45 : 0.95 + Math.random() * 0.35,
          size: r.pattern === 'willow' ? 2.3 : 2.5,
          color: r.color,
          twinkle: r.pattern === 'crackle' || i % 3 === 0,
          crackleChild: r.pattern === 'crackle' && i % 4 === 0,
        });
      }

      // Inner contrasting chrysanthemum petal ring
      if (r.pattern !== 'willow') {
        const innerCount = intensity === 'ambient' ? 10 : 16;
        for (let i = 0; i < innerCount; i++) {
          const ang = (Math.PI * 2 * i) / innerCount + 0.18;
          const spd = 62 + Math.random() * 34;
          sparks.push({
            x: r.x,
            y: r.y,
            px: r.x,
            py: r.y,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            gravity: 78,
            drag: 2.9,
            age: 0,
            life: 0.72 + Math.random() * 0.25,
            size: 2.0,
            color: secondaryColor,
            twinkle: true,
            crackleChild: false,
          });
        }
      }

      if (intensity !== 'ambient') {
        spawnSilkRibbons(intensity === 'grand' ? 7 : 4, r.x, r.y);
      }
    };

    // Initial celebratory opening salvo
    let elapsed = 0;
    let nextLaunch = intensity === 'ambient' ? 0.6 : 0.08;
    if (intensity === 'grand') {
      launchRocket(0.22, 'peony');
      launchRocket(0.78, 'willow');
      spawnSilkRibbons(14);
    } else if (intensity === 'normal') {
      launchRocket(0.26, 'peony');
      spawnSilkRibbons(8);
    }

    let last = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      elapsed += dt;

      if (elapsed >= nextLaunch) {
        launchRocket();
        if (intensity === 'grand' && elapsed < 2.2) {
          nextLaunch = elapsed + 0.42 + Math.random() * 0.25;
        } else if (intensity === 'normal' && elapsed < 1.8) {
          nextLaunch = elapsed + 0.58 + Math.random() * 0.35;
        } else if (intensity === 'ambient') {
          nextLaunch = elapsed + 2.1 + Math.random() * 1.4;
        } else {
          nextLaunch = elapsed + 1.25 + Math.random() * 0.9;
        }
      }

      // Step rockets
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i]!;
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 7) r.trail.shift();
        r.age += dt;
        r.vy += 240 * dt;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        if (r.age >= r.fuse || r.vy >= -20) {
          burstRocket(r, elapsed < 2.8);
          rockets.splice(i, 1);
        }
      }

      // Step sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        s.px = s.x;
        s.py = s.y;
        s.age += dt;
        const damp = Math.exp(-s.drag * dt);
        s.vx *= damp;
        s.vy = s.vy * damp + s.gravity * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;

        // Refined secondary micro-crackle pops near 68% life
        if (s.crackleChild && s.age >= s.life * 0.68) {
          s.crackleChild = false;
          for (let c = 0; c < 4; c++) {
            const a = (Math.PI * 2 * c) / 4 + Math.random() * 0.7;
            sparks.push({
              x: s.x,
              y: s.y,
              px: s.x,
              py: s.y,
              vx: Math.cos(a) * 44,
              vy: Math.sin(a) * 44,
              gravity: 65,
              drag: 3.4,
              age: 0,
              life: 0.28 + Math.random() * 0.14,
              size: 1.5,
              color: '#fff6d6',
              twinkle: true,
              crackleChild: false,
            });
          }
        }

        if (s.age >= s.life) {
          sparks.splice(i, 1);
        }
      }

      // Step halos
      for (let i = halos.length - 1; i >= 0; i--) {
        const h = halos[i]!;
        h.age += dt;
        if (h.age >= h.life) halos.splice(i, 1);
      }

      // Step ribbons
      for (let i = ribbons.length - 1; i >= 0; i--) {
        const rb = ribbons[i]!;
        rb.age += dt;
        rb.vx = rb.vx * Math.exp(-1.5 * dt) + Math.sin(rb.age * rb.sway + rb.phase) * 24 * dt;
        rb.vy += (72 - rb.vy) * (1 - Math.exp(-1.2 * dt));
        rb.x += rb.vx * dt;
        rb.y += rb.vy * dt;
        if (rb.age >= rb.life || rb.y > cssH + 24) {
          ribbons.splice(i, 1);
        }
      }

      // Draw frame
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const baseOpacity = intensity === 'ambient' ? 0.65 : 1;

      // Additive pass for radiant fireworks & halos
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (const h of halos) {
        const p = h.age / h.life;
        const a = (1 - p) * (1 - p) * 0.34 * baseOpacity;
        const rad = h.radius * (0.35 + p * 0.85);
        const grad = ctx.createRadialGradient(h.x, h.y, 0, h.x, h.y, rad);
        grad.addColorStop(0, h.color);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = a;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(h.x, h.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const r of rockets) {
        if (r.trail.length > 1) {
          ctx.strokeStyle = r.color;
          ctx.lineWidth = 2;
          ctx.globalAlpha = 0.72 * baseOpacity;
          ctx.beginPath();
          ctx.moveTo(r.trail[0]!.x, r.trail[0]!.y);
          for (let j = 1; j < r.trail.length; j++) {
            ctx.lineTo(r.trail[j]!.x, r.trail[j]!.y);
          }
          ctx.lineTo(r.x, r.y);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.95 * baseOpacity;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(r.x, r.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const s of sparks) {
        const t = s.age / s.life;
        const fade = Math.max(0, 1 - t * t);
        const flicker = s.twinkle ? 0.55 + 0.45 * Math.sin(s.age * 28 + s.x) : 1;
        const a = fade * flicker * baseOpacity;

        ctx.globalAlpha = a * 0.82;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.size;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(s.px, s.py);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();

        // Crisp star point + diamond cross on larger stars
        if (s.size >= 2.2 && t < 0.7) {
          ctx.globalAlpha = a * 0.92;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.size * 0.55, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Normal pass for refined metallic foil ribbons
      ctx.save();
      for (const rb of ribbons) {
        const t = rb.age / rb.life;
        const fade = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.85);
        const flip = Math.cos(rb.age * rb.spin + rb.phase);
        ctx.save();
        ctx.translate(rb.x, rb.y);
        ctx.rotate(Math.sin(rb.age * 2.5 + rb.phase) * 0.55);
        ctx.globalAlpha = fade * 0.82 * baseOpacity;
        ctx.fillStyle = rb.color;
        ctx.fillRect(-rb.w * 0.5, -(rb.h * Math.abs(flip)) * 0.5, rb.w, Math.max(0.9, rb.h * Math.abs(flip)));
        ctx.restore();
      }
      ctx.restore();

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [active, stufe, intensity, playAudio]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className={`dk-celebration-canvas ${className}`}
      aria-hidden="true"
    />
  );
}
