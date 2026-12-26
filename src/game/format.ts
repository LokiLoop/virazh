/** Locale-independent formatting with plain spaces (no NBSP surprises in DOM). */

export function formatInt(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function formatScore(value: number): string {
  return formatInt(value);
}

export function formatMeters(value: number): string {
  return `${formatInt(value)} м`;
}

/** Elapsed time as m:ss (rounded down to whole seconds). */
export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/** Russian plural forms: pluralRu(3, ['обгон', 'обгона', 'обгонов']) → 'обгона'. */
export function pluralRu(n: number, forms: readonly [string, string, string]): string {
  const abs = Math.abs(Math.trunc(n));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

export function withPlural(n: number, forms: readonly [string, string, string]): string {
  return `${formatInt(n)} ${pluralRu(n, forms)}`;
}

/** Limits display names by Unicode code points without breaking surrogate pairs. */
export function truncateGraphemes(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (max <= 1) return '…';
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  return `${chars.slice(0, max - 1).join('')}…`;
}
