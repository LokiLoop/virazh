import { truncateGraphemes } from './format';
import { cloudGet, cloudSet } from './telegram';
import type { Settings } from './types';

export type { Settings };

export interface ScoreRecord {
  name: string;
  score: number;
  distance: number;
  maxCombo: number;
  date: string;
}

export interface AddedRecord {
  records: ScoreRecord[];
  rank: number;
  isNewBest: boolean;
}

const SETTINGS_KEY = 'virazh:v1:settings';
const SCORES_KEY = 'virazh:v1:scores';
const CLOUD_SCORES_KEY = 'virazh_scores_v1';
const MAX_RECORDS = 10;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function defaultSettings(): Settings {
  return { sound: true, vibration: true, shake: !prefersReducedMotion() };
}

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage can be blocked in private WebViews — the game still works */
  }
}

export function loadSettings(): Settings {
  const base = defaultSettings();
  const raw = readLocal(SETTINGS_KEY);
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      sound: typeof parsed.sound === 'boolean' ? parsed.sound : base.sound,
      vibration: typeof parsed.vibration === 'boolean' ? parsed.vibration : base.vibration,
      shake: typeof parsed.shake === 'boolean' ? parsed.shake : base.shake,
    };
  } catch {
    return base;
  }
}

export function saveSettings(settings: Settings): void {
  writeLocal(SETTINGS_KEY, JSON.stringify(settings));
}

export function sanitizeRecord(value: unknown): ScoreRecord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const score = Number(v.score);
  const distance = Number(v.distance);
  const maxCombo = Number(v.maxCombo);
  const date = typeof v.date === 'string' && !Number.isNaN(Date.parse(v.date)) ? v.date : null;
  const name = typeof v.name === 'string' && v.name.trim() ? truncateGraphemes(v.name, 20) : 'Гонщик';
  if (!date || !Number.isFinite(score) || !Number.isFinite(distance) || !Number.isFinite(maxCombo)) return null;
  return {
    name,
    score: Math.max(0, Math.floor(score)),
    distance: Math.max(0, Math.floor(distance)),
    maxCombo: Math.max(1, Math.min(5, Math.floor(maxCombo))),
    date,
  };
}

export function sortRecords(records: ScoreRecord[]): ScoreRecord[] {
  return [...records].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.distance !== a.distance) return b.distance - a.distance;
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  });
}

export function parseRecords(raw: string | null): ScoreRecord[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortRecords(parsed.map(sanitizeRecord).filter((r): r is ScoreRecord => r !== null)).slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
}

export function mergeRecords(a: ScoreRecord[], b: ScoreRecord[]): ScoreRecord[] {
  const seen = new Set<string>();
  const out: ScoreRecord[] = [];
  for (const rec of [...a, ...b]) {
    const key = `${rec.date}|${rec.score}|${rec.distance}|${rec.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rec);
  }
  return sortRecords(out).slice(0, MAX_RECORDS);
}

export function loadLocalRecords(): ScoreRecord[] {
  return parseRecords(readLocal(SCORES_KEY));
}

export function saveLocalRecords(records: ScoreRecord[]): void {
  writeLocal(SCORES_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
}

export function addRecord(records: ScoreRecord[], record: ScoreRecord): AddedRecord {
  const previousBest = sortRecords(records)[0]?.score ?? -1;
  const merged = mergeRecords(records, [record]);
  const rank = merged.findIndex(
    (r) => r.date === record.date && r.score === record.score && r.distance === record.distance && r.name === record.name,
  );
  return {
    records: merged,
    rank,
    isNewBest: record.score > previousBest,
  };
}

/** Syncs leaderboard with Telegram CloudStorage, keeping newer local records too. */
export async function syncCloudRecords(local: ScoreRecord[]): Promise<ScoreRecord[]> {
  const raw = await cloudGet(CLOUD_SCORES_KEY);
  const cloud = parseRecords(raw);
  const merged = mergeRecords(local, cloud);
  if (raw === null || merged.length !== cloud.length) {
    cloudSet(CLOUD_SCORES_KEY, JSON.stringify(merged));
  }
  return merged;
}

export function persistRecords(records: ScoreRecord[]): void {
  saveLocalRecords(records);
  cloudSet(CLOUD_SCORES_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
}

export function makeRecord(name: string, score: number, distance: number, maxCombo: number): ScoreRecord {
  return {
    name: truncateGraphemes(name || 'Гонщик', 20),
    score: Math.max(0, Math.floor(score)),
    distance: Math.max(0, Math.floor(distance)),
    maxCombo: Math.max(1, Math.min(5, Math.floor(maxCombo))),
    date: new Date().toISOString(),
  };
}

export const STORAGE_KEYS = { SETTINGS_KEY, SCORES_KEY, CLOUD_SCORES_KEY };
