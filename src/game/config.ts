import { clamp, lerp } from './rng';

/** World geometry. One unit is roughly 12 metres of road. */
export const ROAD_WIDTH = 1;
export const HALF_ROAD = ROAD_WIDTH / 2;
export const RUMBLE_WIDTH = 0.045;
export const SEG_LEN = 0.14;
export const CAM_HEIGHT = 0.62;
export const CAM_FOLLOW = 0.72;
export const TERRAIN_HALF = 5.5;

export const LANE_DIVIDER = ROAD_WIDTH / 6;
export const LANES = [-ROAD_WIDTH / 3, 0, ROAD_WIDTH / 3] as const;
export const LANE_COUNT = LANES.length;

export const CAR_WIDTH = 0.21;
export const COLLISION_DX = 0.19;
export const COLLISION_DZ = 0.31;
export const NEAR_MISS_DX = 0.37;
export const MAX_PLAYER_X = HALF_ROAD - CAR_WIDTH / 2 + 0.005;

export const START_SPEED = 2.45;
export const MAX_SPEED = 5.65;
export const NITRO_MAX_SPEED = 7.75;
export const ACCEL = 0.86;
export const NITRO_ACCEL = 3.1;
export const COAST_DECEL = 1.35;
export const STEER_RATE = 0.74;
export const STEER_RESPONSE = 14;

export const VISIBLE_SEGMENTS = 100;
export const UNITS_TO_METERS = 12;
export const UNITS_TO_KMH = UNITS_TO_METERS * 3.6;

export const START_HULL = 3;
export const DYING_TIME = 0.95;
export const COMBO_MAX = 5;
export const COMBO_TIME = 5.5;
export const COMBO_COIN_EXTEND = 1.15;
export const NITRO_MIN_START = 20;
export const NITRO_DRAIN = 25;
export const NITRO_NEAR_MISS = 15;
export const NITRO_COIN = 6;
export const NITRO_CRASH_LOSS = 24;

export const MAX_TRAFFIC = 15;
export const TRAFFIC_WIDTH = 0.2;

export const ZONE_STARTS_M = [0, 900, 2300] as const;
export const ZONE_FADE_M = 190;
export const ZONE_NAMES = ['ЗОЛОТОЙ ЧАС', 'СУМЕРКИ', 'НОЧЬ'] as const;

export type RGB = readonly [number, number, number];

export interface Palette {
  skyTop: RGB;
  skyMid: RGB;
  skyLow: RGB;
  sunCore: RGB;
  sunGlow: RGB;
  ridgeFar: RGB;
  ridgeNear: RGB;
  skyline: RGB;
  cloud: RGB;
  haze: RGB;
  groundBase: RGB;
  groundA: RGB;
  groundB: RGB;
  roadA: RGB;
  roadB: RGB;
  rumbleA: RGB;
  rumbleB: RGB;
  lane: RGB;
  palmLeaf: RGB;
  palmTrunk: RGB;
  postBody: RGB;
  postReflect: RGB;
  lampPole: RGB;
  lampGlow: RGB;
  fog: RGB;
  night: number;
  starAlpha: number;
  cityLights: number;
  sunOffset: number;
  sunRadius: number;
  sunStripes: number;
}

const PALETTE_COLOR_KEYS = [
  'skyTop',
  'skyMid',
  'skyLow',
  'sunCore',
  'sunGlow',
  'ridgeFar',
  'ridgeNear',
  'skyline',
  'cloud',
  'haze',
  'groundBase',
  'groundA',
  'groundB',
  'roadA',
  'roadB',
  'rumbleA',
  'rumbleB',
  'lane',
  'palmLeaf',
  'palmTrunk',
  'postBody',
  'postReflect',
  'lampPole',
  'lampGlow',
  'fog',
] as const;

const PALETTE_NUMBER_KEYS = [
  'night',
  'starAlpha',
  'cityLights',
  'sunOffset',
  'sunRadius',
  'sunStripes',
] as const;

function hex(h: string): RGB {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const GOLDEN: Palette = {
  skyTop: hex('#1C3A5E'),
  skyMid: hex('#D96C57'),
  skyLow: hex('#FFD28A'),
  sunCore: hex('#FFF3D1'),
  sunGlow: hex('#FFB45E'),
  ridgeFar: hex('#B4675F'),
  ridgeNear: hex('#743D4D'),
  skyline: hex('#4D2B3F'),
  cloud: hex('#FFE0B8'),
  haze: hex('#FFC27F'),
  groundBase: hex('#2C5E5C'),
  groundA: hex('#1F4E52'),
  groundB: hex('#24575A'),
  roadA: hex('#242A33'),
  roadB: hex('#282E38'),
  rumbleA: hex('#F3E2C7'),
  rumbleB: hex('#E8552F'),
  lane: hex('#F3E2C7'),
  palmLeaf: hex('#0F3438'),
  palmTrunk: hex('#0B292D'),
  postBody: hex('#F3E2C7'),
  postReflect: hex('#FF7A45'),
  lampPole: hex('#112C33'),
  lampGlow: hex('#FFD27A'),
  fog: hex('#F4A96F'),
  night: 0,
  starAlpha: 0,
  cityLights: 0,
  sunOffset: 0.155,
  sunRadius: 0.155,
  sunStripes: 1,
};

const DUSK: Palette = {
  skyTop: hex('#13254A'),
  skyMid: hex('#8B4467'),
  skyLow: hex('#F58D5E'),
  sunCore: hex('#FFD7A3'),
  sunGlow: hex('#FF8150'),
  ridgeFar: hex('#6C3C5B'),
  ridgeNear: hex('#3C2648'),
  skyline: hex('#281E3A'),
  cloud: hex('#C67A82'),
  haze: hex('#E68062'),
  groundBase: hex('#24484C'),
  groundA: hex('#17393F'),
  groundB: hex('#1C4147'),
  roadA: hex('#20242D'),
  roadB: hex('#232832'),
  rumbleA: hex('#EFD8BA'),
  rumbleB: hex('#E34C2D'),
  lane: hex('#EFD8BA'),
  palmLeaf: hex('#0B252C'),
  palmTrunk: hex('#081D23'),
  postBody: hex('#E8D2B4'),
  postReflect: hex('#FF8650'),
  lampPole: hex('#0B1F2A'),
  lampGlow: hex('#FFC66E'),
  fog: hex('#B25A64'),
  night: 0.55,
  starAlpha: 0.35,
  cityLights: 0.55,
  sunOffset: 0.045,
  sunRadius: 0.15,
  sunStripes: 0.8,
};

const NIGHT: Palette = {
  skyTop: hex('#050A17'),
  skyMid: hex('#0B1A33'),
  skyLow: hex('#1B3654'),
  sunCore: hex('#F4ECD6'),
  sunGlow: hex('#79A6CC'),
  ridgeFar: hex('#10243C'),
  ridgeNear: hex('#0B182B'),
  skyline: hex('#07111E'),
  cloud: hex('#294766'),
  haze: hex('#193653'),
  groundBase: hex('#122E38'),
  groundA: hex('#0E2832'),
  groundB: hex('#122D37'),
  roadA: hex('#181C25'),
  roadB: hex('#1B202A'),
  rumbleA: hex('#E8D8BD'),
  rumbleB: hex('#D9462D'),
  lane: hex('#E8D8BD'),
  palmLeaf: hex('#07151D'),
  palmTrunk: hex('#051118'),
  postBody: hex('#D8C7AA'),
  postReflect: hex('#FF7E4A'),
  lampPole: hex('#152A36'),
  lampGlow: hex('#FFD27F'),
  fog: hex('#0F233B'),
  night: 1,
  starAlpha: 1,
  cityLights: 1,
  sunOffset: 0.20,
  sunRadius: 0.115,
  sunStripes: 0.08,
};

const ZONE_PALETTES: readonly Palette[] = [GOLDEN, DUSK, NIGHT];

export function zoneIndexAt(distanceM: number): number {
  if (distanceM < ZONE_STARTS_M[1]) return 0;
  if (distanceM < ZONE_STARTS_M[2]) return 1;
  return 2;
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
}

export function blendPalette(a: Palette, b: Palette, t: number): Palette {
  const out = { ...a } as Palette;
  for (const key of PALETTE_COLOR_KEYS) {
    out[key] = mixRgb(a[key], b[key], t);
  }
  for (const key of PALETTE_NUMBER_KEYS) {
    out[key] = lerp(a[key], b[key], t);
  }
  return out;
}

export function paletteAt(distanceM: number): Palette {
  const zone = zoneIndexAt(distanceM);
  if (zone === 0) return GOLDEN;
  const start = ZONE_STARTS_M[zone];
  const t = clamp((distanceM - start) / ZONE_FADE_M, 0, 1);
  return blendPalette(ZONE_PALETTES[zone - 1], ZONE_PALETTES[zone], t);
}

export function paletteForZone(zone: number): Palette {
  return ZONE_PALETTES[clamp(zone, 0, ZONE_PALETTES.length - 1)];
}

export function rgb(c: RGB, alpha = 1): string {
  return alpha >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

export function shade(c: RGB, amount: number): RGB {
  if (amount >= 0) {
    return [
      Math.round(c[0] + (255 - c[0]) * amount),
      Math.round(c[1] + (255 - c[1]) * amount),
      Math.round(c[2] + (255 - c[2]) * amount),
    ];
  }
  const k = 1 + amount;
  return [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k)];
}
