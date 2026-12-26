export type Tone = 'orange' | 'gold' | 'cream' | 'red';

export type FxEvent =
  | { type: 'popup'; text: string; tone: Tone }
  | { type: 'coin' }
  | { type: 'crash'; fatal: boolean }
  | { type: 'nitroOn' }
  | { type: 'nitroOff' }
  | { type: 'nearMiss'; side: number };

export interface TrafficCar {
  id: number;
  z: number;
  x: number;
  speed: number;
  color: number;
  kind: number;
  seed: number;
  hit: boolean;
}

export interface Coin {
  id: number;
  z: number;
  x: number;
  taken: boolean;
  seed: number;
}

export interface RunResult {
  score: number;
  distanceM: number;
  overtakes: number;
  nearMisses: number;
  maxCombo: number;
  coins: number;
  durationSec: number;
  zoneIndex: number;
}

export interface HudState {
  score: number;
  speedKmh: number;
  distanceM: number;
  hull: number;
  nitro: number;
  nitroActive: boolean;
  combo: number;
  comboTimer: number;
  zoneIndex: number;
  dying: boolean;
}

export interface Settings {
  sound: boolean;
  vibration: boolean;
  shake: boolean;
}

export type ScreenName = 'menu' | 'playing' | 'paused' | 'finish';
