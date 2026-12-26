import {
  ACCEL,
  COLLISION_DX,
  COLLISION_DZ,
  COMBO_COIN_EXTEND,
  COMBO_TIME,
  COAST_DECEL,
  DYING_TIME,
  LANES,
  LANE_COUNT,
  MAX_PLAYER_X,
  MAX_SPEED,
  MAX_TRAFFIC,
  NEAR_MISS_DX,
  NITRO_ACCEL,
  NITRO_COIN,
  NITRO_CRASH_LOSS,
  NITRO_DRAIN,
  NITRO_MAX_SPEED,
  NITRO_NEAR_MISS,
  SEG_LEN,
  START_HULL,
  START_SPEED,
  STEER_RATE,
  STEER_RESPONSE,
  UNITS_TO_METERS,
  VISIBLE_SEGMENTS,
  zoneIndexAt,
} from './config';
import { clamp } from './rng';
import {
  coinBonus,
  comboAfterNearMiss,
  distanceScore,
  kmhFromUnits,
  nearMissBonus,
  nitroCanStart,
  overtakeBonus,
  spawnDistanceAhead,
  spawnGapAt,
  trafficSpeedAt,
} from './scoring';
import { Renderer } from './renderer';
import { Track } from './track';
import type { Coin, FxEvent, HudState, RunResult, Settings, TrafficCar } from './types';

export type GamePhase = 'attract' | 'running' | 'dying' | 'over';

export type GameFeedback =
  | { type: 'coin' }
  | { type: 'nearMiss'; combo: number }
  | { type: 'crash'; fatal: boolean; hull: number }
  | { type: 'nitroStart' }
  | { type: 'nitroEnd' }
  | { type: 'nitroDeny' }
  | { type: 'zone'; zone: number };

export interface GameCallbacks {
  onFinish?: (result: RunResult) => void;
  onFeedback?: (feedback: GameFeedback) => void;
  onFrame?: (hud: HudState) => void;
}

const STEP = 1 / 120;
const MAX_FRAME_DT = 0.05;
const HIT_STOP_CRASH = 0.055;
const HIT_STOP_FATAL = 0.085;
const CRASH_SLOW_TIME = 1.15;
const CRASH_SLOW_FACTOR = 0.62;
const CRASH_SPEED_KEEP = 0.56;
const INVULN_TIME = 1.8;
/** Cars arriving closer together than this would leave no clean lane to steer into. */
const TRAFFIC_ARRIVAL_WINDOW = 0.78;
const COMBO_TIMER_CAP = COMBO_TIME + 1.5;
const COIN_ROW_STEP = 0.62;

/**
 * Simulation + main loop. Owns the run state, feeds the renderer and reports
 * discrete events (crash, near miss, finish) to the UI layer.
 */
export class Game {
  // ---- read by the renderer every frame
  track = new Track(1);
  playerZ = 0;
  playerX = 0;
  distanceM = 0;
  traffic: TrafficCar[] = [];
  coins: Coin[] = [];
  nitroActive = false;
  nitroVisual = 0;
  invulnTimer = 0;
  dying = false;
  endTimer = 0;
  trauma = 0;
  crashFlash = 0;
  steer = 0;
  settings: Settings;

  // ---- callbacks
  onFinish?: (result: RunResult) => void;
  onFeedback?: (feedback: GameFeedback) => void;
  onFrame?: (hud: HudState) => void;

  private phase: GamePhase = 'attract';
  private paused = false;
  private renderer: Renderer;

  private speed = 0;
  private score = 0;
  private hull = START_HULL;
  private nitro = 0;
  private combo = 1;
  private comboTimer = 0;
  private maxCombo = 1;
  private zone = 0;
  private slowTimer = 0;
  private hitStop = 0;
  private accumulator = 0;
  private runTime = 0;
  private overtakes = 0;
  private nearMisses = 0;
  private coinsCollected = 0;

  private keys = { left: false, right: false };
  private pointerSteer: number | null = null;

  private spawnAcc = 0;
  private nextSpawnGap = 2.2;
  private coinAcc = 0;
  private nextCoinGap = 2.6;
  private nextId = 1;

  private pendingFx: FxEvent[] = [];

  private attractTime = 0;
  private rafId = 0;
  private lastNow = 0;

  constructor(canvas: HTMLCanvasElement, settings: Settings, callbacks: GameCallbacks = {}) {
    this.settings = settings;
    this.onFinish = callbacks.onFinish;
    this.onFeedback = callbacks.onFeedback;
    this.onFrame = callbacks.onFrame;
    this.renderer = new Renderer(canvas);
    this.enterAttract(true);
  }

  // ------------------------------------------------------------------ lifecycle

  start(): void {
    if (this.rafId) return;
    this.lastNow = 0;
    this.rafId = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  resize(w: number, h: number, dpr: number): void {
    this.renderer.resize(w, h, dpr);
  }

  setFxScale(scale: number): void {
    this.renderer.setFxScale(scale);
  }

  setReducedMotion(reduced: boolean): void {
    this.renderer.setReducedMotion(reduced);
  }

  /** Current forward speed in world units per second (read by the renderer). */
  get speedNow(): number {
    return this.speed;
  }

  setSettings(settings: Settings): void {
    this.settings = settings;
  }

  get attract(): boolean {
    return this.phase === 'attract';
  }

  get getPhase(): GamePhase {
    return this.phase;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** True while the post-crash slowdown is active (used by the engine audio). */
  get isSlow(): boolean {
    return this.slowTimer > 0 || this.phase === 'dying';
  }

  startRun(): void {
    this.phase = 'running';
    this.paused = false;
    this.dying = false;
    this.endTimer = 0;
    this.track = new Track(randomSeed());

    // Camera sits behind the car, so the run starts a little way into the track.
    this.playerZ = 1.2;
    this.playerX = 0;
    this.steer = 0;
    this.distanceM = 0;
    this.score = 0;
    this.overtakes = 0;
    this.nearMisses = 0;
    this.coinsCollected = 0;
    this.maxCombo = 1;
    this.runTime = 0;

    this.speed = START_SPEED;
    this.hull = START_HULL;
    this.nitro = 0;
    this.nitroActive = false;
    this.nitroVisual = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.zone = 0;
    this.invulnTimer = 0;
    this.slowTimer = 0;

    this.trauma = 0;
    this.crashFlash = 0;
    this.hitStop = 0;
    this.accumulator = 0;

    this.keys.left = false;
    this.keys.right = false;
    this.pointerSteer = null;

    this.traffic = [];
    this.coins = [];
    this.pendingFx = [];
    this.nextId = 1;
    this.spawnAcc = 0;
    this.nextSpawnGap = spawnGapAt(0) * 0.85;
    this.coinAcc = 0;
    this.nextCoinGap = 2.4;

    this.lastNow = 0;
    this.ensureTrack();
  }

  toMenu(): void {
    this.enterAttract(false);
  }

  private enterAttract(initial: boolean): void {
    this.phase = 'attract';
    this.paused = false;
    this.dying = false;
    this.endTimer = 0;
    this.track = new Track(initial ? 20240607 : randomSeed());
    this.playerZ = 60 + Math.random() * 120;
    this.playerX = 0;
    this.steer = 0;
    this.speed = 0;
    this.distanceM = 720;
    this.traffic = [];
    this.coins = [];
    this.pendingFx = [];
    this.nitroActive = false;
    this.nitroVisual = 0;
    this.invulnTimer = 0;
    this.trauma = 0;
    this.crashFlash = 0;
    this.hitStop = 0;
    this.accumulator = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.attractTime = 0;
    this.keys.left = false;
    this.keys.right = false;
    this.pointerSteer = null;
    this.lastNow = 0;
    this.ensureTrack();
  }

  setPaused(paused: boolean): void {
    if (this.phase !== 'running' && this.phase !== 'dying') return;
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.keys.left = false;
      this.keys.right = false;
      this.pointerSteer = null;
      this.steer = 0;
    } else {
      this.lastNow = 0;
    }
  }

  // ---------------------------------------------------------------------- input

  setKey(side: 'left' | 'right', pressed: boolean): void {
    if (side === 'left') this.keys.left = pressed;
    else this.keys.right = pressed;
  }

  clearKeys(): void {
    this.keys.left = false;
    this.keys.right = false;
  }

  /** Drops keyboard + touch steering, e.g. when the window loses focus. */
  clearInput(): void {
    this.keys.left = false;
    this.keys.right = false;
    this.pointerSteer = null;
  }

  /** value in [-1, 1] or null to release steering to the keyboard. */
  setPointerSteer(value: number | null): void {
    this.pointerSteer = value === null ? null : clamp(value, -1, 1);
  }

  toggleNitro(): boolean {
    if (this.phase !== 'running' || this.paused) return false;
    if (this.nitroActive) {
      this.stopNitro();
      return false;
    }
    if (!nitroCanStart(this.nitro)) {
      this.onFeedback?.({ type: 'nitroDeny' });
      return false;
    }
    this.nitroActive = true;
    this.pushFx({ type: 'nitroOn' });
    this.trauma = Math.max(this.trauma, 0.1);
    this.onFeedback?.({ type: 'nitroStart' });
    return true;
  }

  private stopNitro(): void {
    if (!this.nitroActive) return;
    this.nitroActive = false;
    this.pushFx({ type: 'nitroOff' });
    this.onFeedback?.({ type: 'nitroEnd' });
  }

  // ------------------------------------------------------------------------ hud

  getHud(): HudState {
    return {
      score: Math.floor(this.score),
      speedKmh: kmhFromUnits(this.speed),
      distanceM: Math.floor(this.distanceM),
      hull: this.hull,
      nitro: this.nitro,
      nitroActive: this.nitroActive,
      combo: this.combo,
      comboTimer: clamp(this.comboTimer / COMBO_TIME, 0, 1),
      zoneIndex: zoneIndexAt(this.distanceM),
      dying: this.phase === 'dying' || this.phase === 'over',
    };
  }

  private buildResult(): RunResult {
    return {
      score: Math.floor(this.score),
      distanceM: Math.floor(this.distanceM),
      overtakes: this.overtakes,
      nearMisses: this.nearMisses,
      maxCombo: this.maxCombo,
      coins: this.coinsCollected,
      durationSec: Math.round(this.runTime * 10) / 10,
      zoneIndex: zoneIndexAt(this.distanceM),
    };
  }

  takeFxEvents(): FxEvent[] {
    if (this.pendingFx.length === 0) return [];
    const events = this.pendingFx;
    this.pendingFx = [];
    return events;
  }

  private pushFx(event: FxEvent): void {
    if (this.pendingFx.length >= 16) this.pendingFx.shift();
    this.pendingFx.push(event);
  }

  // ----------------------------------------------------------------------- loop

  private frame = (now: number): void => {
    this.rafId = requestAnimationFrame(this.frame);
    let dtReal = 0;
    if (this.lastNow > 0) dtReal = clamp((now - this.lastNow) / 1000, 0, MAX_FRAME_DT);
    this.lastNow = now;

    if (this.paused || this.phase === 'over') return;

    // Feel timers run on real time so hit-stop never stretches shake or flash.
    this.trauma = Math.max(0, this.trauma - dtReal * 1.55);
    this.crashFlash = Math.max(0, this.crashFlash - dtReal * 3.3);

    if (this.phase === 'attract') {
      this.updateAttract(dtReal);
    } else {
      // 'running' or 'dying'
      if (this.hitStop > 0) {
        this.hitStop = Math.max(0, this.hitStop - dtReal);
        // Visual ramp continues to settle during hit-stop.
        this.nitroVisual += clamp((this.nitroActive ? 1 : 0) - this.nitroVisual, -5 * dtReal, 5 * dtReal);
      } else {
        this.accumulator = Math.min(this.accumulator + dtReal, 0.1);
        let steps = 0;
        while (this.accumulator >= STEP && steps < 10) {
          if (this.phase === 'running') this.stepRunning(STEP);
          else this.stepDying(STEP);
          this.accumulator -= STEP;
          steps++;
          if ((this.phase as GamePhase) === 'over') break;
        }
        if (steps === 10) this.accumulator = 0;
      }
    }

    if ((this.phase as GamePhase) === 'over') return;
    this.renderer.render(this, dtReal);
    this.onFrame?.(this.getHud());
  };

  private updateAttract(dt: number): void {
    this.attractTime += dt;
    const cruise = 3.15;
    this.playerZ += cruise * dt;
    this.playerX = Math.sin(this.attractTime * 0.21) * 0.13 + Math.sin(this.attractTime * 0.47 + 1.2) * 0.035;
    this.steer = Math.cos(this.attractTime * 0.21) * 0.18;
    // Slow breathing between golden hour and dusk; never wraps, so colours never jump.
    this.distanceM = 720 + 500 * Math.sin(this.attractTime * 0.05 - 0.5);
    this.ensureTrack();
  }

  private ensureTrack(): void {
    this.track.ensure(Math.floor(this.playerZ / SEG_LEN) + VISIBLE_SEGMENTS + 6);
  }

  // ----------------------------------------------------------------- simulation

  private stepRunning(dt: number): void {
    this.runTime += dt;
    const prevPlayerZ = this.playerZ;

    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.slowTimer > 0) this.slowTimer = Math.max(0, this.slowTimer - dt);

    if (this.combo > 1) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 1;
        this.comboTimer = 0;
      }
    }

    // Steering: stick/keys target, pointer steering has priority while touched.
    const target = this.pointerSteer !== null ? this.pointerSteer : (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
    const response = target === 0 ? STEER_RESPONSE + 4 : STEER_RESPONSE;
    this.steer += clamp(target - this.steer, -response * dt, response * dt);
    const authority = STEER_RATE * (0.78 + 0.22 * clamp(this.speed / MAX_SPEED, 0, 1.15));
    const nextX = this.playerX + this.steer * authority * dt;
    this.playerX = nextX > MAX_PLAYER_X ? MAX_PLAYER_X : nextX < -MAX_PLAYER_X ? -MAX_PLAYER_X : nextX;

    // Nitro drains first; running dry switches the boost off in the same tick.
    if (this.nitroActive) {
      this.nitro = Math.max(0, this.nitro - NITRO_DRAIN * dt);
      if (this.nitro <= 0) this.stopNitro();
    }

    // Speed.
    let targetSpeed: number;
    if (this.nitroActive) targetSpeed = NITRO_MAX_SPEED;
    else if (this.slowTimer > 0) targetSpeed = MAX_SPEED * CRASH_SLOW_FACTOR;
    else targetSpeed = MAX_SPEED;

    if (this.speed < targetSpeed) {
      this.speed = Math.min(targetSpeed, this.speed + (this.nitroActive ? NITRO_ACCEL : ACCEL) * dt);
    } else if (this.speed > targetSpeed) {
      const decel = this.nitroActive ? NITRO_ACCEL : this.slowTimer > 0 ? COAST_DECEL * 1.5 : COAST_DECEL * 0.55;
      this.speed = Math.max(targetSpeed, this.speed - decel * dt);
    }

    const nvTarget = this.nitroActive ? 1 : 0;
    this.nitroVisual += clamp(nvTarget - this.nitroVisual, -5.5 * dt, 5.5 * dt);

    // Advance along the road.
    const dz = this.speed * dt;
    this.playerZ += dz;
    this.distanceM += dz * UNITS_TO_METERS;
    this.score += distanceScore(dz, this.nitroActive);
    this.ensureTrack();

    const zone = zoneIndexAt(this.distanceM);
    if (zone !== this.zone) {
      this.zone = zone;
      this.onFeedback?.({ type: 'zone', zone });
    }

    // Spawning uses distance travelled so density stays speed-independent.
    this.spawnAcc += dz;
    let guard = 0;
    while (this.spawnAcc >= this.nextSpawnGap && guard++ < 4) {
      this.spawnAcc -= this.nextSpawnGap;
      this.nextSpawnGap = spawnGapAt(this.distanceM) * (0.82 + Math.random() * 0.36);
      this.spawnTraffic();
    }

    this.coinAcc += dz;
    if (this.coinAcc >= this.nextCoinGap) {
      this.coinAcc = 0;
      this.nextCoinGap = 4.4 + Math.random() * 4.4;
      this.spawnCoinRow();
    }

    // Traffic movement, collisions and passes.
    for (let i = this.traffic.length - 1; i >= 0; i--) {
      const car = this.traffic[i];
      const zBefore = car.z - prevPlayerZ;
      car.z += car.speed * dt;
      const dzRel = car.z - this.playerZ;
      const dx = Math.abs(car.x - this.playerX);

      if (Math.abs(dzRel) < COLLISION_DZ && dx < COLLISION_DX && this.invulnTimer <= 0) {
        this.handleCrash();
        this.traffic.splice(i, 1);
        continue;
      }

      if (zBefore > 0 && dzRel <= 0) {
        this.resolvePass(car, dx);
        this.traffic.splice(i, 1);
        continue;
      }

      if (dzRel < -0.8) this.traffic.splice(i, 1);
    }

    // Coins.
    for (let i = this.coins.length - 1; i >= 0; i--) {
      const coin = this.coins[i];
      const dzRel = coin.z - this.playerZ;
      if (Math.abs(dzRel) < 0.2 && Math.abs(coin.x - this.playerX) < 0.19) {
        this.collectCoin();
        this.coins.splice(i, 1);
        continue;
      }
      if (dzRel < -0.15) this.coins.splice(i, 1);
    }
  }

  private stepDying(dt: number): void {
    this.endTimer -= dt;
    this.speed = Math.max(0, this.speed - 7.5 * dt);
    this.playerZ += this.speed * dt;
    this.ensureTrack();

    const dir = this.playerX >= 0 ? 1 : -1;
    this.playerX = clamp(this.playerX + dir * 0.5 * dt, -MAX_PLAYER_X - 0.08, MAX_PLAYER_X + 0.08);
    this.steer += clamp(dir * 0.8 - this.steer, -9 * dt, 9 * dt);
    this.nitroVisual = Math.max(0, this.nitroVisual - 4 * dt);

    for (let i = this.traffic.length - 1; i >= 0; i--) {
      const car = this.traffic[i];
      car.z += car.speed * dt;
      if (car.z - this.playerZ < -0.8) this.traffic.splice(i, 1);
    }
    for (let i = this.coins.length - 1; i >= 0; i--) {
      if (this.coins[i].z - this.playerZ < -0.15) this.coins.splice(i, 1);
    }

    if (this.endTimer <= 0) {
      this.endTimer = 0;
      this.phase = 'over';
      this.pendingFx = [];
      this.onFinish?.(this.buildResult());
    }
  }

  // -------------------------------------------------------------------- spawning

  private spawnTraffic(): void {
    if (this.traffic.length >= MAX_TRAFFIC) return;
    const z = this.playerZ + spawnDistanceAhead();
    const roll = Math.random();
    const kind = roll < 0.46 ? 0 : roll < 0.72 ? 1 : roll < 0.92 ? 2 : 3;
    const speed = trafficSpeedAt(this.distanceM, Math.random());

    // Predict arrival times at race pace: two cars in different lanes that reach the
    // player within this window would narrow the road to a single corridor (or none).
    const arrivalOf = (dz: number, v: number) => dz / Math.max(0.9, MAX_SPEED - v);
    const tNew = arrivalOf(z - this.playerZ, speed);
    const blocked = new Set<number>();
    for (const car of this.traffic) {
      const dz = car.z - this.playerZ;
      if (dz < -0.6) continue;
      if (Math.abs(arrivalOf(dz, car.speed) - tNew) > TRAFFIC_ARRIVAL_WINDOW) continue;
      for (let l = 0; l < LANE_COUNT; l++) {
        if (Math.abs(car.x - LANES[l]) < 0.24) blocked.add(l);
      }
    }
    // Never saturate all three lanes in one arrival window: keep one clean corridor.
    if (blocked.size >= LANE_COUNT - 1) return;

    const free: number[] = [];
    for (let l = 0; l < LANE_COUNT; l++) if (!blocked.has(l)) free.push(l);
    const lane = free[Math.floor(Math.random() * free.length)];

    this.traffic.push({
      id: this.nextId++,
      z,
      x: LANES[lane],
      speed,
      color: Math.floor(Math.random() * 8),
      kind,
      seed: Math.random(),
      hit: false,
    });
  }

  private spawnCoinRow(): void {
    const z0 = this.playerZ + spawnDistanceAhead() - 0.15;
    const lanes = [0, 1, 2].sort(() => Math.random() - 0.5);
    let lane = -1;
    for (const l of lanes) {
      const x = LANES[l];
      const busy = this.traffic.some((car) => Math.abs(car.z - z0) < 2.3 && Math.abs(car.x - x) < 0.24);
      if (!busy) {
        lane = l;
        break;
      }
    }
    if (lane < 0) return;

    const count = 3 + Math.floor(Math.random() * 3);
    const x = LANES[lane];
    for (let k = 0; k < count; k++) {
      this.coins.push({
        id: this.nextId++,
        z: z0 + k * COIN_ROW_STEP,
        x,
        taken: false,
        seed: Math.random(),
      });
    }
  }

  // --------------------------------------------------------------------- events

  private resolvePass(car: TrafficCar, dx: number): void {
    this.overtakes++;
    if (dx >= COLLISION_DX && dx < NEAR_MISS_DX) {
      this.combo = comboAfterNearMiss(this.combo);
      this.comboTimer = COMBO_TIME;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.score += nearMissBonus(this.combo);
      this.nitro = Math.min(100, this.nitro + NITRO_NEAR_MISS);
      this.nearMisses++;
      this.pushFx({ type: 'popup', text: `ВПЛОТНУЮ ×${this.combo}`, tone: 'gold' });
      this.pushFx({ type: 'nearMiss', side: car.x - this.playerX });
      this.onFeedback?.({ type: 'nearMiss', combo: this.combo });
    } else {
      this.score += overtakeBonus(this.combo);
    }
  }

  private collectCoin(): void {
    this.coinsCollected++;
    this.score += coinBonus(this.combo);
    this.nitro = Math.min(100, this.nitro + NITRO_COIN);
    if (this.combo > 1) this.comboTimer = Math.min(COMBO_TIMER_CAP, this.comboTimer + COMBO_COIN_EXTEND);
    this.pushFx({ type: 'coin' });
    this.onFeedback?.({ type: 'coin' });
  }

  private handleCrash(): void {
    this.combo = 1;
    this.comboTimer = 0;
    this.hull = Math.max(0, this.hull - 1);
    this.nitro = Math.max(0, this.nitro - NITRO_CRASH_LOSS);
    if (this.nitroActive) this.stopNitro();

    const fatal = this.hull <= 0;
    this.invulnTimer = INVULN_TIME;
    this.slowTimer = fatal ? 0 : CRASH_SLOW_TIME;
    this.speed *= CRASH_SPEED_KEEP;
    this.crashFlash = 1;
    this.hitStop = fatal ? HIT_STOP_FATAL : HIT_STOP_CRASH;
    this.trauma = Math.min(1, Math.max(this.trauma, fatal ? 0.92 : 0.62));
    this.accumulator = 0;

    this.pushFx({ type: 'crash', fatal });
    this.onFeedback?.({ type: 'crash', fatal, hull: this.hull });

    if (fatal) {
      this.phase = 'dying';
      this.dying = true;
      this.endTimer = DYING_TIME;
      this.steer = this.playerX >= 0 ? 1 : -1;
    }
  }
}

function randomSeed(): number {
  return (Math.random() * 0xffffffff) >>> 0;
}
