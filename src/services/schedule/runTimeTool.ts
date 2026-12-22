// The one run-time tool (replaces "Set run time", its estimate mode and the
// per-trip "Estimate times"). Three methods:
//   - road:  lay every trip from the road-network profile (Map Matching, with
//            the dwell and bus-speed factor), from each trip's own start.
//   - total: a new end-to-end time in minutes.
//   - speed: an average speed, turned into a total from the pattern length.
// Trip START times never move. total/speed scale each trip's own offsets, so
// the shape of hand-tuned intermediate times survives (a 2-min gap stays twice
// a 1-min gap); they are not flattened to a straight interpolation.
//
// Scope is decided by the caller (selection, else the trips in view; other day
// types only when the planner opts in). Hand-edited trips are skipped unless the
// planner chooses to overwrite them, and are always counted.
//
// Pure: returns new rows per trip plus a summary; the caller commits.

import type { StopTime } from '../../types/gtfs';
import { gtfsTimeToSeconds, secondsToGtfsTime } from '../../utils/time';

export type RunTimeMethod = 'road' | 'total' | 'speed';

export interface RunTimeTrip {
  tripId: string;
  handEdited: boolean;
  /** This trip's stop_times rows. */
  rows: StopTime[];
}

export interface RunTimeInput {
  trips: RunTimeTrip[];
  /** The pattern's stop sequences in order, aligned with `profile`. */
  patternSeqs: number[];
  /** Seconds from the first pattern stop (road profile, or distance-based).
   *  Used by `road` directly, and by total/speed to size a short-turn trip's
   *  share of the run. */
  profile: number[];
  method: RunTimeMethod;
  /** End-to-end seconds for total/speed (full pattern). Ignored for road. */
  targetSecs: number;
  overwriteHandEdited: boolean;
}

export interface RunTimePlan {
  ok: boolean;
  error?: string;
  /** trip_id → replacement rows (only trips that change). */
  rows: Map<string, StopTime[]>;
  changed: string[];
  unchanged: string[];
  skippedHandEdited: string[];
  /** total/speed: trips with fewer than two timed stops (nothing to scale). */
  skippedNoTimes: string[];
  oldRun: { min: number; max: number; median: number } | null;
  newRun: { min: number; max: number; median: number } | null;
}

const timeOf = (r: StopTime) => r.departure_time || r.arrival_time;
const endOf = (r: StopTime) => r.arrival_time || r.departure_time;

function range(xs: number[]) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return { min: s[0], max: s[s.length - 1], median: s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2) };
}

/** A trip's run time (first timed departure → last timed arrival), or null. */
export function tripRunSecs(rows: readonly StopTime[]): number | null {
  const timed = [...rows].filter((r) => r.arrival_time || r.departure_time).sort((a, b) => a.stop_sequence - b.stop_sequence);
  if (timed.length < 2) return null;
  const run = gtfsTimeToSeconds(endOf(timed[timed.length - 1])) - gtfsTimeToSeconds(timeOf(timed[0]));
  return run > 0 ? run : null;
}

export function planRunTime(input: RunTimeInput): RunTimePlan {
  const empty: RunTimePlan = {
    ok: false, rows: new Map(), changed: [], unchanged: [], skippedHandEdited: [], skippedNoTimes: [], oldRun: null, newRun: null,
  };
  if (input.trips.length === 0) return { ...empty, error: 'No trips in scope.' };
  if (input.patternSeqs.length < 2 || input.profile.length !== input.patternSeqs.length) {
    return { ...empty, error: 'This pattern needs at least two stops.' };
  }
  if (input.method !== 'road' && !(input.targetSecs > 0)) {
    return { ...empty, error: 'Enter a run time of 1 minute or more.' };
  }
  const total = input.profile[input.profile.length - 1] - input.profile[0];
  if (input.method === 'road' && !(total > 0)) return { ...empty, error: 'The road-network estimate is not ready.' };
  const idx = new Map(input.patternSeqs.map((s, i) => [s, i]));

  const plan: RunTimePlan = { ...empty, ok: true };
  const olds: number[] = [];
  const news: number[] = [];

  for (const trip of input.trips) {
    const rows = [...trip.rows].sort((a, b) => a.stop_sequence - b.stop_sequence);
    const old = tripRunSecs(rows);
    if (old != null) olds.push(old);
    if (trip.handEdited && !input.overwriteHandEdited) { plan.skippedHandEdited.push(trip.tripId); continue; }
    const timed = rows.filter((r) => r.arrival_time || r.departure_time);
    if (timed.length === 0) { plan.skippedNoTimes.push(trip.tripId); continue; }
    const first = timed[0];
    const start = gtfsTimeToSeconds(timeOf(first));
    const fi = idx.get(first.stop_sequence);

    let next: StopTime[];
    if (input.method === 'road') {
      if (fi === undefined) { plan.skippedNoTimes.push(trip.tripId); continue; }
      // A fresh trip (one timed stop) gets every served stop; otherwise only
      // rows that already carry a time, so interpolated blanks stay blank.
      const fillAll = timed.length < 2;
      next = rows.map((r) => {
        const i = idx.get(r.stop_sequence);
        if (i === undefined || i < fi) return r;
        if (!fillAll && !(r.arrival_time || r.departure_time)) return r;
        const t = secondsToGtfsTime(start + Math.round((input.profile[i] - input.profile[fi]) / 60) * 60);
        return { ...r, arrival_time: t, departure_time: t };
      });
    } else {
      if (old == null) { plan.skippedNoTimes.push(trip.tripId); continue; }
      const last = timed[timed.length - 1];
      const li = idx.get(last.stop_sequence);
      // A short-turn runs only part of the pattern: its share of the target is
      // its share of the profile.
      const frac = fi !== undefined && li !== undefined && li > fi && total > 0
        ? (input.profile[li] - input.profile[fi]) / total
        : 1;
      const want = Math.max(60, Math.round((input.targetSecs * frac) / 60) * 60);
      const k = want / old;
      const wholeMinutes = timed.every((r) => (gtfsTimeToSeconds(timeOf(r)) % 60) === 0);
      const scale = (t: string) => {
        if (!t) return t;
        const v = start + (gtfsTimeToSeconds(t) - start) * k;
        return secondsToGtfsTime(wholeMinutes ? Math.round(v / 60) * 60 : Math.round(v));
      };
      next = rows.map((r) => (r.arrival_time || r.departure_time
        ? { ...r, arrival_time: scale(r.arrival_time), departure_time: scale(r.departure_time) }
        : r));
    }
    // Monotonic guard (rounding can't reorder, but be explicit).
    let prev = -Infinity;
    for (const r of next) {
      const t = r.arrival_time || r.departure_time;
      if (!t) continue;
      const v = gtfsTimeToSeconds(t);
      if (v < prev) return { ...empty, error: `Re-timing ${trip.tripId} would put its stops out of order.` };
      prev = gtfsTimeToSeconds(r.departure_time || r.arrival_time);
    }
    const nr = tripRunSecs(next);
    if (nr != null) news.push(nr);
    const same = next.every((r, i) => r.arrival_time === rows[i].arrival_time && r.departure_time === rows[i].departure_time);
    if (same) { plan.unchanged.push(trip.tripId); continue; }
    plan.rows.set(trip.tripId, next);
    plan.changed.push(trip.tripId);
  }
  plan.oldRun = range(olds);
  plan.newRun = range(news);
  return plan;
}

/** Replace the planned trips' rows in a stop_times array, in place (pure;
 *  untouched rows keep their identity and order). */
export function withRunTimeRows(stopTimes: readonly StopTime[], plan: RunTimePlan): StopTime[] {
  if (plan.rows.size === 0) return [...stopTimes];
  const byKey = new Map<string, StopTime>();
  for (const [tripId, rows] of plan.rows) for (const r of rows) byKey.set(`${tripId}\u0000${r.stop_sequence}`, r);
  return stopTimes.map((st) => (plan.rows.has(st.trip_id) ? byKey.get(`${st.trip_id}\u0000${st.stop_sequence}`) ?? st : st));
}
