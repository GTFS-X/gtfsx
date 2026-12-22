// Trip-id pattern detection for trips the schedule tools CREATE (builder,
// Copy). New ids follow whatever numbering the feed already uses for the
// route, e.g. PURPLE-A-1 … PURPLE-A-12 → PURPLE-A-13, so a generated trip
// doesn't read as a stranger ("Purpleline-13") next to imported ones.
//
// Detection looks for `<prefix><number><suffix>` ids (the LAST run of digits is
// the counter) and picks the most common prefix/suffix family. It tries the
// narrowest set first (the trips of this pattern/direction), then the whole
// route, and falls back to the editor's `<route>-<n>` scheme (tripNaming.ts)
// when neither has a clear family. Never renames an existing trip.

import { mintTripId } from '../tripNaming';

export interface TripIdFamily {
  prefix: string;
  suffix: string;
  /** Zero-padded width of the counter, or 0 for no padding. */
  width: number;
  /** How many of the candidate ids belong to the family. */
  members: number;
}

export interface TripIdScheme {
  /** 'feed' = follows a detected family; 'fallback' = `<route>-<n>`. */
  source: 'feed' | 'fallback';
  family: TripIdFamily | null;
  /** The fallback prefix (route short name), used when source = 'fallback'. */
  fallbackPrefix: string;
}

const ID_RE = /^(.*?)(\d+)(\D*)$/;

/**
 * The dominant `<prefix><n><suffix>` family among `ids`, or null when there is
 * no clear one. A family qualifies when it covers at least half the ids (and
 * at least one id): a route whose ids are a jumble keeps the fallback rather
 * than continuing an accidental minority scheme.
 */
export function detectTripIdFamily(ids: readonly string[]): TripIdFamily | null {
  if (ids.length === 0) return null;
  const groups = new Map<string, { prefix: string; suffix: string; nums: string[] }>();
  for (const id of ids) {
    const m = ID_RE.exec(id);
    if (!m) continue;
    const [, prefix, num, suffix] = m;
    const key = `${prefix}\u0000${suffix}`;
    const g = groups.get(key);
    if (g) g.nums.push(num); else groups.set(key, { prefix, suffix, nums: [num] });
  }
  let best: { prefix: string; suffix: string; nums: string[] } | null = null;
  for (const g of groups.values()) {
    if (!best || g.nums.length > best.nums.length) best = g;
  }
  if (!best || best.nums.length * 2 < ids.length) return null;
  // Zero padding: every counter is the same length and at least one starts
  // with a 0 (PURPLE-007). Unpadded families (PURPLE-9, PURPLE-10) get width 0.
  const len = best.nums[0].length;
  const padded = best.nums.every((n) => n.length === len) && best.nums.some((n) => n.length > 1 && n.startsWith('0'));
  return { prefix: best.prefix, suffix: best.suffix, width: padded ? len : 0, members: best.nums.length };
}

/** Choose the scheme: this pattern's own trips first, then the route's, else
 *  the `<route>-<n>` fallback. */
export function resolveTripIdScheme(
  patternIds: readonly string[],
  routeIds: readonly string[],
  fallbackPrefix: string,
): TripIdScheme {
  const family = detectTripIdFamily(patternIds) ?? detectTripIdFamily(routeIds);
  return family ? { source: 'feed', family, fallbackPrefix } : { source: 'fallback', family: null, fallbackPrefix };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Mint `count` ids under `scheme`, each unique against `existing` (the whole
 * feed's ids) and the batch. Feed families count on from the highest number
 * already used ANYWHERE in the feed with the same prefix/suffix, so two
 * patterns sharing a family never collide.
 */
export function mintSchemeIds(scheme: TripIdScheme, count: number, existing: ReadonlySet<string>): string[] {
  const taken = new Set(existing);
  const out: string[] = [];
  if (scheme.source === 'fallback' || !scheme.family) {
    for (let i = 0; i < count; i++) {
      const id = mintTripId(scheme.fallbackPrefix, taken);
      taken.add(id);
      out.push(id);
    }
    return out;
  }
  const { prefix, suffix, width } = scheme.family;
  const re = new RegExp(`^${escapeRe(prefix)}(\\d+)${escapeRe(suffix)}$`);
  let max = 0;
  for (const id of taken) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let n = max + 1;
  while (out.length < count) {
    const id = `${prefix}${width > 0 ? String(n).padStart(width, '0') : String(n)}${suffix}`;
    n += 1;
    if (taken.has(id)) continue;
    taken.add(id);
    out.push(id);
  }
  return out;
}

/** "PURPLE-A-13" style example for the builder's footnote. */
export function describeScheme(scheme: TripIdScheme, existing: ReadonlySet<string>): string {
  const [first] = mintSchemeIds(scheme, 1, existing);
  return first;
}

/**
 * Default trip_headsign for generated trips: the destination, never the route
 * name. Prefers the headsign the pattern's existing trips already use (most
 * common), else the pattern's last stop name.
 */
export function defaultHeadsign(existingHeadsigns: readonly (string | undefined)[], lastStopName: string | undefined): string | undefined {
  const counts = new Map<string, number>();
  for (const h of existingHeadsigns) {
    const v = h?.trim();
    if (!v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestN = 0;
  for (const [h, n] of counts) if (n > bestN) { best = h; bestN = n; }
  return best ?? (lastStopName?.trim() || undefined);
}
