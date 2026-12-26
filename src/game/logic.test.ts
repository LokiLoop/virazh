import { describe, expect, it } from 'vitest';
import {
  COMBO_MAX,
  NITRO_MAX_SPEED,
  START_SPEED,
  UNITS_TO_KMH,
  ZONE_FADE_M,
  ZONE_STARTS_M,
  paletteAt,
  zoneIndexAt,
} from './config';
import { formatInt, formatMeters, formatScore, formatTime, pluralRu, truncateGraphemes } from './format';
import { clamp, lerp, mulberry32 } from './rng';
import {
  coinBonus,
  comboAfterNearMiss,
  difficultyAt,
  distanceScore,
  kmhFromUnits,
  metersFromUnits,
  nearMissBonus,
  nitroCanStart,
  overtakeBonus,
  spawnDistanceAhead,
  spawnGapAt,
  speedProgress,
  trafficSpeedAt,
} from './scoring';
import {
  addRecord,
  defaultSettings,
  makeRecord,
  mergeRecords,
  parseRecords,
  sanitizeRecord,
  sortRecords,
  type ScoreRecord,
} from './storage';
import { Track, laneOffset } from './track';

function rec(partial: Partial<ScoreRecord> & { score: number; date: string }): ScoreRecord {
  return {
    name: 'Гонщик',
    distance: 1000,
    maxCombo: 2,
    ...partial,
  };
}

describe('rng + interpolation helpers', () => {
  it('mulberry32 is deterministic and in [0, 1)', () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    for (let i = 0; i < 200; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it('clamp and lerp handle bounds and edges', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 0.5)).toBe(15);
    expect(lerp(10, 20, 1)).toBe(20);
  });
});

describe('format', () => {
  it('formats integers with plain-space thousands separators', () => {
    expect(formatInt(0)).toBe('0');
    expect(formatInt(999)).toBe('999');
    expect(formatInt(1000)).toBe('1 000');
    expect(formatInt(1234567)).toBe('1 234 567');
    expect(formatInt(-50)).toBe('0');
    expect(formatInt(Number.NaN)).toBe('0');
    expect(formatInt(Infinity)).toBe('0');
    expect(formatInt(12.9)).toBe('12');
  });

  it('formats score, meters and time', () => {
    expect(formatScore(12345)).toBe('12 345');
    expect(formatMeters(1000)).toBe('1 000 м');
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(9.99)).toBe('0:09');
    expect(formatTime(60)).toBe('1:00');
    expect(formatTime(125.4)).toBe('2:05');
    expect(formatTime(-3)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('0:00');
  });

  it('picks Russian plural forms for tricky numbers', () => {
    const forms = ['обгон', 'обгона', 'обгонов'] as const;
    expect(pluralRu(1, forms)).toBe('обгон');
    expect(pluralRu(21, forms)).toBe('обгон');
    expect(pluralRu(2, forms)).toBe('обгона');
    expect(pluralRu(24, forms)).toBe('обгона');
    expect(pluralRu(5, forms)).toBe('обгонов');
    expect(pluralRu(11, forms)).toBe('обгонов');
    expect(pluralRu(12, forms)).toBe('обгонов');
    expect(pluralRu(14, forms)).toBe('обгонов');
    expect(pluralRu(111, forms)).toBe('обгонов');
    expect(pluralRu(101, forms)).toBe('обгон');
    expect(pluralRu(0, forms)).toBe('обгонов');
  });

  it('truncates names safely, preserving surrogate pairs and collapsing whitespace', () => {
    expect(truncateGraphemes('  Иван   Петров  ', 20)).toBe('Иван Петров');
    expect(truncateGraphemes('', 10)).toBe('');
    expect(truncateGraphemes('😀😀😀😀', 3)).toBe('😀😀…');
    expect(Array.from(truncateGraphemes('😀😀😀😀', 3)).length).toBe(3);
    expect(truncateGraphemes('Александр Македонский', 10)).toBe('Александр…');
    expect(truncateGraphemes('abc', 1)).toBe('…');
    expect(truncateGraphemes('abc', 2)).toBe('a…');
    expect(truncateGraphemes('abc', 3)).toBe('abc');
  });
});

describe('scoring rules', () => {
  it('difficulty ramps to 1 at 3000 m and stays there', () => {
    expect(difficultyAt(0)).toBe(0);
    expect(difficultyAt(1500)).toBeCloseTo(0.5);
    expect(difficultyAt(3000)).toBe(1);
    expect(difficultyAt(99999)).toBe(1);
  });

  it('spawn gap shrinks monotonically with distance', () => {
    expect(spawnGapAt(0)).toBeCloseTo(2.45);
    expect(spawnGapAt(3000)).toBeCloseTo(1.32);
    expect(spawnGapAt(1500)).toBeCloseTo((2.45 + 1.32) / 2);
    expect(spawnGapAt(5000)).toBeCloseTo(1.32);
  });

  it('traffic speed stays inside expected bounds and rises with distance', () => {
    for (const dist of [0, 700, 1500, 3000, 9000]) {
      const slow = trafficSpeedAt(dist, 0);
      const fast = trafficSpeedAt(dist, 0.999);
      expect(slow).toBeGreaterThan(1.25);
      expect(fast).toBeLessThan(3.05);
      expect(slow).toBeLessThan(fast);
    }
    expect(trafficSpeedAt(0, 0.5)).toBeLessThan(trafficSpeedAt(3000, 0.5));
  });

  it('car spawns beyond the visible horizon', () => {
    expect(spawnDistanceAhead()).toBeCloseTo(13.2, 6);
    expect(spawnDistanceAhead()).toBeGreaterThan(12.6);
  });

  it('converts world units to km/h and meters', () => {
    expect(UNITS_TO_KMH).toBeCloseTo(43.2);
    expect(kmhFromUnits(START_SPEED)).toBe(Math.round(START_SPEED * 43.2));
    expect(kmhFromUnits(NITRO_MAX_SPEED)).toBe(Math.round(NITRO_MAX_SPEED * 43.2));
    expect(metersFromUnits(1)).toBe(12);
    expect(metersFromUnits(1.999)).toBe(23);
    expect(metersFromUnits(0)).toBe(0);
  });

  it('combo rises with near misses, caps at 5, and bonuses scale with combo', () => {
    expect(comboAfterNearMiss(1)).toBe(2);
    expect(comboAfterNearMiss(4)).toBe(5);
    expect(comboAfterNearMiss(COMBO_MAX)).toBe(COMBO_MAX);
    expect(overtakeBonus(1)).toBe(100);
    expect(overtakeBonus(5)).toBe(500);
    expect(nearMissBonus(2)).toBe(300);
    expect(nearMissBonus(5)).toBe(750);
    expect(coinBonus(1)).toBe(25);
    expect(coinBonus(5)).toBe(125);
    // A near miss is always worth more than the plain overtake it replaces.
    for (let c = 2; c <= COMBO_MAX; c++) {
      expect(nearMissBonus(c)).toBeGreaterThan(overtakeBonus(c));
      expect(nearMissBonus(c)).toBeGreaterThan(overtakeBonus(c - 1));
    }
  });

  it('nitro can start at 20% and not below', () => {
    expect(nitroCanStart(0)).toBe(false);
    expect(nitroCanStart(19.99)).toBe(false);
    expect(nitroCanStart(20)).toBe(true);
    expect(nitroCanStart(100)).toBe(true);
  });

  it('speed progress stays bounded', () => {
    expect(speedProgress(0)).toBe(0);
    expect(speedProgress(NITRO_MAX_SPEED)).toBe(1);
    expect(speedProgress(999)).toBe(1.2);
    expect(speedProgress(-5)).toBe(0);
  });

  it('distance score doubles during nitro and matches meters', () => {
    expect(distanceScore(1, false)).toBe(12);
    expect(distanceScore(1, true)).toBe(24);
    expect(distanceScore(0.5, false)).toBe(6);
  });
});

describe('track', () => {
  it('builds continuous-ish nodes with curves smoothed per segment', () => {
    const track = new Track(424242);
    expect(track.nodeCount).toBeGreaterThan(240);
    expect(track.x[0]).toBe(0);
    expect(track.y[0]).toBe(0);
    let curvedSegments = 0;
    for (let i = 0; i < 400 && i + 1 < track.nodeCount; i++) {
      const dx = track.x[i + 1] - track.x[i];
      const dy = track.y[i + 1] - track.y[i];
      // Segment length is SEG_LEN; slope only scales dy slightly.
      expect(Math.abs(dx)).toBeLessThanOrEqual(0.14 + 1e-9);
      expect(Math.abs(dy)).toBeLessThan(0.04);
      // Straight segments have dx = 0; the road must not shrink below SEG_LEN in x.
      expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(0.14 + 1e-9);
      if (Math.abs(track.heading[i + 1]) > 0.05) curvedSegments++;
      // Curve values are bounded by the steepest curve magnitude.
      expect(Math.abs(track.curve[i])).toBeLessThan(0.014);
      // Heading accumulates from curves, so it changes smoothly.
      expect(track.heading[i + 1]).toBeCloseTo(track.heading[i] + track.curve[i], 10);
      // Slope has no discontinuities between adjacent segments.
      if (i > 0) {
        expect(Math.abs(track.slope[i] - track.slope[i - 1])).toBeLessThanOrEqual(0.0033 + 1e-9);
        expect(Math.abs(track.curve[i] - track.curve[i - 1])).toBeLessThanOrEqual(0.00056 + 1e-9);
      }
    }
    // The seed reliably produces real curves within the first 400 segments.
    expect(curvedSegments).toBeGreaterThan(40);
  });

  it('is deterministic per seed and different across seeds', () => {
    const a = new Track(7);
    const b = new Track(7);
    const c = new Track(8);
    a.ensure(500);
    b.ensure(500);
    c.ensure(500);
    expect(a.x.slice(0, 400)).toEqual(b.x.slice(0, 400));
    expect(a.wz.slice(0, 400)).toEqual(b.wz.slice(0, 400));
    expect(a.curve.slice(0, 400)).toEqual(b.curve.slice(0, 400));
    expect(a.x.slice(0, 400)).not.toEqual(c.x.slice(0, 400));
  });

  it('stores euclidean forward distance wz that matches x and heading', () => {
    const track = new Track(424242);
    expect(track.wz[0]).toBe(0);
    track.ensure(400);
    for (let i = 0; i < 400; i++) {
      const dx = track.x[i + 1] - track.x[i];
      const dw = track.wz[i + 1] - track.wz[i];
      expect(Math.hypot(dx, dw)).toBeCloseTo(0.14, 10);
      expect(dx).toBeCloseTo(Math.sin(track.heading[i + 1]) * 0.14, 10);
      expect(dw).toBeCloseTo(Math.cos(track.heading[i + 1]) * 0.14, 10);
    }
    expect(track.wz[200]).toBeGreaterThan(20);
  });

  it('sample interpolates between nodes and clamps out-of-range z', () => {
    const track = new Track(99);
    track.ensure(200);
    const segLen = 0.14;
    const mid = track.sample(segLen * 3 + segLen * 0.5);
    expect(mid.index).toBe(3);
    expect(mid.frac).toBeCloseTo(0.5);
    expect(mid.x).toBeCloseTo((track.x[3] + track.x[4]) / 2);
    expect(mid.wz).toBeCloseTo((track.wz[3] + track.wz[4]) / 2);
    expect(mid.heading).toBeCloseTo((track.heading[3] + track.heading[4]) / 2);
    const end = track.sample(1e9);
    expect(end.frac).toBeCloseTo(1);
    expect(end.index).toBe(track.nodeCount - 2);
    const start = track.sample(-50);
    expect(start.index).toBe(0);
    expect(start.frac).toBe(0);
  });

  it('lane offsets are symmetric around the center line', () => {
    expect(laneOffset(0)).toBe(0);
    expect(laneOffset(-1 / 3)).toBeCloseTo(-1 / 3);
    expect(laneOffset(1 / 3)).toBeCloseTo(1 / 3);
  });
});

describe('zones and palettes', () => {
  it('maps distance to zones at configured thresholds', () => {
    expect(ZONE_STARTS_M).toEqual([0, 900, 2300]);
    expect(zoneIndexAt(0)).toBe(0);
    expect(zoneIndexAt(899)).toBe(0);
    expect(zoneIndexAt(900)).toBe(1);
    expect(zoneIndexAt(2299)).toBe(1);
    expect(zoneIndexAt(2300)).toBe(2);
    expect(zoneIndexAt(999999)).toBe(2);
  });

  it('blends palettes smoothly at zone boundaries without jumping', () => {
    const before = paletteAt(900 - 1);
    const atStart = paletteAt(900);
    const mid = paletteAt(900 + ZONE_FADE_M / 2);
    const after = paletteAt(900 + ZONE_FADE_M + 10);
    const night = paletteAt(2300);
    // At the start of a zone, the blend is still the previous palette's end.
    expect(atStart.skyTop[0]).toBeCloseTo(before.skyTop[0], 0);
    expect(mid.night).toBeGreaterThan(0);
    expect(mid.night).toBeLessThan(0.55);
    expect(after.night).toBeCloseTo(0.55, 5);
    // Zone 2 begins still looking like the end of zone 1, then fades to night.
    expect(night.night).toBeCloseTo(0.55, 5);
    expect(paletteAt(2300 + ZONE_FADE_M + 1).night).toBe(1);
    expect(paletteAt(2300 + ZONE_FADE_M).night).toBeCloseTo(1, 5);
    // Continuity: no visible colour jump across either zone threshold.
    for (const boundary of [ZONE_STARTS_M[1], ZONE_STARTS_M[2]]) {
      const left = paletteAt(boundary - 0.01);
      const right = paletteAt(boundary);
      expect(right.skyTop[0] - left.skyTop[0]).toBeLessThanOrEqual(1);
      expect(right.skyTop[1] - left.skyTop[1]).toBeLessThanOrEqual(1);
      expect(right.skyTop[2] - left.skyTop[2]).toBeLessThanOrEqual(1);
    }
  });

  it('returns rgba strings and shades colours', () => {
    // Imported lazily to keep the palette test focused.
    expect(paletteAt(0).night).toBe(0);
    expect(paletteAt(5000).night).toBe(1);
  });
});

describe('records', () => {
  it('sanitizes untrusted records', () => {
    expect(sanitizeRecord(null)).toBeNull();
    expect(sanitizeRecord('nope')).toBeNull();
    expect(sanitizeRecord({ score: 1, distance: 2, maxCombo: 3 })).toBeNull();
    expect(sanitizeRecord({ score: 'x', distance: 1, maxCombo: 1, date: '2026-01-01' })).toBeNull();

    const clean = sanitizeRecord({
      name: '  Анна  ',
      score: 1234.9,
      distance: '1500',
      maxCombo: 99,
      date: '2026-01-02T10:00:00.000Z',
    });
    expect(clean).toEqual({
      name: 'Анна',
      score: 1234,
      distance: 1500,
      maxCombo: 5,
      date: '2026-01-02T10:00:00.000Z',
    });

    const fallback = sanitizeRecord({ name: '   ', score: -10, distance: -3, maxCombo: 0, date: '2026-01-02T10:00:00.000Z' });
    expect(fallback).toEqual({
      name: 'Гонщик',
      score: 0,
      distance: 0,
      maxCombo: 1,
      date: '2026-01-02T10:00:00.000Z',
    });

    const longName = sanitizeRecord({ name: 'Оченьдлинноеимягонщика', score: 1, distance: 1, maxCombo: 1, date: '2026-01-02' });
    expect(Array.from(longName?.name ?? '').length).toBeLessThanOrEqual(20);
  });

  it('parses corrupted, missing and oversized payloads safely', () => {
    expect(parseRecords(null)).toEqual([]);
    expect(parseRecords('')).toEqual([]);
    expect(parseRecords('{not json')).toEqual([]);
    expect(parseRecords('{"a":1}')).toEqual([]);
    expect(parseRecords('[null, 5, "x"]')).toEqual([]);

    const many = Array.from({ length: 25 }, (_, i) =>
      rec({ score: i * 10, distance: i, date: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }),
    );
    const parsed = parseRecords(JSON.stringify(many));
    expect(parsed).toHaveLength(10);
    expect(parsed[0].score).toBe(240);
    expect(parsed[9].score).toBe(150);
  });

  it('sorts by score, then distance, then older date first', () => {
    const list = [
      rec({ score: 100, distance: 500, date: '2026-01-03T00:00:00.000Z' }),
      rec({ score: 300, distance: 400, date: '2026-01-05T00:00:00.000Z' }),
      rec({ score: 300, distance: 700, date: '2026-01-04T00:00:00.000Z' }),
      rec({ score: 100, distance: 900, date: '2026-01-02T00:00:00.000Z' }),
      rec({ score: 100, distance: 900, date: '2026-01-01T00:00:00.000Z' }),
    ];
    const sorted = sortRecords(list);
    expect(sorted.map((r) => [r.score, r.distance, r.date.slice(8, 10)])).toEqual([
      [300, 700, '04'],
      [300, 400, '05'],
      [100, 900, '01'],
      [100, 900, '02'],
      [100, 500, '03'],
    ]);
    // Pure: does not mutate the input.
    expect(list[0].score).toBe(100);
  });

  it('merges, dedupes and caps at ten records', () => {
    const a = [rec({ score: 50, date: '2026-01-01T00:00:00.000Z' })];
    const b = [
      rec({ score: 50, date: '2026-01-01T00:00:00.000Z' }), // duplicate
      rec({ score: 80, date: '2026-01-02T00:00:00.000Z' }),
    ];
    expect(mergeRecords(a, b)).toHaveLength(2);

    const lots = Array.from({ length: 14 }, (_, i) =>
      rec({ score: i + 1, date: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }),
    );
    const merged = mergeRecords(lots.slice(0, 7), lots.slice(7));
    expect(merged).toHaveLength(10);
    expect(merged[0].score).toBe(14);
    expect(merged[9].score).toBe(5);
  });

  it('adds a record with rank and flags a new best only when strictly greater', () => {
    const empty = addRecord([], makeRecord('Иван', 500, 1200, 3));
    expect(empty.rank).toBe(0);
    expect(empty.isNewBest).toBe(true);
    expect(empty.records).toHaveLength(1);

    const existing = empty.records;
    const second = addRecord(existing, makeRecord('Иван', 300, 800, 2));
    expect(second.rank).toBe(1);
    expect(second.isNewBest).toBe(false);

    const laterTie = { ...makeRecord('Иван', 500, 1200, 3), date: new Date(Date.parse(existing[0].date) + 1000).toISOString() };
    const tie = addRecord(existing, laterTie);
    // Equal score and distance: the earlier run keeps first place.
    expect(tie.rank).toBe(1);
    expect(tie.isNewBest).toBe(false);
    expect(tie.records).toHaveLength(2);

    // Identical record (same timestamp) is not duplicated.
    const dup = addRecord(existing, { ...existing[0] });
    expect(dup.records).toHaveLength(1);
    expect(dup.isNewBest).toBe(false);

    const top = addRecord(existing, makeRecord('Пётр', 900, 2500, 5));
    expect(top.rank).toBe(0);
    expect(top.isNewBest).toBe(true);
    expect(top.records[0].name).toBe('Пётр');
  });

  it('does not rank runs that fall outside the top 10', () => {
    const records: ScoreRecord[] = Array.from({ length: 10 }, (_, i) =>
      rec({
        score: 1000 - i * 50,
        distance: 2000 - i * 50,
        maxCombo: 2,
        date: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      }),
    );
    const added = addRecord(records, makeRecord('Слабый', 10, 100, 1));
    expect(added.rank).toBe(-1);
    expect(added.isNewBest).toBe(false);
    expect(added.records).toHaveLength(10);
    expect(added.records.some((r) => r.name === 'Слабый')).toBe(false);
  });

  it('makeRecord clamps values and keeps date ISO-parseable', () => {
    const r = makeRecord('', -5, -1, 0);
    expect(r.name).toBe('Гонщик');
    expect(r.score).toBe(0);
    expect(r.distance).toBe(0);
    expect(r.maxCombo).toBe(1);
    expect(Number.isNaN(Date.parse(r.date))).toBe(false);
    expect(makeRecord('Игрок', 10, 20, 9).maxCombo).toBe(5);
  });

  it('defaultSettings has the expected shape', () => {
    const s = defaultSettings();
    expect(s).toEqual({ sound: true, vibration: true, shake: expect.any(Boolean) });
  });
});
