import {
  CAM_FOLLOW,
  CAM_HEIGHT,
  CAR_WIDTH,
  DYING_TIME,
  HALF_ROAD,
  LANE_DIVIDER,
  NITRO_MAX_SPEED,
  ROAD_WIDTH,
  RUMBLE_WIDTH,
  SEG_LEN,
  TERRAIN_HALF,
  VISIBLE_SEGMENTS,
} from './config';
import type { Palette, RGB } from './config';
import { paletteAt, rgb, shade } from './config';
import { clamp, hash01, lerp } from './rng';
import type { Coin, FxEvent, Tone, TrafficCar } from './types';
import type { Game } from './engine';

const TAU = Math.PI * 2;

type CssPalette = { [K in keyof Palette]: string };

function toCss(p: Palette): CssPalette {
  const out = {} as Record<string, string>;
  for (const key of Object.keys(p) as (keyof Palette)[]) {
    const value = p[key];
    out[key] = typeof value === 'number' ? String(value) : rgb(value);
  }
  return out as CssPalette;
}

interface CarPaint {
  main: string;
  light: string;
  dark: string;
}

function hexRgb(hex: string): RGB {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function makePaint(hex: string): CarPaint {
  const c = hexRgb(hex);
  return { main: rgb(c), light: rgb(shade(c, 0.26)), dark: rgb(shade(c, -0.3)) };
}

const TRAFFIC_PAINTS: CarPaint[] = [
  makePaint('#2A9D8F'),
  makePaint('#E4B041'),
  makePaint('#E56348'),
  makePaint('#5E82C4'),
  makePaint('#A65374'),
  makePaint('#7D9B62'),
  makePaint('#B8553A'),
  makePaint('#5E728A'),
];

const EGO = {
  body: '#F5E7CC',
  bodyLight: '#FFF7E6',
  bodyShade: '#D9C4A2',
  bodyDeep: '#C2AB86',
  stripe: '#FF5C35',
  stripeLight: '#FF8B64',
  glass: '#13222F',
  glassLight: 'rgba(255, 236, 208, 0.16)',
  trim: '#19232E',
  trimDeep: '#0D151D',
  tire: '#0B1118',
  hub: '#3B4652',
  light: '#FF3B2F',
  lightCore: '#FFB19A',
  amber: '#FFC24A',
  plate: '#F7ECD7',
  plateInk: '#1B2430',
};

interface Star {
  x: number;
  y: number;
  size: number;
  phase: number;
  tw: number;
}

interface Cloud {
  x: number;
  y: number;
  s: number;
  v: number;
}

interface Building {
  x: number;
  w: number;
  h: number;
  windows: { u: number; v: number }[];
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  alpha: number;
  gravity: number;
  drag: number;
  shape: 'circle' | 'spark' | 'rect';
}

interface Popup {
  text: string;
  x: number;
  y: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

const TONE_COLORS: Record<Tone, string> = {
  orange: '#FFB36B',
  gold: '#FFD37A',
  cream: '#FFF1D6',
  red: '#FF7A5C',
};

const FONT_DISPLAY = '"Unbounded Variable", "Manrope Variable", system-ui, sans-serif';

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

interface Camera {
  z: number;
  wz: number;
  x: number;
  focal: number;
  horizon: number;
  cx: number;
  heading: number;
  cosH: number;
  sinH: number;
  slope: number;
  playerZ: number;
  playerRoadY: number;
}

interface Projected {
  x: number;
  y: number;
  scale: number;
  cosRel: number;
  depth: number;
  rel: number;
}

interface PlayerScreen {
  x: number;
  y: number;
  width: number;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  private view = {
    w: 390,
    h: 844,
    dpr: 1,
    focal: 413,
    horizon: 278,
    carY: 620,
    dzPlayer: 0.75,
    carScale: 551,
    portrait: true,
  };

  private pal: Palette = paletteAt(0);
  private css: CssPalette = toCss(this.pal);
  private paletteStamp = '';

  private time = 0;
  private fxScale = 1;
  private reducedMotion = false;
  private particles: Particle[] = [];
  private popups: Popup[] = [];
  private exhaustTimer = 0;
  private smokeTimer = 0;
  private carRoll = 0;
  private carYaw = 0;
  private vignette: CanvasGradient | null = null;
  private vignetteKey = '';
  private readonly nodeX = new Float64Array(VISIBLE_SEGMENTS + 8);
  private readonly nodeY = new Float64Array(VISIBLE_SEGMENTS + 8);
  private readonly nodeS = new Float64Array(VISIBLE_SEGMENTS + 8);
  private readonly nodeW = new Float64Array(VISIBLE_SEGMENTS + 8);

  private readonly stars: Star[] = [];
  private readonly clouds: Cloud[] = [
    { x: 0.1, y: 0.28, s: 0.2, v: 0.008 },
    { x: 0.68, y: 0.17, s: 0.16, v: 0.005 },
    { x: 0.42, y: 0.5, s: 0.25, v: 0.003 },
    { x: 0.86, y: 0.55, s: 0.14, v: 0.009 },
  ];
  private readonly buildings: Building[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not supported');
    this.ctx = ctx;

    for (let i = 0; i < 64; i++) {
      this.stars.push({
        x: hash01(i, 11),
        y: hash01(i, 12) * 0.8,
        size: 0.7 + hash01(i, 13) * 1.5,
        phase: hash01(i, 14) * TAU,
        tw: 0.6 + hash01(i, 15) * 1.6,
      });
    }

    let cursor = -0.63;
    for (let k = 0; k < 14; k++) {
      const bw = 0.036 + hash01(k, 21) * 0.052;
      if (cursor + bw > 0.66) break;
      const bh = 0.28 + hash01(k, 22) * 0.72;
      const cx = cursor + bw / 2;
      cursor += bw + 0.006 + hash01(k, 23) * 0.014;
      const windows: { u: number; v: number }[] = [];
      const cols = Math.max(2, Math.round(bw * 85));
      const rows = Math.max(3, Math.round(bh * 11));
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          const lit = hash01(k * 101 + c * 17 + r * 31, 29);
          if (lit > 0.46) {
            windows.push({ u: (c + 0.5) / cols, v: (r + 0.55) / rows });
          }
        }
      }
      this.buildings.push({ x: cx, w: bw, h: bh, windows });
    }

    this.resize(390, 844, 1);
  }

  setFxScale(scale: number): void {
    this.fxScale = clamp(scale, 0.3, 1);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  resize(w: number, h: number, dpr: number): void {
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const portrait = w < h * 1.03;
    const focal = Math.max(120, Math.min(w * 1.06, h * 0.98));
    const horizon = h * (portrait ? 0.33 : 0.31);
    const carY = h * (portrait ? 0.735 : 0.77);
    const carScale = Math.max(1, (carY - horizon) / CAM_HEIGHT);
    this.view = {
      w,
      h,
      dpr,
      focal,
      horizon,
      carY,
      dzPlayer: focal / carScale,
      carScale,
      portrait,
    };
  }

  getViewSize(): { w: number; h: number } {
    return { w: this.view.w, h: this.view.h };
  }

  /** Renders one frame. dt is real elapsed time, unaffected by hit-stop. */
  render(engine: Game, dt: number): void {
    const step = clamp(dt, 0, 0.06);
    this.time += step;
    const ctx = this.ctx;
    const view = this.view;

    this.syncPalette(engine);
    const track = engine.track;
    const cam = this.makeCamera(engine);
    const far = Math.floor(cam.z / SEG_LEN) + VISIBLE_SEGMENTS;
    track.ensure(far + 4);

    const ps = this.playerScreen(engine, cam);
    this.consumeFx(engine, ps);
    this.updateFx(engine, ps, step);

    // Smooth visual steering state (render-only, simulation stays fixed-step).
    const steerTarget = engine.dying ? 0 : engine.steer;
    const ease = 1 - Math.exp(-step * 16);
    this.carYaw += (steerTarget - this.carYaw) * ease;
    this.carRoll += (steerTarget - this.carRoll) * ease;

    // Camera bank: a subtle roll into bends keeps the horizon alive.
    const nearSample = track.sample(engine.playerZ);
    const bendSample = track.sample(engine.playerZ + 0.7);
    const bend = bendSample.heading - nearSample.heading;
    const bank = clamp(this.carRoll * 0.012 + bend * 0.16, -0.026, 0.026);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    // Fallback paint outside the rotated scene edges.
    ctx.fillStyle = this.css.groundBase;
    ctx.fillRect(0, 0, view.w, view.h);
    ctx.fillStyle = this.css.skyTop;
    ctx.fillRect(0, 0, view.w, view.horizon + 8);

    // Camera shake: decaying trauma in screen pixels, disabled via settings or reduced motion.
    let shakeX = 0;
    let shakeY = 0;
    const trauma = engine.settings.shake && !this.reducedMotion ? engine.trauma : 0;
    if (trauma > 0.001) {
      const amp = trauma * trauma * Math.min(view.w, view.h) * 0.02;
      shakeX = amp * Math.sin(this.time * 57.3 + 1.1);
      shakeY = amp * 0.72 * Math.sin(this.time * 63.7 + 2.4);
    }

    ctx.save();
    ctx.translate(shakeX, shakeY);
    if (Math.abs(bank) > 0.0005) {
      ctx.translate(view.w / 2, view.horizon);
      ctx.rotate(bank);
      ctx.translate(-view.w / 2, -view.horizon);
    }

    const parallax =
      -bend * view.w * 1.15 -
      engine.playerX * view.w * 0.07 +
      Math.sin(this.time * 0.07) * view.w * 0.004;

    this.drawBackground(ctx, parallax);
    this.drawWorld(ctx, engine, cam, ps);
    this.drawFog(ctx);
    this.drawEffects(ctx, engine);

    ctx.restore();
  }

  private makeCamera(engine: Game): Camera {
    const track = engine.track;
    const view = this.view;
    const camZ = Math.max(0, engine.playerZ - view.dzPlayer);
    const camBase = track.sample(camZ);
    const playerBase = track.sample(engine.playerZ);
    const speedNorm = clamp(engine.speedNow / NITRO_MAX_SPEED, 0, 1.1);
    const focalBoost = 1 + 0.032 * speedNorm + 0.05 * engine.nitroVisual;
    const heading = playerBase.heading;
    // Lateral follow must be perpendicular to the road tangent; adding to world x
    // alone would leak steering into camera depth on curved headings (scale/car jumps).
    const lateral = engine.playerX * ROAD_WIDTH * CAM_FOLLOW;
    return {
      z: camZ,
      wz: camBase.wz - lateral * Math.sin(heading),
      x: camBase.x + lateral * Math.cos(heading),
      focal: view.focal * focalBoost,
      horizon: view.horizon,
      cx: view.w / 2,
      heading,
      cosH: Math.cos(heading),
      sinH: Math.sin(heading),
      slope: playerBase.slope,
      playerZ: engine.playerZ,
      playerRoadY: playerBase.y,
    };
  }

  private projectSample(cam: Camera, sample: { x: number; y: number; wz: number; heading: number }, z: number): Projected | null {
    const dx = sample.x - cam.x;
    const dzW = sample.wz - cam.wz;
    const lz = dx * cam.sinH + dzW * cam.cosH;
    if (lz <= 0.04) return null;
    const lx = dx * cam.cosH - dzW * cam.sinH;
    const rel = sample.heading - cam.heading;
    const cosRel = Math.max(0.22, Math.cos(rel));
    const scale = cam.focal / lz;
    // Slope-compensated elevation: constant slope keeps the road flat, crests/dips show up.
    const effY = sample.y - cam.playerRoadY - cam.slope * (z - cam.playerZ);
    return {
      x: cam.cx + lx * scale,
      y: cam.horizon + (CAM_HEIGHT - effY) * scale,
      scale,
      cosRel,
      depth: lz,
      rel,
    };
  }

  private projectAt(cam: Camera, engine: Game, z: number): Projected | null {
    return this.projectSample(cam, engine.track.sample(z), z);
  }

  private playerScreen(engine: Game, cam: Camera): PlayerScreen {
    const view = this.view;
    const p = this.projectAt(cam, engine, engine.playerZ);
    const speedNorm = clamp(engine.speedNow / NITRO_MAX_SPEED, 0, 1.15);
    const bobAmp = 0.25 + 0.75 * speedNorm + (engine.nitroActive ? 0.35 : 0);
    const bob = Math.sin(this.time * (9 + 11 * speedNorm)) * bobAmp;
    if (!p) {
      return {
        x: view.w / 2 + engine.playerX * ROAD_WIDTH * (1 - CAM_FOLLOW) * view.carScale,
        y: view.carY + bob,
        width: CAR_WIDTH * view.carScale,
      };
    }
    return {
      x: p.x + engine.playerX * ROAD_WIDTH * p.cosRel * p.scale,
      y: p.y + bob,
      width: CAR_WIDTH * view.carScale,
    };
  }

  // ------------------------------------------------------------------ palette

  private syncPalette(engine: Game): void {
    const pal = paletteAt(engine.distanceM);
    const stamp = [
      pal.skyTop.join(','),
      pal.skyMid.join(','),
      pal.skyLow.join(','),
      pal.night.toFixed(3),
      pal.sunOffset.toFixed(3),
      pal.sunStripes.toFixed(3),
    ].join('|');
    if (stamp === this.paletteStamp) return;
    this.paletteStamp = stamp;
    this.pal = pal;
    this.css = toCss(pal);
  }

  // ----------------------------------------------------------------- background

  private drawBackground(ctx: CanvasRenderingContext2D, parallax: number): void {
    const { w, h, horizon } = this.view;
    const p = this.pal;
    const c = this.css;

    const sky = ctx.createLinearGradient(0, -20, 0, horizon);
    sky.addColorStop(0, c.skyTop);
    sky.addColorStop(0.56, c.skyMid);
    sky.addColorStop(1, c.skyLow);
    ctx.fillStyle = sky;
    ctx.fillRect(-40, -40, w + 80, horizon + 44);

    // Stars appear with dusk and stay crisp at night.
    if (p.starAlpha > 0.02) {
      for (const s of this.stars) {
        const alpha = p.starAlpha * (0.42 + 0.4 * (0.5 + 0.5 * Math.sin(this.time * s.tw + s.phase)));
        if (alpha < 0.03) continue;
        const sx = s.x * w + parallax * 0.08;
        const sy = s.y * horizon * 0.78 + 8;
        ctx.fillStyle = rgb([255, 244, 222], alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, s.size * clamp(w / 390, 0.8, 1.45), 0, TAU);
        ctx.fill();
      }
    }

    // Slow cloud bars, behind the sun.
    const cloudAlpha = (0.23 - p.night * 0.11) * 1;
    if (cloudAlpha > 0.02) {
      ctx.fillStyle = rgb(p.cloud, cloudAlpha);
      for (const cl of this.clouds) {
        const span = w + 360;
        const cx = ((cl.x * span + this.time * cl.v * w) % span) - 180 + parallax * 0.3;
        const cy = cl.y * horizon + 8 + parallax * 0.05;
        const rx = cl.s * w;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, rx * 0.14, 0, 0, TAU);
        ctx.ellipse(cx - rx * 0.34, cy - rx * 0.09, rx * 0.44, rx * 0.15, 0, 0, TAU);
        ctx.ellipse(cx + rx * 0.38, cy - rx * 0.05, rx * 0.36, rx * 0.12, 0, 0, TAU);
        ctx.fill();
      }
    }

    this.drawSun(ctx, parallax);
    this.drawRidges(ctx, parallax);
    this.drawSkyline(ctx, parallax);

    // Base ground under everything; terrain quads of the road sit on top.
    ctx.fillStyle = c.groundBase;
    ctx.fillRect(-40, horizon, w + 80, h - horizon + 60);
  }

  private drawSun(ctx: CanvasRenderingContext2D, parallax: number): void {
    const { w, h, horizon, portrait } = this.view;
    const p = this.pal;
    const sunX = w / 2 + parallax * 1.05;
    const sunR = Math.min(w, h) * p.sunRadius * (portrait ? 1.28 : 1.12) * 1.08;
    const sunY = horizon - h * p.sunOffset;

    const glow = ctx.createRadialGradient(sunX, sunY, sunR * 0.25, sunX, sunY, sunR * 2.5);
    glow.addColorStop(0, rgb(p.sunGlow, 0.42 * (1 - p.night * 0.35)));
    glow.addColorStop(0.5, rgb(p.sunGlow, 0.15 * (1 - p.night * 0.35)));
    glow.addColorStop(1, rgb(p.sunGlow, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(sunX - sunR * 2.6, sunY - sunR * 2.6, sunR * 5.2, sunR * 5.2);

    ctx.save();
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, TAU);
    const stripe = clamp(p.sunStripes, 0, 1);
    if (stripe > 0.02) {
      const gaps: readonly [number, number][] = [
        [0.06, 0.05],
        [0.27, 0.085],
        [0.5, 0.115],
        [0.76, 0.14],
      ];
      for (const [gy, gh] of gaps) {
        const top = sunY + sunR * gy;
        const height = Math.max(0.5, sunR * gh * stripe);
        ctx.rect(sunX - sunR * 1.2, top, sunR * 2.4, height);
      }
    }
    const sunFill = ctx.createLinearGradient(0, sunY - sunR, 0, sunY + sunR);
    sunFill.addColorStop(0, rgb(shade(p.sunCore, 0.25)));
    sunFill.addColorStop(0.62, rgb(p.sunCore));
    sunFill.addColorStop(1, rgb(mixLocal(p.sunCore, p.sunGlow, 0.55)));
    ctx.fillStyle = sunFill;
    ctx.fill('evenodd');
    ctx.restore();

    // Faint lunar maria once the sun turns into the moon.
    if (p.night > 0.4) {
      const a = (p.night - 0.4) / 0.6;
      ctx.save();
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR * 0.92, 0, TAU);
      ctx.clip();
      ctx.fillStyle = rgb(shade(p.sunCore, -0.14), 0.25 * a);
      ctx.beginPath();
      ctx.arc(sunX - sunR * 0.28, sunY - sunR * 0.2, sunR * 0.22, 0, TAU);
      ctx.arc(sunX + sunR * 0.3, sunY + sunR * 0.12, sunR * 0.16, 0, TAU);
      ctx.arc(sunX - sunR * 0.05, sunY + sunR * 0.35, sunR * 0.11, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Anamorphic lens flare: a soft horizontal bloom and a short chain of ghosts.
    const flare = 1 - p.night * 0.9;
    if (flare > 0.05) {
      const bloomW = sunR * 2.6;
      const bloom = ctx.createLinearGradient(sunX - bloomW, 0, sunX + bloomW, 0);
      bloom.addColorStop(0, rgb(p.sunGlow, 0));
      bloom.addColorStop(0.5, rgb(p.sunGlow, 0.22 * flare));
      bloom.addColorStop(1, rgb(p.sunGlow, 0));
      ctx.fillStyle = bloom;
      ctx.fillRect(sunX - bloomW, sunY - sunR * 0.08, bloomW * 2, sunR * 0.16);

      const dx = w / 2 - sunX;
      const dy = h * 0.52 - sunY;
      const diag = Math.min(w, h);
      const ghosts: readonly [number, number, number][] = [
        [0.42, 0.042, 0.1],
        [0.72, 0.022, 0.14],
        [1.12, 0.062, 0.07],
      ];
      for (const [k, r, a] of ghosts) {
        const gx = sunX + dx * k;
        const gy = sunY + dy * k;
        const gr = diag * r;
        if (gy < -gr || gy > this.view.h + gr) continue;
        ctx.fillStyle = rgb(p.sunGlow, a * flare);
        ctx.beginPath();
        ctx.arc(gx, gy, gr, 0, TAU);
        ctx.fill();
      }
    }
  }

  private drawRidges(ctx: CanvasRenderingContext2D, parallax: number): void {
    const { w, h, horizon } = this.view;
    const p = this.pal;
    const step = Math.max(8, w / 70);

    // Far coastal ridge.
    ctx.beginPath();
    ctx.moveTo(-40, horizon + 40);
    for (let x = -40; x <= w + 40; x += step) {
      const nx = (x + parallax * 0.5) / w;
      const n =
        0.5 +
        0.29 * Math.sin(nx * 6.1 + 0.7) +
        0.15 * Math.sin(nx * 13.7 + 2.1) +
        0.08 * Math.sin(nx * 27.3 + 0.4);
      ctx.lineTo(x, horizon - (h * 0.025 + h * 0.06 * n));
    }
    ctx.lineTo(w + 40, horizon + 40);
    ctx.closePath();
    ctx.fillStyle = rgb(p.ridgeFar);
    ctx.fill();

    // Low dark headland in front of the city.
    ctx.beginPath();
    ctx.moveTo(-40, horizon + 40);
    for (let x = -40; x <= w + 40; x += step) {
      const nx = (x + parallax * 1.15) / w;
      const n =
        0.5 +
        0.33 * Math.sin(nx * 8.3 + 3.3) +
        0.16 * Math.sin(nx * 17.1 + 1.2) +
        0.08 * Math.sin(nx * 31.7 + 4.1);
      ctx.lineTo(x, horizon - (h * 0.008 + h * 0.03 * n));
    }
    ctx.lineTo(w + 40, horizon + 40);
    ctx.closePath();
    ctx.fillStyle = rgb(p.ridgeNear);
    ctx.fill();
  }

  private drawSkyline(ctx: CanvasRenderingContext2D, parallax: number): void {
    const { w, h, horizon } = this.view;
    const p = this.pal;
    const xUnit = clamp(w * 0.8, 230, 560);
    const skyH = clamp(h * 0.085, 38, 66);
    const centerX = w / 2 - parallax * 0.7;
    const baseY = horizon + 2;

    ctx.fillStyle = rgb(p.skyline);
    for (const b of this.buildings) {
      const bx = centerX + b.x * xUnit;
      const bw = b.w * xUnit;
      const bh = b.h * skyH;
      ctx.fillRect(bx - bw / 2, baseY - bh, bw, bh + 2);
      // Thin antenna on tall towers.
      if (b.h > 0.78) {
        ctx.fillRect(bx - 0.8, baseY - bh - 9, 1.6, 9);
      }
    }

    if (p.cityLights > 0.03) {
      ctx.fillStyle = rgb(p.lampGlow, 0.9 * p.cityLights);
      for (const b of this.buildings) {
        const bx = centerX + b.x * xUnit;
        const bw = b.w * xUnit;
        const bh = b.h * skyH;
        const top = baseY - bh;
        const cols = Math.max(2, Math.round(b.w * 85));
        const rows = Math.max(3, Math.round(b.h * 11));
        const ww = Math.max(1.2, (bw / cols) * 0.44);
        const wh = Math.max(1.6, (bh / rows) * 0.42);
        for (const win of b.windows) {
          ctx.fillRect(bx - bw / 2 + win.u * bw - ww / 2, top + win.v * bh - wh / 2, ww, wh);
        }
      }
    }
  }

  // --------------------------------------------------------------------- world

  private drawWorld(ctx: CanvasRenderingContext2D, engine: Game, cam: Camera, ps: PlayerScreen): void {
    const track = engine.track;
    const view = this.view;
    const { w, h } = view;
    const night = this.pal.night;
    const base = Math.floor(cam.z / SEG_LEN);
    const start = base + 1;
    const far = base + VISIBLE_SEGMENTS;
    const count = far + 2 - start;
    const nx = this.nodeX;
    const ny = this.nodeY;
    const ns = this.nodeS;
    const nw = this.nodeW;

    for (let j = 0; j < count; j++) {
      const i = start + j;
      const dx = track.x[i] - cam.x;
      const dw = track.wz[i] - cam.wz;
      const lz = dx * cam.sinH + dw * cam.cosH;
      if (lz <= 0.035) {
        ns[j] = -1;
        continue;
      }
      const lx = dx * cam.cosH - dw * cam.sinH;
      const scale = cam.focal / lz;
      const rel = track.heading[i] - cam.heading;
      const cosRel = Math.max(0.22, Math.cos(rel));
      const effY = track.y[i] - cam.playerRoadY - cam.slope * (i * SEG_LEN - cam.playerZ);
      nx[j] = cam.cx + lx * scale;
      ny[j] = cam.horizon + (CAM_HEIGHT - effY) * scale;
      ns[j] = scale;
      nw[j] = scale * cosRel;
    }

    // Batched road layers: two tone paths per layer, one fill each (draw calls ~9 instead of ~500).
    const terrainA = new Path2D();
    const terrainB = new Path2D();
    const rumbleA = new Path2D();
    const rumbleB = new Path2D();
    const roadA = new Path2D();
    const roadB = new Path2D();
    const lanes = new Path2D();
    const outer = HALF_ROAD + RUMBLE_WIDTH;
    const laneHalf = 0.013;

    for (let i = far; i >= start; i--) {
      const a = i - start;
      if (ns[a] <= 0 || ns[a + 1] <= 0) continue;
      const x1 = nx[a];
      const y1 = ny[a];
      const w1 = nw[a];
      const x2 = nx[a + 1];
      const y2 = ny[a + 1];
      const w2 = nw[a + 1];
      if (y1 > h + 180 && y2 > h + 180) continue;
      if (x1 + TERRAIN_HALF * w1 < -240 && x2 + TERRAIN_HALF * w2 < -240) continue;
      if (x1 - TERRAIN_HALF * w1 > w + 240 && x2 - TERRAIN_HALF * w2 > w + 240) continue;

      const gPath = Math.floor(i / 7) % 2 === 0 ? terrainA : terrainB;
      addQuad(
        gPath,
        x1 - TERRAIN_HALF * w1,
        y1,
        x1 + TERRAIN_HALF * w1,
        y1,
        x2 + TERRAIN_HALF * w2,
        y2,
        x2 - TERRAIN_HALF * w2,
        y2,
      );

      const rPath = Math.floor(i / 3) % 2 === 0 ? rumbleA : rumbleB;
      addQuad(rPath, x1 - outer * w1, y1, x1 + outer * w1, y1, x2 + outer * w2, y2, x2 - outer * w2, y2);

      const aPath = Math.floor(i / 6) % 2 === 0 ? roadA : roadB;
      addQuad(aPath, x1 - HALF_ROAD * w1, y1, x1 + HALF_ROAD * w1, y1, x2 + HALF_ROAD * w2, y2, x2 - HALF_ROAD * w2, y2);

      // Skip dashes whose near end is far below the viewport: their off-screen
      // endpoints would stretch into huge stripes at the bottom edge.
      if (i % 10 < 5 && y1 < h + 24) {
        for (let side = -1; side <= 1; side += 2) {
          const off = side * LANE_DIVIDER;
          addQuad(
            lanes,
            x1 + (off - laneHalf) * w1,
            y1,
            x1 + (off + laneHalf) * w1,
            y1,
            x2 + (off + laneHalf) * w2,
            y2,
            x2 + (off - laneHalf) * w2,
            y2,
          );
        }
      }
    }

    ctx.fillStyle = this.css.groundA;
    ctx.fill(terrainA);
    ctx.fillStyle = this.css.groundB;
    ctx.fill(terrainB);
    ctx.fillStyle = this.css.rumbleA;
    ctx.fill(rumbleA);
    ctx.fillStyle = this.css.rumbleB;
    ctx.fill(rumbleB);
    ctx.fillStyle = this.css.roadA;
    ctx.fill(roadA);
    ctx.fillStyle = this.css.roadB;
    ctx.fill(roadB);

    // Sunset bounce on the far asphalt: one narrow gradient strip above the road
    // doubles as warm haze over the terrain, much cheaper than a full road gradient.
    const sheenTop = cam.horizon - 6;
    const sheenH = Math.max(84, h * 0.2);
    const sheen = ctx.createLinearGradient(0, sheenTop, 0, sheenTop + sheenH);
    const glow = this.pal.sunGlow;
    sheen.addColorStop(0, rgb(glow, 0.18 * (1 - night * 0.55)));
    sheen.addColorStop(0.45, rgb(glow, 0.07 * (1 - night * 0.55)));
    sheen.addColorStop(1, rgb(glow, 0));
    ctx.fillStyle = sheen;
    ctx.fillRect(-20, sheenTop, w + 40, sheenH);

    ctx.fillStyle = this.css.lane;
    ctx.fill(lanes);

    // Roadside props, far to near.
    for (let i = far; i >= start; i--) {
      const a = i - start;
      if (ns[a] <= 0) continue;
      this.drawProps(ctx, i, nx[a], ny[a], ns[a], nw[a], i * SEG_LEN - cam.z, night, track.curve[i]);
    }

    // Coins, far to near.
    const coins = [...engine.coins].sort((a, b) => b.z - a.z);
    for (const coin of coins) {
      if (coin.taken) continue;
      const p = this.projectAt(cam, engine, coin.z);
      if (!p || p.depth < 0.2) continue;
      this.drawCoin(ctx, coin, p);
    }

    // Traffic, far to near.
    const traffic = [...engine.traffic].sort((a, b) => b.z - a.z);
    for (const car of traffic) {
      if (car.hit) continue;
      const p = this.projectAt(cam, engine, car.z);
      if (!p || p.depth < 0.3) continue;
      const width = 0.2 * p.scale * p.cosRel;
      const x = p.x + car.x * ROAD_WIDTH * p.cosRel * p.scale;
      if (x < -width * 1.2 || x > w + width * 1.2) continue;
      const yaw = clamp(p.rel * 2.2, -0.42, 0.42);
      this.drawTrafficCar(ctx, x, p.y, width, car, night, yaw);
    }

    // The player is nearest to the camera: draw it last so passes and crashes read clearly.
    if (!engine.attract) {
      this.drawPlayer(ctx, engine, ps, night);
    }
  }

  // --------------------------------------------------------------------- props

  private drawProps(
    ctx: CanvasRenderingContext2D,
    i: number,
    cx: number,
    cy: number,
    scale: number,
    lateral: number,
    dz: number,
    night: number,
    curve: number,
  ): void {
    const { w, h } = this.view;
    const p = this.pal;
    const c = this.css;

    // Reflector posts on both shoulders every 4 segments.
    if (i % 4 === 0) {
      const off = HALF_ROAD + RUMBLE_WIDTH + 0.06;
      const hpx = 0.09 * scale;
      const wpx = Math.max(1, 0.02 * scale);
      if (hpx > 1.4 && cy > -20 && cy < h + 20) {
        for (let side = -1; side <= 1; side += 2) {
          const px = cx + side * off * lateral;
          if (px < -20 || px > w + 20) continue;
          ctx.fillStyle = c.postBody;
          ctx.fillRect(px - wpx / 2, cy - hpx, wpx, hpx);
          ctx.fillStyle = c.postReflect;
          if (wpx < 4) {
            ctx.fillRect(px - wpx * 0.9, cy - hpx, wpx * 1.8, Math.max(1.5, hpx * 0.36));
          } else {
            ctx.beginPath();
            ctx.arc(px, cy - hpx * 0.78, wpx * 0.78, 0, TAU);
            ctx.fill();
          }
          if (night > 0.12 && hpx > 3) {
            ctx.fillStyle = rgb(p.postReflect, 0.22 * night);
            ctx.beginPath();
            ctx.arc(px, cy - hpx * 0.78, wpx * 2.1, 0, TAU);
            ctx.fill();
          }
        }
      }
    }

    // Curve chevron boards on the outside of the bend — classic arcade cue.
    if (i % 6 === 2 && Math.abs(curve) > 0.0042 && dz > 1.0) {
      const dir = curve > 0 ? 1 : -1;
      const side = -dir;
      const off = side * (HALF_ROAD + RUMBLE_WIDTH + 0.2);
      const px = cx + off * lateral;
      const bh = clamp(0.14 * scale, 5, 46);
      const bw = bh * 0.92;
      if (bh > 5.5 && px > -bw && px < w + bw && cy > -bh && cy < h + bh * 2) {
        this.drawChevron(ctx, px, cy, bw, bh, dir);
      }
    }

    // Palm trees, alternating sides every 8 segments.
    if (i % 8 === 3 && dz > 0.55) {
      const side = Math.floor(i / 8) % 2 === 0 ? -1 : 1;
      const worldOff = side * (HALF_ROAD + 0.62 + hash01(i, 31) * 0.5);
      const px = cx + worldOff * lateral;
      const hpx = (0.68 + hash01(i, 32) * 0.28) * scale;
      if (px > -hpx * 0.85 && px < w + hpx * 0.85 && cy > -hpx * 0.5 && cy < h + hpx * 0.35 && hpx < h * 2.6) {
        const sway = Math.sin(this.time * 1.15 + i * 0.41) * 0.03;
        this.drawPalm(ctx, px, cy, hpx, c.palmLeaf, c.palmTrunk, sway);
      }
    }

    // Street lights every 12 segments.
    if (i % 12 === 7) {
      const side = Math.floor(i / 12) % 2 === 0 ? -1 : 1;
      const off = side * (HALF_ROAD + RUMBLE_WIDTH + 0.38);
      const px = cx + off * lateral;
      const py = cy;
      const ph = 0.55 * scale;
      const arm = -side * 0.3 * scale;
      const lineW = Math.max(1.2, 0.024 * scale);
      if (py > -ph - 20 && py < h + 40 && px + arm > -60 && px - arm < w + 60) {
        ctx.strokeStyle = c.lampPole;
        ctx.lineWidth = lineW;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, py - ph);
        ctx.quadraticCurveTo(px, py - ph - 0.075 * scale, px + arm, py - ph - 0.04 * scale);
        ctx.stroke();

        const lampX = px + arm;
        const lampY = py - ph - 0.025 * scale;
        const lampR = Math.max(1.5, 0.055 * scale);
        if (night > 0.03) {
          ctx.fillStyle = rgb(p.lampGlow, 0.1 * night);
          ctx.beginPath();
          ctx.arc(lampX, lampY, lampR * 4.2, 0, TAU);
          ctx.fill();
          ctx.fillStyle = rgb(p.lampGlow, 0.22 * night);
          ctx.beginPath();
          ctx.arc(lampX, lampY, lampR * 1.9, 0, TAU);
          ctx.fill();
        }
        ctx.fillStyle = night > 0.15 ? c.lampGlow : c.postBody;
        ctx.beginPath();
        ctx.arc(lampX, lampY, lampR, 0, TAU);
        ctx.fill();
      }
    }

    // Start pines on the far bank every 11 segments — quieter background layer.
    if (i % 11 === 5 && dz > 0.8) {
      const side = Math.floor(i / 11) % 2 === 0 ? 1 : -1;
      const worldOff = side * (HALF_ROAD + 1.75 + hash01(i, 41) * 1.1);
      const px = cx + worldOff * lateral;
      const hpx = (0.52 + hash01(i, 42) * 0.42) * scale;
      if (px > -hpx && px < w + hpx && cy > -hpx && cy < h + 20 && hpx < h * 1.4) {
        ctx.fillStyle = c.palmTrunk;
        ctx.fillRect(px - Math.max(1, 0.02 * scale), cy - hpx * 0.25, Math.max(1.5, 0.04 * scale), hpx * 0.25);
        ctx.fillStyle = c.palmLeaf;
        for (let tier = 0; tier < 3; tier++) {
          const ty = cy - hpx * (0.18 + tier * 0.25);
          const tw = hpx * (0.38 - tier * 0.085);
          const th = hpx * 0.42;
          ctx.beginPath();
          ctx.moveTo(px, ty - th);
          ctx.lineTo(px + tw, ty);
          ctx.lineTo(px - tw, ty);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }

  private drawChevron(
    ctx: CanvasRenderingContext2D,
    px: number,
    baseY: number,
    w: number,
    h: number,
    dir: number,
  ): void {
    const boardBottom = baseY - h * 0.72;
    const boardTop = boardBottom - h;
    const left = px - w / 2;
    ctx.strokeStyle = '#1B2632';
    ctx.lineWidth = Math.max(1.2, h * 0.09);
    ctx.beginPath();
    ctx.moveTo(px, baseY);
    ctx.lineTo(px, boardBottom);
    ctx.stroke();

    ctx.fillStyle = '#1A2530';
    ctx.fillRect(left - 1, boardTop - 1, w + 2, h + 2);
    ctx.fillStyle = '#FFD05A';
    ctx.fillRect(left + 1, boardTop + 1, w - 2, h - 2);

    ctx.fillStyle = '#1A2530';
    const s = h * 0.26;
    for (let k = 0; k < 3; k++) {
      const cx0 = left + w * (0.2 + k * 0.26);
      const cy0 = boardTop + h * 0.5;
      ctx.beginPath();
      if (dir > 0) {
        ctx.moveTo(cx0 - s * 0.45, cy0 - s);
        ctx.lineTo(cx0 + s * 0.25, cy0);
        ctx.lineTo(cx0 - s * 0.45, cy0 + s);
        ctx.lineTo(cx0 + s * 0.05, cy0 + s);
        ctx.lineTo(cx0 + s * 0.75, cy0);
        ctx.lineTo(cx0 + s * 0.05, cy0 - s);
      } else {
        ctx.moveTo(cx0 + s * 0.45, cy0 - s);
        ctx.lineTo(cx0 - s * 0.25, cy0);
        ctx.lineTo(cx0 + s * 0.45, cy0 + s);
        ctx.lineTo(cx0 - s * 0.05, cy0 + s);
        ctx.lineTo(cx0 - s * 0.75, cy0);
        ctx.lineTo(cx0 - s * 0.05, cy0 - s);
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawPalm(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    height: number,
    leaf: string,
    trunk: string,
    sway: number,
  ): void {
    if (height < 9) {
      ctx.fillStyle = trunk;
      ctx.fillRect(px - Math.max(0.7, height * 0.045), py - height * 0.62, Math.max(1.2, height * 0.08), height * 0.62);
      ctx.fillStyle = leaf;
      ctx.beginPath();
      ctx.ellipse(px, py - height * 0.72, height * 0.34, height * 0.2, 0, 0, TAU);
      ctx.fill();
      return;
    }

    const leafLengths = [0.35, 0.42, 0.4, 0.45, 0.4, 0.42, 0.35];
    const angles = [-2.86, -2.42, -1.92, -1.42, -0.9, -0.42, 0.06];

    ctx.save();
    ctx.translate(px, py);
    ctx.scale(height, height);

    // Trunk leans gently toward the road.
    ctx.fillStyle = trunk;
    ctx.beginPath();
    ctx.moveTo(-0.032, 0.012);
    ctx.quadraticCurveTo(-0.018, -0.34, 0.045, -0.72);
    ctx.lineTo(0.096, -0.7);
    ctx.quadraticCurveTo(0.04, -0.34, 0.052, 0.012);
    ctx.closePath();
    ctx.fill();

    ctx.translate(0.07, -0.735);
    ctx.rotate(sway);
    ctx.fillStyle = leaf;
    for (let k = 0; k < angles.length; k++) {
      const a = angles[k];
      const len = leafLengths[k];
      const tipX = Math.cos(a) * len;
      const tipY = Math.sin(a) * len * 0.78 + 0.125;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(tipX * 0.45, tipY * 0.45 - 0.075, tipX, tipY);
      ctx.quadraticCurveTo(tipX * 0.5, tipY * 0.5 + 0.06, 0.012, 0.018);
      ctx.closePath();
      ctx.fill();
    }
    // A couple of hanging fronds.
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-0.1, 0.15, -0.17, 0.27);
    ctx.quadraticCurveTo(-0.04, 0.12, 0.03, 0.03);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.14, 0.13, 0.24, 0.22);
    ctx.quadraticCurveTo(0.1, 0.07, 0.035, 0.025);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  // --------------------------------------------------------------------- coins

  private drawCoin(ctx: CanvasRenderingContext2D, coin: Coin, p: Projected): void {
    const s = p.scale;
    const x = p.x + coin.x * ROAD_WIDTH * p.cosRel * s;
    const r = 0.056 * s;
    if (x < -r * 3 || x > this.view.w + r * 3) return;
    const bob = Math.sin(this.time * 4.2 + coin.seed * 5.3) * r * 0.14;
    const y = p.y - r * 1.25 - bob;
    const spin = 0.42 + 0.58 * Math.abs(Math.cos(this.time * 5.2 + coin.seed * 4.1));
    const rx = Math.max(0.7, r * spin);

    ctx.fillStyle = 'rgba(255, 196, 80, 0.16)';
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 1.85, r * 1.85, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#FFC857';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, r, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#FFE9A8';
    ctx.beginPath();
    ctx.ellipse(x - rx * 0.14, y - r * 0.12, rx * 0.66, r * 0.72, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#C9821B';
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.36, r * 0.48, 0, 0, TAU);
    ctx.fill();
  }

  // ------------------------------------------------------------------- traffic

  private drawTrafficCar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    car: TrafficCar,
    night: number,
    yaw: number,
  ): void {
    const paint = TRAFFIC_PAINTS[car.color % TRAFFIC_PAINTS.length];
    const scale = width / 100;
    const kind = car.kind;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    if (Math.abs(yaw) > 0.004) {
      const pivot = -30;
      ctx.translate(0, pivot);
      ctx.transform(1 - Math.abs(yaw) * 0.1, 0, -yaw * 0.23, 1, 0, 0);
      ctx.translate(0, -pivot);
    }

    // Contact shadow.
    ctx.fillStyle = 'rgba(6, 10, 16, 0.36)';
    ctx.beginPath();
    ctx.ellipse(0, 2, 54, 8.5, 0, 0, TAU);
    ctx.fill();

    // Tyres.
    ctx.fillStyle = '#0A1017';
    roundRect(ctx, -51, -25, 15, 27, 5);
    ctx.fill();
    roundRect(ctx, 36, -25, 15, 27, 5);
    ctx.fill();

    if (kind === 1) {
      // City van: tall box, twin rear doors.
      ctx.fillStyle = paint.main;
      ctx.beginPath();
      ctx.moveTo(-48, -6);
      ctx.lineTo(-48, -53);
      ctx.quadraticCurveTo(-48, -71, -29, -71);
      ctx.lineTo(29, -71);
      ctx.quadraticCurveTo(48, -71, 48, -53);
      ctx.lineTo(48, -6);
      ctx.quadraticCurveTo(48, -3, 43, -3);
      ctx.lineTo(-43, -3);
      ctx.quadraticCurveTo(-48, -3, -48, -6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = paint.light;
      roundRect(ctx, -27, -72, 54, 2.8, 1.4);
      ctx.fill();

      ctx.fillStyle = paint.dark;
      ctx.fillRect(-0.8, -68, 1.6, 62);

      ctx.fillStyle = '#0F1E2A';
      roundRect(ctx, -34, -60, 27, 20, 3);
      ctx.fill();
      roundRect(ctx, 7, -60, 27, 20, 3);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 230, 198, 0.13)';
      ctx.beginPath();
      ctx.moveTo(-30, -42);
      ctx.lineTo(-22, -60);
      ctx.lineTo(-16, -60);
      ctx.lineTo(-24, -42);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = paint.dark;
      roundRect(ctx, -48, -17, 96, 10, 3);
      ctx.fill();

      // Vertical tail lamps.
      ctx.fillStyle = '#FF3528';
      roundRect(ctx, -45, -49, 9, 20, 3);
      ctx.fill();
      roundRect(ctx, 36, -49, 9, 20, 3);
      ctx.fill();
      ctx.fillStyle = '#FFB19A';
      roundRect(ctx, -43, -46, 3, 9, 1.5);
      ctx.fill();
      roundRect(ctx, 40, -46, 3, 9, 1.5);
      ctx.fill();

      const halo = 0.17 + night * 0.2;
      ctx.fillStyle = `rgba(255, 62, 40, ${halo})`;
      ctx.beginPath();
      ctx.ellipse(-40, -40, 18, 15, 0, 0, TAU);
      ctx.ellipse(40, -40, 18, 15, 0, 0, TAU);
      ctx.fill();

      ctx.fillStyle = '#EADFC8';
      roundRect(ctx, -11, -33, 22, 9, 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(27, 36, 48, 0.45)';
      ctx.fillRect(-6, -29.6, 12, 2);
    } else {
      // Sedan / hatchback.
      ctx.fillStyle = paint.main;
      ctx.beginPath();
      ctx.moveTo(-48, -8);
      ctx.lineTo(-50, -25);
      ctx.lineTo(-45, -36);
      ctx.lineTo(-40, -44);
      ctx.lineTo(-33, -47);
      ctx.lineTo(33, -47);
      ctx.lineTo(40, -44);
      ctx.lineTo(45, -36);
      ctx.lineTo(50, -25);
      ctx.lineTo(48, -8);
      ctx.quadraticCurveTo(47, -3, 42, -3);
      ctx.lineTo(-42, -3);
      ctx.quadraticCurveTo(-47, -3, -48, -8);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(-34, -44);
      ctx.lineTo(-27, -61);
      ctx.quadraticCurveTo(-25, -65, -21, -65);
      ctx.lineTo(21, -65);
      ctx.quadraticCurveTo(25, -65, 27, -61);
      ctx.lineTo(34, -44);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = paint.light;
      roundRect(ctx, -20, -66, 40, 2.6, 1.3);
      ctx.fill();

      ctx.fillStyle = '#0E1D29';
      ctx.beginPath();
      ctx.moveTo(-25, -46);
      ctx.lineTo(-20, -59);
      ctx.quadraticCurveTo(-19, -61, -17, -61);
      ctx.lineTo(17, -61);
      ctx.quadraticCurveTo(19, -61, 20, -59);
      ctx.lineTo(25, -46);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 230, 198, 0.14)';
      ctx.beginPath();
      ctx.moveTo(-20, -46);
      ctx.lineTo(-15, -60);
      ctx.lineTo(-8, -60);
      ctx.lineTo(-13, -46);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = paint.dark;
      roundRect(ctx, -48, -16, 96, 9, 3);
      ctx.fill();

      ctx.fillStyle = '#FF3528';
      roundRect(ctx, -44, -37, 19, 8, 3);
      ctx.fill();
      roundRect(ctx, 25, -37, 19, 8, 3);
      ctx.fill();
      ctx.fillStyle = '#FFB19A';
      roundRect(ctx, -42, -35.2, 9, 2.2, 1.1);
      ctx.fill();
      roundRect(ctx, 33, -35.2, 9, 2.2, 1.1);
      ctx.fill();

      const halo = 0.16 + night * 0.2;
      ctx.fillStyle = `rgba(255, 62, 40, ${halo})`;
      ctx.beginPath();
      ctx.ellipse(-34, -33, 18, 12, 0, 0, TAU);
      ctx.ellipse(34, -33, 18, 12, 0, 0, TAU);
      ctx.fill();

      ctx.fillStyle = '#EADFC8';
      roundRect(ctx, -10, -28, 20, 9, 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(27, 36, 48, 0.45)';
      ctx.fillRect(-5, -24.6, 10, 2);
    }

    // Exhaust tips.
    ctx.fillStyle = '#0B1219';
    roundRect(ctx, -17, -4, 8, 4, 1.5);
    ctx.fill();
    roundRect(ctx, 9, -4, 8, 4, 1.5);
    ctx.fill();

    ctx.restore();
  }

  // -------------------------------------------------------------------- player

  private drawPlayer(
    ctx: CanvasRenderingContext2D,
    engine: Game,
    ps: { x: number; y: number; width: number },
    night: number,
  ): void {
    const width = ps.width;
    const s = width / 100;
    const dyingProgress = engine.dying ? 1 - clamp(engine.endTimer / DYING_TIME, 0, 1) : 0;
    const steerVis = engine.dying ? clamp(engine.steer, -1, 1) * dyingProgress : clamp(this.carYaw, -1, 1);
    const rollVis = engine.dying ? clamp(-engine.steer * 0.042, -0.05, 0.05) : -clamp(this.carRoll, -1, 1) * 0.052;
    const tilt =
      rollVis +
      (engine.dying ? dyingProgress * dyingProgress * 0.92 * (engine.playerX >= 0 ? 1 : -1) : 0);
    const nitro = clamp(engine.nitroVisual, 0, 1);
    const invuln = engine.invulnTimer > 0 && !engine.dying;

    ctx.save();
    ctx.translate(ps.x, ps.y);

    // Shadow stays flat on the road while the body rolls.
    ctx.fillStyle = 'rgba(6, 10, 16, 0.42)';
    ctx.beginPath();
    ctx.ellipse(0, 4, width * 0.55, width * 0.095, 0, 0, TAU);
    ctx.fill();

    // Readable invulnerability: soft pulse instead of a static ghost.
    if (invuln) {
      ctx.globalAlpha = this.reducedMotion ? 0.78 : 0.42 + 0.46 * (0.5 + 0.5 * Math.cos(this.time * 30));
    }

    ctx.rotate(tilt);
    ctx.scale(s, s);
    if (Math.abs(steerVis) > 0.002) {
      // Rear-view yaw: the nose swings into the turn while the tail steps out.
      const pivot = -30;
      ctx.translate(0, pivot);
      ctx.transform(1 - Math.abs(steerVis) * 0.1, 0, -steerVis * 0.24, 1, 0, 0);
      ctx.translate(0, -pivot);
    }

    // Nitro under-glow and flame tongues.
    if (nitro > 0.02) {
      ctx.fillStyle = `rgba(92, 200, 255, ${0.22 * nitro})`;
      ctx.beginPath();
      ctx.ellipse(0, -1, 48, 13, 0, 0, TAU);
      ctx.fill();
      for (let side = -1; side <= 1; side += 2) {
        const ex = side * 15;
        const flick = 0.7 + 0.3 * Math.sin(this.time * 41 + side * 1.9);
        const len = (25 + 15 * flick) * nitro;
        ctx.fillStyle = 'rgba(104, 214, 255, 0.55)';
        ctx.beginPath();
        ctx.moveTo(ex - 6, -3);
        ctx.quadraticCurveTo(ex - 3 + Math.sin(this.time * 33 + side) * 2, len * 0.55, ex + Math.sin(this.time * 29 + side) * 3, len);
        ctx.quadraticCurveTo(ex + 4, len * 0.5, ex + 6, -3);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 244, 214, 0.8)';
        ctx.beginPath();
        ctx.moveTo(ex - 3, -2);
        ctx.quadraticCurveTo(ex, len * 0.32, ex + Math.sin(this.time * 37 + side * 2) * 2, len * 0.56);
        ctx.quadraticCurveTo(ex + 2.5, len * 0.3, ex + 3, -2);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Contact shadow and tyres.
    ctx.fillStyle = 'rgba(4, 8, 12, 0.55)';
    ctx.beginPath();
    ctx.ellipse(0, 1, 52, 7, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = EGO.tire;
    roundRect(ctx, -50, -27, 15, 28, 5);
    ctx.fill();
    roundRect(ctx, 35, -27, 15, 28, 5);
    ctx.fill();
    ctx.fillStyle = EGO.hub;
    roundRect(ctx, -46, -17, 3.4, 9, 1.5);
    ctx.fill();
    roundRect(ctx, 42.6, -17, 3.4, 9, 1.5);
    ctx.fill();

    // Exhaust tips.
    ctx.fillStyle = EGO.trimDeep;
    roundRect(ctx, -20, -5, 9, 5, 2);
    ctx.fill();
    roundRect(ctx, 11, -5, 9, 5, 2);
    ctx.fill();
    ctx.fillStyle = '#4B5866';
    roundRect(ctx, -18, -3.6, 5, 1.8, 0.9);
    ctx.fill();
    roundRect(ctx, 13, -3.6, 5, 1.8, 0.9);
    ctx.fill();

    // Lower body.
    ctx.fillStyle = EGO.body;
    ctx.beginPath();
    ctx.moveTo(-47, -9);
    ctx.lineTo(-50, -26);
    ctx.quadraticCurveTo(-50, -33, -45, -38);
    ctx.lineTo(-40, -44);
    ctx.lineTo(-33, -46);
    ctx.lineTo(33, -46);
    ctx.lineTo(40, -44);
    ctx.lineTo(45, -38);
    ctx.quadraticCurveTo(50, -33, 50, -26);
    ctx.lineTo(47, -9);
    ctx.lineTo(44, -3);
    ctx.lineTo(-44, -3);
    ctx.closePath();
    ctx.fill();

    // Sculpted rear fenders.
    ctx.fillStyle = EGO.bodyShade;
    ctx.beginPath();
    ctx.moveTo(-49, -11);
    ctx.lineTo(-49.5, -26);
    ctx.lineTo(-45, -38);
    ctx.lineTo(-39, -37);
    ctx.lineTo(-43, -25);
    ctx.lineTo(-43, -11);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(49, -11);
    ctx.lineTo(49.5, -26);
    ctx.lineTo(45, -38);
    ctx.lineTo(39, -37);
    ctx.lineTo(43, -25);
    ctx.lineTo(43, -11);
    ctx.closePath();
    ctx.fill();

    // Cabin and roof.
    ctx.fillStyle = EGO.body;
    ctx.beginPath();
    ctx.moveTo(-34, -44);
    ctx.lineTo(-27, -61);
    ctx.quadraticCurveTo(-25, -66, -20, -66);
    ctx.lineTo(20, -66);
    ctx.quadraticCurveTo(25, -66, 27, -61);
    ctx.lineTo(34, -44);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = EGO.bodyLight;
    roundRect(ctx, -19, -67.4, 38, 2.8, 1.4);
    ctx.fill();

    // Rear glass.
    ctx.fillStyle = EGO.glass;
    ctx.beginPath();
    ctx.moveTo(-25, -46);
    ctx.lineTo(-20, -59.5);
    ctx.quadraticCurveTo(-19, -61.5, -16.5, -61.5);
    ctx.lineTo(16.5, -61.5);
    ctx.quadraticCurveTo(19, -61.5, 20, -59.5);
    ctx.lineTo(25, -46);
    ctx.closePath();
    ctx.fill();

    // Glass reflections.
    ctx.fillStyle = EGO.glassLight;
    ctx.beginPath();
    ctx.moveTo(-21, -46);
    ctx.lineTo(-16, -60.5);
    ctx.lineTo(-9, -60.5);
    ctx.lineTo(-14, -46);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-5, -46);
    ctx.lineTo(-1, -60.5);
    ctx.lineTo(2.5, -60.5);
    ctx.lineTo(-1.5, -46);
    ctx.closePath();
    ctx.fill();

    // Roof rally stripe.
    ctx.fillStyle = EGO.stripe;
    roundRect(ctx, -7.5, -68, 15, 3.6, 1.2);
    ctx.fill();

    // Ducktail spoiler with orange end plates.
    ctx.fillStyle = EGO.bodyDeep;
    ctx.fillRect(-37, -48, 6, 6);
    ctx.fillRect(31, -48, 6, 6);
    ctx.fillStyle = EGO.bodyShade;
    roundRect(ctx, -45, -53, 90, 5.2, 2.4);
    ctx.fill();
    ctx.fillStyle = EGO.bodyLight;
    roundRect(ctx, -43, -53, 86, 1.4, 0.7);
    ctx.fill();
    ctx.fillStyle = EGO.stripe;
    roundRect(ctx, -47, -54.5, 6.5, 8.5, 2);
    ctx.fill();
    roundRect(ctx, 40.5, -54.5, 6.5, 8.5, 2);
    ctx.fill();

    // Trunk and bumper stripe.
    ctx.fillStyle = EGO.stripe;
    ctx.fillRect(-8, -48, 16, 33);
    ctx.fillStyle = EGO.stripeLight;
    ctx.fillRect(-8, -48, 2.4, 33);

    // Rear bumper and diffuser.
    ctx.fillStyle = EGO.trim;
    roundRect(ctx, -48, -17, 96, 11, 3.4);
    ctx.fill();
    ctx.fillStyle = EGO.stripe;
    roundRect(ctx, -8, -17, 16, 7.4, 1.2);
    ctx.fill();
    ctx.fillStyle = EGO.trimDeep;
    roundRect(ctx, -31, -10.5, 62, 5.2, 2.4);
    ctx.fill();
    for (let k = -2; k <= 2; k++) {
      ctx.fillStyle = '#33404D';
      roundRect(ctx, k * 11 - 2.4, -9.6, 4.8, 3.4, 1.2);
      ctx.fill();
    }

    // Tail lamps.
    ctx.fillStyle = EGO.light;
    roundRect(ctx, -44, -38, 20, 8.4, 3);
    ctx.fill();
    roundRect(ctx, 24, -38, 20, 8.4, 3);
    ctx.fill();
    ctx.fillStyle = EGO.lightCore;
    roundRect(ctx, -42, -36.2, 10, 2.4, 1.2);
    ctx.fill();
    roundRect(ctx, 32, -36.2, 10, 2.4, 1.2);
    ctx.fill();
    ctx.fillStyle = EGO.amber;
    roundRect(ctx, -44, -38, 4.5, 8.4, 2);
    ctx.fill();
    roundRect(ctx, 39.5, -38, 4.5, 8.4, 2);
    ctx.fill();

    // Lamp glow.
    ctx.fillStyle = `rgba(255, 64, 42, ${0.16 + night * 0.22})`;
    ctx.beginPath();
    ctx.ellipse(-34, -34, 18, 12, 0, 0, TAU);
    ctx.ellipse(34, -34, 18, 12, 0, 0, TAU);
    ctx.fill();

    // Number plate.
    ctx.fillStyle = EGO.plate;
    roundRect(ctx, -12.5, -30, 25, 11.5, 2.6);
    ctx.fill();
    ctx.fillStyle = EGO.plateInk;
    ctx.font = `700 8.4px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('07', 0, -23.8);

    // Small rear-view mirror nubs.
    ctx.fillStyle = EGO.bodyDeep;
    roundRect(ctx, -42, -48, 6, 3.4, 1.6);
    ctx.fill();
    roundRect(ctx, 36, -48, 6, 3.4, 1.6);
    ctx.fill();

    ctx.restore();
  }

  // ----------------------------------------------------------------------- fog

  private drawFog(ctx: CanvasRenderingContext2D): void {
    const { w, horizon } = this.view;
    const p = this.pal;
    const top = horizon - 14;
    const height = Math.max(72, this.view.h * 0.11);
    const fog = ctx.createLinearGradient(0, top, 0, top + height);
    const strength = 0.48 + p.night * 0.16;
    fog.addColorStop(0, rgb(p.fog, 0));
    fog.addColorStop(0.16, rgb(p.fog, strength * 0.7));
    fog.addColorStop(0.35, rgb(p.fog, strength));
    fog.addColorStop(1, rgb(p.fog, 0));
    ctx.fillStyle = fog;
    ctx.fillRect(-30, top, w + 60, height);
  }

  // ------------------------------------------------------------------ fx layer

  private consumeFx(engine: Game, ps: PlayerScreen): void {
    const events = engine.takeFxEvents();
    if (events.length === 0) return;
    const v = this.view;
    const px = ps.x;
    const py = ps.y;
    const carW = ps.width;
    const k = clamp(v.w / 390, 0.85, 1.8) * this.fxScale;

    for (const ev of events) {
      this.spawnFx(ev, px, py, carW, k);
    }
  }

  private spawnFx(ev: FxEvent, px: number, py: number, carW: number, k: number): void {
    switch (ev.type) {
      case 'popup': {
        const maxPopups = 3;
        while (this.popups.length >= maxPopups) this.popups.shift();
        for (const p of this.popups) p.y -= 26;
        this.popups.push({
          text: ev.text,
          x: clamp(px + (Math.random() - 0.5) * carW * 0.2, 78, this.view.w - 78),
          y: py - carW * 0.92 - 18,
          life: 1.1,
          maxLife: 1.1,
          color: TONE_COLORS[ev.tone],
          size: clamp(this.view.w * 0.037, 13, 20),
        });
        break;
      }
      case 'coin': {
        const count = Math.round(4 * k) + 1;
        for (let n = 0; n < count; n++) {
          this.particles.push({
            x: px + (Math.random() - 0.5) * carW * 0.6,
            y: py - carW * 0.25 - Math.random() * carW * 0.35,
            vx: (Math.random() - 0.5) * 130,
            vy: -70 - Math.random() * 120,
            life: 0.36,
            maxLife: 0.36,
            size: 1.8 + Math.random() * 2.4,
            color: Math.random() < 0.5 ? '#FFE08A' : '#FFC857',
            alpha: 1,
            gravity: 260,
            drag: 1.4,
            shape: 'circle',
          });
        }
        break;
      }
      case 'crash': {
        const count = Math.round((ev.fatal ? 30 : 22) * k);
        const colors = ['#FFB45E', '#FFE2A8', '#FF6A3D', '#FFF1D6'];
        for (let n = 0; n < count; n++) {
          const ang = -Math.PI * (0.12 + Math.random() * 0.76);
          const sp = 150 + Math.random() * 340;
          this.particles.push({
            x: px + (Math.random() - 0.5) * carW * 0.55,
            y: py - carW * 0.42 + (Math.random() - 0.5) * carW * 0.2,
            vx: Math.cos(ang) * sp,
            vy: Math.sin(ang) * sp,
            life: 0.45 + Math.random() * 0.5,
            maxLife: 0.95,
            size: 1.6 + Math.random() * 2.4,
            color: colors[Math.floor(Math.random() * colors.length)],
            alpha: 1,
            gravity: 640,
            drag: 0.7,
            shape: Math.random() < 0.65 ? 'spark' : 'circle',
          });
        }
        const puffs = Math.round(8 * k);
        for (let n = 0; n < puffs; n++) {
          this.particles.push({
            x: px + (Math.random() - 0.5) * carW * 0.7,
            y: py - carW * 0.3 - Math.random() * carW * 0.25,
            vx: (Math.random() - 0.5) * 110,
            vy: -30 - Math.random() * 70,
            life: 0.6 + Math.random() * 0.45,
            maxLife: 1.05,
            size: 5 + Math.random() * 9,
            color: ev.fatal ? '#2C2D35' : '#3A3B44',
            alpha: 0.38,
            gravity: -24,
            drag: 1.6,
            shape: 'circle',
          });
        }
        break;
      }
      case 'nearMiss': {
        const side = ev.side >= 0 ? 1 : -1;
        const baseX = clamp(px + side * carW * 0.46, 12, this.view.w - 12);
        for (let n = 0; n < 5; n++) {
          this.particles.push({
            x: baseX + (Math.random() - 0.5) * 10,
            y: py - carW * (0.1 + Math.random() * 0.7),
            vx: side * (40 + Math.random() * 80),
            vy: -60 - Math.random() * 110,
            life: 0.22 + Math.random() * 0.12,
            maxLife: 0.34,
            size: 1.6 + Math.random() * 1.6,
            color: Math.random() < 0.5 ? '#FFD37A' : '#FFF1D6',
            alpha: 0.95,
            gravity: 0,
            drag: 1.2,
            shape: 'spark',
          });
        }
        break;
      }
      case 'nitroOn': {
        const burst = Math.round(18 * k);
        const colors = ['#8FE8FF', '#FFF1D6', '#FFB45E', '#D7F5FF'];
        for (let n = 0; n < burst; n++) {
          const dir = Math.random() < 0.5 ? -1 : 1;
          this.particles.push({
            x: px + (Math.random() - 0.5) * carW * 0.55,
            y: py - 2 + Math.random() * 12,
            vx: dir * (30 + Math.random() * 150),
            vy: 110 + Math.random() * 210,
            life: 0.28 + Math.random() * 0.22,
            maxLife: 0.5,
            size: 1.8 + Math.random() * 2.8,
            color: colors[Math.floor(Math.random() * colors.length)],
            alpha: 0.95,
            gravity: 80,
            drag: 1.2,
            shape: Math.random() < 0.6 ? 'spark' : 'circle',
          });
        }
        break;
      }
      case 'nitroOff': {
        for (let n = 0; n < 5; n++) {
          this.particles.push({
            x: px + (Math.random() - 0.5) * carW * 0.4,
            y: py + 4,
            vx: (Math.random() - 0.5) * 60,
            vy: 60 + Math.random() * 90,
            life: 0.35,
            maxLife: 0.35,
            size: 4 + Math.random() * 5,
            color: '#D8E2EA',
            alpha: 0.22,
            gravity: 0,
            drag: 1.8,
            shape: 'circle',
          });
        }
        break;
      }
    }
  }

  private updateFx(engine: Game, ps: PlayerScreen, dt: number): void {
    const px = ps.x;
    const py = ps.y;
    const carW = ps.width;

    // Tyre smoke while the car spins out after a fatal crash.
    if (engine.dying && dt > 0) {
      this.smokeTimer -= dt;
      if (this.smokeTimer <= 0) {
        this.smokeTimer = 0.045;
        const side = Math.random() < 0.5 ? -1 : 1;
        this.particles.push({
          x: px + side * carW * 0.34 + (Math.random() - 0.5) * 10,
          y: py - 4 - Math.random() * 8,
          vx: side * (25 + Math.random() * 55),
          vy: -22 - Math.random() * 40,
          life: 0.45 + Math.random() * 0.3,
          maxLife: 0.75,
          size: 5 + Math.random() * 8,
          color: '#D7D2CB',
          alpha: 0.26,
          gravity: -12,
          drag: 1.8,
          shape: 'circle',
        });
      }
    } else {
      this.smokeTimer = 0;
    }

    // Continuous nitro exhaust.
    if (engine.nitroActive && dt > 0) {
      this.exhaustTimer -= dt;
      if (this.exhaustTimer <= 0) {
        this.exhaustTimer = 0.032;
        const offX = (Math.random() < 0.5 ? -1 : 1) * carW * 0.13;
        const colors = ['#8FE8FF', '#FFF1D6', '#FFB45E'];
        this.particles.push({
          x: px + offX + (Math.random() - 0.5) * 4,
          y: py + 2 + Math.random() * 5,
          vx: offX * 1.2 + (Math.random() - 0.5) * 50,
          vy: 150 + Math.random() * 150,
          life: 0.24 + Math.random() * 0.16,
          maxLife: 0.4,
          size: 1.6 + Math.random() * 2.2,
          color: colors[Math.floor(Math.random() * colors.length)],
          alpha: 0.85,
          gravity: 60,
          drag: 1.2,
          shape: Math.random() < 0.5 ? 'spark' : 'circle',
        });
      }
    } else {
      this.exhaustTimer = 0;
    }

    const drag = Math.exp(-dt * 1.2);
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += p.gravity * dt;
      const d = Math.pow(drag, p.drag);
      p.vx *= d;
      p.vy *= d;
    }
    if (this.particles.length > 170) {
      this.particles.splice(0, this.particles.length - 170);
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= dt;
      if (p.life <= 0) this.popups.splice(i, 1);
    }
  }

  private drawEffects(ctx: CanvasRenderingContext2D, engine: Game): void {
    const { w, h, horizon } = this.view;

    // Particles.
    if (this.particles.length > 0) {
      ctx.lineCap = 'round';
      for (const p of this.particles) {
        const fade = clamp(p.life / p.maxLife, 0, 1);
        ctx.globalAlpha = p.alpha * (p.shape === 'spark' ? 1 : Math.min(1, fade * 1.5));
        ctx.fillStyle = p.color;
        if (p.shape === 'spark') {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = p.size;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.038, p.y - p.vy * 0.038);
          ctx.stroke();
        } else if (p.shape === 'rect') {
          ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size * 1.4);
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (0.55 + 0.45 * fade), 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    // Speed rush lines: faint wind at high speed, dense cyan streaks under nitro.
    const nitro = clamp(engine.nitroVisual, 0, 1);
    const speedNorm = clamp(engine.speedNow / NITRO_MAX_SPEED, 0, 1);
    const rush = this.reducedMotion ? nitro * 0.45 : nitro > 0.05 || speedNorm > 0.62 ? Math.max(speedNorm * speedNorm * 0.34, nitro) : 0;
    if (rush > 0.05) {
      const cx = w / 2;
      const cy = horizon + h * 0.02;
      const diag = Math.hypot(w, h);
      const lines = 28;
      const cold = nitro > 0.2;
      const baseAlpha = cold ? 0.3 * nitro + 0.06 * speedNorm : 0.16 * speedNorm * speedNorm;
      // Two batched strokes (thin/thick) instead of one stroke per line.
      const thin = new Path2D();
      const thick = new Path2D();
      for (let k = 0; k < lines; k++) {
        const ang = (k / lines) * TAU + 0.17;
        // Leave the central vanishing area clean: streaks live near the frame edges.
        const bias = Math.abs(Math.cos(ang)) > 0.55 ? 1.08 : 0.92;
        const speed = 2.1 + (k % 4) * 0.33 + nitro * 0.9;
        const phase = (this.time * speed + k * 0.37) % 1;
        const r0 = diag * (0.3 + phase * 0.56);
        const r1 = r0 + diag * (0.05 + 0.1 * phase) * bias;
        const path = k % 3 === 0 ? thick : thin;
        path.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0 * 1.16);
        path.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1 * 1.16);
      }
      ctx.lineCap = 'round';
      ctx.strokeStyle = cold ? 'rgb(186, 236, 255)' : 'rgb(255, 243, 220)';
      ctx.globalAlpha = clamp(baseAlpha, 0, 1);
      ctx.lineWidth = cold ? 1.5 : 1.1;
      ctx.stroke(thin);
      ctx.lineWidth = cold ? 2.4 : 1.9;
      ctx.stroke(thick);
      ctx.globalAlpha = 1;
    }

    // Nitro edge glow: cached radial vignette, cheap (one gradient fill).
    if (nitro > 0.03) {
      const key = `${w}x${h}`;
      if (!this.vignette || this.vignetteKey !== key) {
        const g = ctx.createRadialGradient(w / 2, h * 0.56, Math.min(w, h) * 0.34, w / 2, h * 0.56, Math.max(w, h) * 0.72);
        g.addColorStop(0, 'rgba(60, 170, 255, 0)');
        g.addColorStop(0.72, 'rgba(70, 180, 255, 0.1)');
        g.addColorStop(1, 'rgba(120, 215, 255, 0.42)');
        this.vignette = g;
        this.vignetteKey = key;
      }
      ctx.globalAlpha = nitro * 0.85;
      ctx.fillStyle = this.vignette;
      ctx.fillRect(-10, -10, w + 20, h + 20);
      ctx.globalAlpha = 1;
    }

    // Popups.
    if (this.popups.length > 0) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const p of this.popups) {
        const t = 1 - clamp(p.life / p.maxLife, 0, 1);
        const alpha = t > 0.68 ? Math.max(0, (1 - t) / 0.32) : 1;
        const scalePop = t < 0.16 ? 0.78 + 0.34 * easeOutCubic(t / 0.16) : 1.08 - 0.08 * easeOutCubic((t - 0.16) / 0.84);
        ctx.save();
        ctx.translate(p.x, p.y - easeOutCubic(t) * 42);
        ctx.scale(scalePop, scalePop);
        ctx.globalAlpha = alpha;
        ctx.font = `800 ${p.size}px ${FONT_DISPLAY}`;
        ctx.lineWidth = 5.5;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(11, 19, 28, 0.86)';
        ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, 0, 0);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    // Crash flash: one soft red-orange vignette, never a strobe.
    if (engine.crashFlash > 0.01) {
      const g = ctx.createRadialGradient(w / 2, h * 0.55, Math.min(w, h) * 0.3, w / 2, h * 0.55, Math.max(w, h) * 0.72);
      g.addColorStop(0, 'rgba(255, 90, 45, 0)');
      g.addColorStop(1, `rgba(255, 84, 42, ${0.38 * engine.crashFlash})`);
      ctx.fillStyle = g;
      ctx.fillRect(-20, -20, w + 40, h + 40);
    }
  }
}

// ---- shared path helpers ----------------------------------------------------

function addQuad(
  path: Path2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  x4: number,
  y4: number,
): void {
  path.moveTo(x1, y1);
  path.lineTo(x2, y2);
  path.lineTo(x3, y3);
  path.lineTo(x4, y4);
  path.closePath();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function mixLocal(a: RGB, b: RGB, t: number): RGB {
  return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
}

// Re-export for engine convenience without duplicating constants.
export { NITRO_MAX_SPEED };
export type { CssPalette, TrafficCar as RenderTrafficCar };
