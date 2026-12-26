import {
  COMBO_MAX,
  NITRO_MAX_SPEED,
  UNITS_TO_KMH,
  UNITS_TO_METERS,
  VISIBLE_SEGMENTS,
  SEG_LEN,
} from './config';
import { clamp, lerp } from './rng';

/** Rules that are pure and unit-tested. The engine only applies them. */

export function difficultyAt(distanceM: number): number {
  return clamp(distanceM / 3000, 0, 1);
}

/** World units the player must travel before the next traffic car spawns. */
export function spawnGapAt(distanceM: number): number {
  return lerp(2.45, 1.32, difficultyAt(distanceM));
}

/** Traffic speed in world units per second; r is uniform in [0, 1). */
export function trafficSpeedAt(distanceM: number, r: number): number {
  const d = difficultyAt(distanceM);
  return lerp(1.3 + r * 1.2, 1.55 + r * 1.45, d);
}

export function kmhFromUnits(speed: number): number {
  return Math.round(speed * UNITS_TO_KMH);
}

export function metersFromUnits(z: number): number {
  return Math.floor(z * UNITS_TO_METERS);
}

export function spawnDistanceAhead(): number {
  return VISIBLE_SEGMENTS * SEG_LEN - 0.8;
}

export function comboAfterNearMiss(combo: number): number {
  return Math.min(COMBO_MAX, combo + 1);
}

export function overtakeBonus(combo: number): number {
  return 100 * combo;
}

export function nearMissBonus(newCombo: number): number {
  return 150 * newCombo;
}

export function coinBonus(combo: number): number {
  return 25 * combo;
}

export function nitroCanStart(charge: number): boolean {
  return charge >= 20;
}

export function speedProgress(speed: number): number {
  return clamp(speed / NITRO_MAX_SPEED, 0, 1.2);
}

export function distanceScore(dz: number, nitroActive: boolean): number {
  return dz * UNITS_TO_METERS * (nitroActive ? 2 : 1);
}
