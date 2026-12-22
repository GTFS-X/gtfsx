// Pure helpers for the timetable's trip tools and grid columns: per-trip run
// time and headway gap, the turnaround (next-trip) column, and Copy.

import type { Frequency, StopTime, Trip } from '../../types/gtfs';
import { gtfsTimeToSeconds, secondsToGtfsTime } from '../../utils/time';
import { mintSchemeIds, type TripIdScheme } from './tripIdPattern';

export interface TripSpanInfo {
  tripId: string;
  directionId: 0 | 1;
  /** shape_id or '' — trips only clash with trips on the same pattern. */
  patternKey: string;
  startSec: number | null;
  endSec: number | null;
  startStopId: string | null;
  endStopId: string | null;
  blockId?: string;
}

/** First/last timed stop of a trip's rows → its span. */
export function spanOf(trip: Trip, rows: readonly StopTime[] | undefined): TripSpanInfo {
  const timed = [...(rows ?? [])].filter((r) => r.arrival_time || r.departure_time).sort((a, b) => a.stop_sequence - b.stop_sequence);
  const first = timed[0];
  const last = timed.length > 1 ? timed[timed.length - 1] : undefined;
  return {
    tripId: trip.trip_id,
    directionId: trip.direction_id,
    patternKey: trip.shape_id ?? '',
    startSec: first ? gtfsTimeToSeconds(first.departure_time || first.arrival_time) : null,
    endSec: last ? gtfsTimeToSeconds(last.arrival_time || last.departure_time) : null,
    startStopId: first?.stop_id ?? null,
    endStopId: last?.stop_id ?? null,
    blockId: trip.block_id || undefined,
  };
}

/* ---------------- turnaround column (F14) ---------------- */

export interface Turnaround {
  nextTripId: string;
  nextStartSec: number;
  /** Next departure minus this trip's arrival, seconds (negative = conflict). */
  layoverSecs: number;
  /** 'block' = the next trip on this trip's block; 'terminal' = the next
   *  opposite-direction departure from the terminal it arrives at. */
  via: 'block' | 'terminal';
  flag: 'ok' | 'short' | 'negative';
}

/**
 * For each trip, the trip its bus turns into. With a block_id it is the next
 * trip on that block (so a too-tight block shows as a negative layover). With
 * no block it is the first opposite-direction trip leaving the terminal the
 * trip arrives at, at or after its arrival. Flags layovers under `minLayoverSecs`.
 */
export function computeTurnarounds(spans: readonly TripSpanInfo[], minLayoverSecs: number): Map<string, Turnaround | null> {
  const out = new Map<string, Turnaround | null>();
  const byBlock = new Map<string, TripSpanInfo[]>();
  for (const s of spans) {
    if (!s.blockId || s.startSec == null) continue;
    const g = byBlock.get(s.blockId);
    if (g) g.push(s); else byBlock.set(s.blockId, [s]);
  }
  for (const g of byBlock.values()) g.sort((a, b) => (a.startSec as number) - (b.startSec as number));
  const flag = (lay: number): Turnaround['flag'] => (lay < 0 ? 'negative' : lay < minLayoverSecs ? 'short' : 'ok');

  for (const s of spans) {
    if (s.endSec == null) { out.set(s.tripId, null); continue; }
    if (s.blockId) {
      const g = byBlock.get(s.blockId) ?? [];
      const i = g.findIndex((x) => x.tripId === s.tripId);
      const nxt = i >= 0 ? g[i + 1] : undefined;
      if (nxt && nxt.startSec != null) {
        const lay = nxt.startSec - s.endSec;
        out.set(s.tripId, { nextTripId: nxt.tripId, nextStartSec: nxt.startSec, layoverSecs: lay, via: 'block', flag: flag(lay) });
      } else out.set(s.tripId, null);
      continue;
    }
    const opp = spans.filter((x) => x.directionId !== s.directionId && x.startSec != null);
    const atTerminal = opp.filter((x) => x.startStopId === s.endStopId);
    const pool = atTerminal.length > 0 ? atTerminal : opp;
    let best: TripSpanInfo | null = null;
    for (const x of pool) {
      if ((x.startSec as number) < s.endSec) continue;
      if (!best || (x.startSec as number) < (best.startSec as number)) best = x;
    }
    if (!best) { out.set(s.tripId, null); continue; }
    const lay = (best.startSec as number) - s.endSec;
    out.set(s.tripId, { nextTripId: best.tripId, nextStartSec: best.startSec as number, layoverSecs: lay, via: 'terminal', flag: flag(lay) });
  }
  return out;
}

/** Shortest layover across a set of turnarounds (null when none). */
export function shortestLayover(t: Map<string, Turnaround | null>, tripIds?: ReadonlySet<string>): number | null {
  let min: number | null = null;
  for (const [id, v] of t) {
    if (!v || (tripIds && !tripIds.has(id))) continue;
    if (min == null || v.layoverSecs < min) min = v.layoverSecs;
  }
  return min;
}

/* ---------------- Copy (merged Duplicate + Repeat last trip) ---------------- */

export interface CopyInput {
  sources: { trip: Trip; rows: StopTime[]; windows: Frequency[] }[];
  copies: number;
  /** Each copy k (1..copies) of each source is shifted by k × offsetSecs. */
  offsetSecs: number;
  /** Existing trips on the route + service, for clash detection. */
  existing: readonly TripSpanInfo[];
  schemeFor: (trip: Trip) => TripIdScheme;
  allTripIds: ReadonlySet<string>;
}

export type CopyPlan =
  | {
    ok: true;
    trips: Trip[];
    stopTimes: StopTime[];
    frequencies: Frequency[];
    /** New first departures, in order, for the preview. */
    starts: number[];
  }
  | { ok: false; error: string; clashes?: string[] };

export const MAX_COPY_TRIPS = 400;

/** Default Copy offset: the detected headway for one trip; for a run of n
 *  trips, n × headway so the copies continue the pattern without overlap. */
export function defaultCopyOffset(sourceCount: number, headwaySecs: number | null): number {
  const h = headwaySecs && headwaySecs > 0 ? headwaySecs : 1800;
  return Math.max(1, sourceCount) * h;
}

export function planCopy(input: CopyInput): CopyPlan {
  if (input.sources.length === 0) return { ok: false, error: 'Select trips to copy.' };
  if (!Number.isInteger(input.copies) || input.copies < 1) return { ok: false, error: 'Make at least 1 copy.' };
  if (!Number.isInteger(input.offsetSecs / 60) || input.offsetSecs <= 0) return { ok: false, error: 'The interval must be a whole number of minutes, 1 or more.' };
  const total = input.sources.length * input.copies;
  if (total > MAX_COPY_TRIPS) return { ok: false, error: `That makes ${total} trips; Copy makes at most ${MAX_COPY_TRIPS} at once.` };

  const untimed = input.sources.filter((s) => !s.rows.some((r) => r.arrival_time || r.departure_time));
  if (untimed.length > 0) return { ok: false, error: `${untimed[0].trip.trip_id} has no times to copy yet.` };

  const taken = new Set(input.allTripIds);
  const trips: Trip[] = [];
  const stopTimes: StopTime[] = [];
  const frequencies: Frequency[] = [];
  const starts: number[] = [];
  const seen = new Map<string, Set<number>>();
  const keyOf = (d: 0 | 1, p: string) => `${d}\u0000${p}`;
  for (const e of input.existing) {
    if (e.startSec == null) continue;
    const k = keyOf(e.directionId, e.patternKey);
    const set = seen.get(k) ?? new Set<number>();
    set.add(e.startSec);
    seen.set(k, set);
  }
  const clashes: string[] = [];
  const shift = (t: string, d: number) => (t ? secondsToGtfsTime(gtfsTimeToSeconds(t) + d) : t);

  for (let k = 1; k <= input.copies; k++) {
    for (const src of input.sources) {
      const d = k * input.offsetSecs;
      const startSec = Math.min(...src.rows.filter((r) => r.arrival_time || r.departure_time)
        .map((r) => gtfsTimeToSeconds(r.departure_time || r.arrival_time))) + d;
      const key = keyOf(src.trip.direction_id, src.trip.shape_id ?? '');
      const set = seen.get(key) ?? new Set<number>();
      if (set.has(startSec)) { clashes.push(secondsToGtfsTime(startSec).slice(0, 5)); continue; }
      set.add(startSec);
      seen.set(key, set);
      const [id] = mintSchemeIds(input.schemeFor(src.trip), 1, taken);
      taken.add(id);
      // A copy is a new trip: no block (re-block in the Blocks view) and not a
      // hand edit of its own.
      const trip: Trip = { ...src.trip, trip_id: id };
      delete trip.block_id;
      delete trip._hand_edited;
      trips.push(trip);
      starts.push(startSec);
      for (const r of src.rows) stopTimes.push({ ...r, trip_id: id, arrival_time: shift(r.arrival_time, d), departure_time: shift(r.departure_time, d) });
      for (const w of src.windows) frequencies.push({ ...w, trip_id: id, start_time: shift(w.start_time, d), end_time: shift(w.end_time, d) });
    }
  }
  if (clashes.length > 0) {
    return {
      ok: false,
      clashes,
      error: `${clashes.length} cop${clashes.length === 1 ? 'y' : 'ies'} would leave at the same time as an existing trip (${clashes.slice(0, 3).join(', ')}${clashes.length > 3 ? '…' : ''}). Change the interval or the number of copies.`,
    };
  }
  starts.sort((a, b) => a - b);
  return { ok: true, trips, stopTimes, frequencies, starts };
}
