// Schedule builder: the planning core behind Timetable › "Build schedule…".
//
// A planner gives a first departure, a headway and either a last departure or
// a number of trips, plus a run time. The builder lays those trips out for the
// pattern on screen and, by default, the return trips in the opposite
// direction (each leaving after a layover at the terminal).
//
// It is RE-RUNNABLE AND ADDITIVE (decision 2026-12-22). Each run covers a time
// window [first departure, last departure]. Trips outside the window are never
// touched. Inside it, the planner chooses:
//   - "add"     — lay the new departures alongside the existing trips. A
//                 departure that already runs at that exact time is not
//                 duplicated; it is reported as "already runs".
//   - "replace" — the window's trips become exactly the new departures. An
//                 existing trip at a new departure time keeps its trip_id (its
//                 stop times are re-laid). Others in the window are removed.
// Hand-edited trips (Trip._hand_edited) are PROTECTED in replace mode unless
// the planner opts in, and are always counted.
//
// Pure and store-free: everything comes in as plain data and the plan comes
// out as rows to write. scheduleCommit.ts applies a plan to the store as ONE
// history step. Nothing here clamps or silently drops: an input that cannot
// produce a valid schedule returns `ok: false` with the reason.

import type { StopTime, Trip, Frequency } from '../../types/gtfs';
import { secondsToGtfsTime } from '../../utils/time';
import { mintSchemeIds, type TripIdScheme } from './tripIdPattern';

export const MAX_BUILD_TRIPS = 400;
/** Departures within this many seconds of an existing trip are flagged. */
export const NEAR_CLASH_SECS = 120;

export interface PatternStop {
  stopId: string;
  seq: number;
  name: string;
  lat: number;
  lon: number;
  /** A timepoint column (timepoint=1 with an exact time). */
  timepoint: boolean;
}

/** One existing trip on the route + service, as the builder sees it. */
export interface ExistingTrip {
  tripId: string;
  directionId: 0 | 1;
  /** The pattern key the trip belongs to (shape_id, or '' for no shape). */
  patternKey: string;
  startSec: number | null;
  endSec: number | null;
  handEdited: boolean;
  /** frequencies.txt windows when the trip is a frequency template. */
  frequencyWindows?: { startSec: number; endSec: number }[];
  /** stop_times rows, used to tell a re-laid kept trip from an unchanged one. */
  rows?: { seq: number; arr: string; dep: string }[];
}

export interface BuildPattern {
  routeId: string;
  directionId: 0 | 1;
  /** The pattern key (shape_id, or '' when the pattern has no shape). */
  patternKey: string;
  /** shape_id written to new trips (undefined for a shapeless pattern). */
  shapeId?: string;
  serviceId: string;
  stops: PatternStop[];
  headsign?: string;
  /** End-to-end run time, seconds (whole minutes in practice). */
  runSecs: number;
  /** Seconds-from-first-stop per stop for SOME run time (road network or
   *  distance); scaled to runSecs. Same length as `stops`, first = 0. */
  profile: number[];
  idScheme: TripIdScheme;
}

export type EndRule = { kind: 'last'; lastSec: number } | { kind: 'count'; count: number };
export type BuildMode = 'add' | 'replace';
export type Encoding = 'explicit' | 'frequency';

export interface BuildInput {
  primary: BuildPattern;
  /** The opposite direction, paired by default. null = this direction only. */
  paired: null | {
    pattern: BuildPattern;
    layoverSecs: number;
    /** Override the first return departure (seconds). */
    firstSec?: number;
  };
  firstSec: number;
  end: EndRule;
  headwaySecs: number;
  mode: BuildMode;
  /** Replace mode: also replace hand-edited trips in the window. */
  replaceHandEdited: boolean;
  encoding: Encoding;
  /** Every trip on this route + service (both directions, all patterns). */
  existing: ExistingTrip[];
  /** Every trip_id in the feed, for collision-free minting. */
  allTripIds: ReadonlySet<string>;
}

export interface DirectionPlan {
  directionId: 0 | 1;
  patternKey: string;
  windowStart: number;
  windowEnd: number;
  departures: number[];
  /** New trips written. */
  added: string[];
  /** Existing trips whose id is reused and whose stop times are re-laid. */
  retimed: string[];
  /** Existing trips at a new departure time whose times already match. */
  unchanged: string[];
  /** Add mode: departures that already run (not duplicated). */
  alreadyRun: string[];
  removed: string[];
  /** Hand-edited trips in the window that are kept as they are. */
  protectedHandEdited: string[];
  /** Hand-edited trips in the window that the plan replaces or re-times. */
  overwrittenHandEdited: string[];
  /** Trips in this pattern outside the window (never touched). */
  outside: number;
  /** New departures within NEAR_CLASH_SECS of an existing trip. */
  nearClashes: number;
}

export type BuildPlan =
  | {
    ok: true;
    directions: DirectionPlan[];
    newTrips: Trip[];
    /** Rows for new trips AND re-laid kept trips (replace their old rows). */
    stopTimes: StopTime[];
    /** Trips whose stop_times are replaced wholesale (re-laid kept trips). */
    relaidTripIds: string[];
    removeTripIds: string[];
    frequencies: Frequency[];
    /** Frequency templates whose windows are removed (replace mode). */
    removeFrequencyTripIds: string[];
  }
  | { ok: false; error: string };

/* ---------------- run-time profile ---------------- */

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000;
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(bLat - aLat);
  const dLon = r(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Straight-line cumulative distance (metres) along the pattern's stops. */
export function cumulativeStopDistanceM(stops: readonly PatternStop[]): number[] {
  const out = [0];
  for (let i = 1; i < stops.length; i++) {
    out.push(out[i - 1] + haversineM(stops[i - 1].lat, stops[i - 1].lon, stops[i].lat, stops[i].lon));
  }
  return out;
}

/** A distance-proportional profile (no road network): even speed between stops. */
export function distanceProfile(stops: readonly PatternStop[]): number[] {
  const cum = cumulativeStopDistanceM(stops);
  const total = cum[cum.length - 1];
  if (!(total > 0)) return stops.map((_, i) => i);
  return cum;
}

/**
 * A road-network profile: the cumulative car seconds from Map Matching, slowed
 * by `speedFactor`, plus `dwellSec` at every intermediate stop. Returns the
 * arrival offset at each stop; its last value is the road estimate's total.
 */
export function roadProfile(cumCarSecs: readonly number[], dwellSec: number, speedFactor: number): number[] {
  const out: number[] = [];
  let t = 0;
  for (let i = 0; i < cumCarSecs.length; i++) {
    if (i === 0) { out.push(0); continue; }
    const seg = Math.abs(cumCarSecs[i] - cumCarSecs[i - 1]) * speedFactor;
    t += seg;
    out.push(t);
    if (i < cumCarSecs.length - 1) t += dwellSec;
  }
  return out;
}

/** Total seconds of a profile when it is a road estimate. */
export const profileTotal = (p: readonly number[]) => (p.length ? p[p.length - 1] : 0);

/**
 * Scale a profile to `runSecs` and round each stop to a whole minute (published
 * timetables are in minutes). Monotonic non-decreasing; first 0, last runSecs.
 */
export function scaleProfile(profile: readonly number[], runSecs: number): number[] {
  const n = profile.length;
  if (n === 0) return [];
  if (n === 1) return [0];
  const total = profile[n - 1] - profile[0];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const ratio = total > 0 ? (profile[i] - profile[0]) / total : i / (n - 1);
    out.push(Math.round((ratio * runSecs) / 60) * 60);
  }
  for (let i = 1; i < n; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1];
  out[0] = 0;
  out[n - 1] = runSecs;
  return out;
}

/* ---------------- reading an existing schedule back ---------------- */

export interface DetectedSchedule {
  tripCount: number;
  firstSec: number | null;
  lastSec: number | null;
  /** Most common gap between consecutive departures (seconds), or null. */
  headwaySecs: number | null;
  /** Share of gaps equal to the modal headway (1 = perfectly regular). */
  regularity: number;
  /** Median run time (seconds) and range, from trips with two timed stops. */
  medianRunSecs: number | null;
  minRunSecs: number | null;
  maxRunSecs: number | null;
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Summarize a pattern's trips: span, modal headway, run-time median and range. */
export function detectSchedule(trips: readonly Pick<ExistingTrip, 'startSec' | 'endSec'>[]): DetectedSchedule {
  const starts = trips.map((t) => t.startSec).filter((s): s is number => s != null).sort((a, b) => a - b);
  const runs = trips
    .filter((t) => t.startSec != null && t.endSec != null && (t.endSec as number) > (t.startSec as number))
    .map((t) => (t.endSec as number) - (t.startSec as number));
  const gaps: number[] = [];
  for (let i = 1; i < starts.length; i++) if (starts[i] > starts[i - 1]) gaps.push(starts[i] - starts[i - 1]);
  let headwaySecs: number | null = null;
  let regularity = 0;
  if (gaps.length) {
    const freq = new Map<number, number>();
    for (const g of gaps) freq.set(g, (freq.get(g) ?? 0) + 1);
    let best = 0;
    for (const [g, n] of freq) if (n > best || (n === best && headwaySecs != null && g < headwaySecs)) { best = n; headwaySecs = g; }
    regularity = best / gaps.length;
  }
  return {
    tripCount: trips.length,
    firstSec: starts[0] ?? null,
    lastSec: starts.length ? starts[starts.length - 1] : null,
    headwaySecs,
    regularity,
    medianRunSecs: median(runs),
    minRunSecs: runs.length ? Math.min(...runs) : null,
    maxRunSecs: runs.length ? Math.max(...runs) : null,
  };
}

/** The builder's default minimum layover: the greater of 10% of the
 *  round-trip run time or 5 minutes, rounded up to a whole minute (F3). */
export function defaultLayoverSecs(runSecs: number, returnRunSecs: number | null): number {
  const round = runSecs + (returnRunSecs ?? runSecs);
  return Math.max(300, Math.ceil((round * 0.1) / 60) * 60);
}

/* ---------------- planning ---------------- */

/** Departures for a direction: first + k·headway. */
export function departureTimes(firstSec: number, headwaySecs: number, end: EndRule): number[] {
  const out: number[] = [];
  if (end.kind === 'count') {
    for (let k = 0; k < end.count; k++) out.push(firstSec + k * headwaySecs);
  } else {
    for (let t = firstSec; t <= end.lastSec; t += headwaySecs) out.push(t);
  }
  return out;
}

function validate(input: BuildInput): string | null {
  const { primary, paired, firstSec, end, headwaySecs } = input;
  if (primary.stops.length < 2) return 'This pattern needs at least two stops before you can build a schedule.';
  if (!Number.isFinite(firstSec) || firstSec < 0) return 'Enter a valid first departure, e.g. 06:00.';
  if (!(headwaySecs > 0)) return 'The headway must be a positive number of minutes.';
  if (!(primary.runSecs > 0)) return 'The run time must be a positive number of minutes.';
  if (end.kind === 'last') {
    if (!Number.isFinite(end.lastSec)) return 'Enter a valid last departure, e.g. 22:00.';
    if (end.lastSec < firstSec) return 'The last departure must be at or after the first.';
  } else if (!Number.isInteger(end.count) || end.count < 1) {
    return 'The number of trips must be a whole number, 1 or more.';
  }
  if (paired) {
    if (paired.pattern.stops.length < 2) return 'The return direction has fewer than two stops. Add its stops, or turn off return trips.';
    if (!(paired.pattern.runSecs > 0)) return 'The return run time must be a positive number of minutes.';
    if (!(paired.layoverSecs >= 0)) return 'The layover must be 0 minutes or more.';
    if (paired.firstSec != null && (!Number.isFinite(paired.firstSec) || paired.firstSec < 0)) return 'Enter a valid first return departure.';
  }
  const n = departureTimes(firstSec, headwaySecs, end).length;
  if (n * (paired ? 2 : 1) > MAX_BUILD_TRIPS) {
    return `That would create ${n * (paired ? 2 : 1)} trips in one run; the builder makes at most ${MAX_BUILD_TRIPS}. Use a longer headway or a shorter window.`;
  }
  return null;
}

/** The first departure of the paired (return) direction. */
export function pairedFirstSec(input: Pick<BuildInput, 'paired' | 'firstSec' | 'primary'>): number | null {
  if (!input.paired) return null;
  return input.paired.firstSec ?? input.firstSec + input.primary.runSecs + input.paired.layoverSecs;
}

function stopRowsFor(tripId: string, depSec: number, pattern: BuildPattern, offsets: number[]): StopTime[] {
  return pattern.stops.map((s, i) => {
    const t = secondsToGtfsTime(depSec + offsets[i]);
    return {
      trip_id: tripId,
      stop_id: s.stopId,
      stop_sequence: s.seq,
      arrival_time: t,
      departure_time: t,
      timepoint: s.timepoint ? 1 : 0,
    } as StopTime;
  });
}

function sameRows(a: StopTime[], b: { seq: number; arr: string; dep: string }[] | undefined): boolean {
  if (!b || a.length !== b.length) return false;
  const bySeq = new Map(b.map((r) => [r.seq, r]));
  return a.every((r) => {
    const o = bySeq.get(r.stop_sequence);
    return !!o && o.arr === r.arrival_time && o.dep === r.departure_time;
  });
}

/**
 * Plan one run of the builder. Returns the exact rows to write and a per-
 * direction diff for the preview. Never touches the store.
 */
export function planBuild(input: BuildInput): BuildPlan {
  const err = validate(input);
  if (err) return { ok: false, error: err };

  const primaryDeps = departureTimes(input.firstSec, input.headwaySecs, input.end);
  const legs: { pattern: BuildPattern; deps: number[] }[] = [{ pattern: input.primary, deps: primaryDeps }];
  if (input.paired) {
    const f = pairedFirstSec(input) as number;
    legs.push({ pattern: input.paired.pattern, deps: primaryDeps.map((_, k) => f + k * input.headwaySecs) });
  }

  const taken = new Set(input.allTripIds);
  const newTrips: Trip[] = [];
  const stopTimes: StopTime[] = [];
  const relaidTripIds: string[] = [];
  const removeTripIds: string[] = [];
  const frequencies: Frequency[] = [];
  const removeFrequencyTripIds: string[] = [];
  const directions: DirectionPlan[] = [];

  for (const { pattern, deps } of legs) {
    const offsets = scaleProfile(pattern.profile, pattern.runSecs);
    const windowStart = deps[0];
    const windowEnd = deps[deps.length - 1];
    const inPattern = input.existing.filter((t) => t.directionId === pattern.directionId && t.patternKey === pattern.patternKey);
    const inWindow = (s: number | null) => s != null && s >= windowStart && s <= windowEnd;

    // Frequency templates on this pattern whose windows meet the build window.
    const freqHits = inPattern.filter((t) => (t.frequencyWindows ?? []).some((w) => w.startSec <= windowEnd && w.endSec > windowStart));
    const dir: DirectionPlan = {
      directionId: pattern.directionId, patternKey: pattern.patternKey, windowStart, windowEnd, departures: deps,
      added: [], retimed: [], unchanged: [], alreadyRun: [], removed: [],
      protectedHandEdited: [], overwrittenHandEdited: [], outside: 0, nearClashes: 0,
    };

    if (freqHits.length > 0) {
      const t = freqHits[0];
      const fully = (t.frequencyWindows ?? []).every((w) => w.startSec >= windowStart && w.endSec <= windowEnd + input.headwaySecs);
      if (input.mode === 'add' || !fully) {
        return {
          ok: false,
          error: input.mode === 'add'
            ? `${t.tripId} is frequency-based and already covers part of ${secondsToGtfsTime(windowStart).slice(0, 5)}–${secondsToGtfsTime(windowEnd).slice(0, 5)}. Choose "Replace trips in this window", or edit its frequency first.`
            : `${t.tripId}'s frequency window runs outside ${secondsToGtfsTime(windowStart).slice(0, 5)}–${secondsToGtfsTime(windowEnd).slice(0, 5)}, so replacing only this window would cut it. Edit its frequency first.`,
        };
      }
    }

    const explicit = inPattern.filter((t) => !t.frequencyWindows?.length);
    dir.outside = explicit.filter((t) => !inWindow(t.startSec)).length;
    const windowTrips = explicit.filter((t) => inWindow(t.startSec));

    // Which departures produce a trip, and with what id.
    const toCreate: { dep: number; reuse?: ExistingTrip }[] = [];
    if (input.mode === 'add') {
      const byStart = new Map<number, ExistingTrip>();
      for (const t of explicit) if (t.startSec != null && !byStart.has(t.startSec)) byStart.set(t.startSec, t);
      for (const d of deps) {
        const same = byStart.get(d);
        if (same) { dir.alreadyRun.push(same.tripId); continue; }
        if (explicit.some((t) => t.startSec != null && Math.abs(t.startSec - d) < NEAR_CLASH_SECS)) dir.nearClashes += 1;
        toCreate.push({ dep: d });
      }
    } else {
      const matched = new Set<string>();
      for (const d of deps) {
        const same = windowTrips.find((t) => t.startSec === d && !matched.has(t.tripId));
        if (same) {
          matched.add(same.tripId);
          if (same.handEdited && !input.replaceHandEdited) { dir.protectedHandEdited.push(same.tripId); continue; }
          toCreate.push({ dep: d, reuse: same });
          continue;
        }
        toCreate.push({ dep: d });
      }
      for (const t of windowTrips) {
        if (matched.has(t.tripId)) continue;
        if (t.handEdited && !input.replaceHandEdited) { dir.protectedHandEdited.push(t.tripId); continue; }
        if (t.handEdited) dir.overwrittenHandEdited.push(t.tripId);
        dir.removed.push(t.tripId);
        removeTripIds.push(t.tripId);
      }
      for (const t of freqHits) {
        dir.removed.push(t.tripId);
        removeTripIds.push(t.tripId);
        removeFrequencyTripIds.push(t.tripId);
      }
    }

    if (input.encoding === 'frequency' && toCreate.length > 0) {
      // One template trip at the first departure, plus a half-open window that
      // includes the last departure. Explicit trips kept in replace mode would
      // double-run with the window, so a frequency build in replace mode
      // removes every explicit trip it covers (reused ids are released).
      for (const c of toCreate) {
        if (c.reuse) { dir.removed.push(c.reuse.tripId); removeTripIds.push(c.reuse.tripId); }
      }
      if (input.mode === 'add' && dir.alreadyRun.length > 0) {
        return { ok: false, error: `Some of these departures already run as individual trips on this pattern. Choose "Replace trips in this window" to turn them into a frequency window.` };
      }
      const [id] = mintSchemeIds(pattern.idScheme, 1, taken);
      taken.add(id);
      newTrips.push(tripRow(id, pattern));
      stopTimes.push(...stopRowsFor(id, deps[0], pattern, offsets));
      frequencies.push({
        trip_id: id,
        start_time: secondsToGtfsTime(deps[0]),
        end_time: secondsToGtfsTime(deps[deps.length - 1] + input.headwaySecs),
        headway_secs: input.headwaySecs,
        exact_times: 0,
      });
      dir.added.push(id);
      directions.push(dir);
      continue;
    }

    const fresh = toCreate.filter((c) => !c.reuse);
    const ids = mintSchemeIds(pattern.idScheme, fresh.length, taken);
    ids.forEach((id) => taken.add(id));
    let k = 0;
    for (const c of toCreate) {
      if (c.reuse) {
        const rows = stopRowsFor(c.reuse.tripId, c.dep, pattern, offsets);
        if (sameRows(rows, c.reuse.rows)) { dir.unchanged.push(c.reuse.tripId); continue; }
        if (c.reuse.handEdited) dir.overwrittenHandEdited.push(c.reuse.tripId);
        dir.retimed.push(c.reuse.tripId);
        relaidTripIds.push(c.reuse.tripId);
        stopTimes.push(...rows);
        continue;
      }
      const id = ids[k++];
      newTrips.push(tripRow(id, pattern));
      stopTimes.push(...stopRowsFor(id, c.dep, pattern, offsets));
      dir.added.push(id);
    }
    directions.push(dir);
  }

  return { ok: true, directions, newTrips, stopTimes, relaidTripIds, removeTripIds, frequencies, removeFrequencyTripIds };
}

function tripRow(id: string, p: BuildPattern): Trip {
  const t: Trip = { trip_id: id, route_id: p.routeId, service_id: p.serviceId, direction_id: p.directionId };
  if (p.headsign) t.trip_headsign = p.headsign;
  if (p.shapeId) t.shape_id = p.shapeId;
  return t;
}

/** Totals across directions, for the preview sentence and the Apply label. */
export function planTotals(plan: Extract<BuildPlan, { ok: true }>) {
  const sum = (f: (d: DirectionPlan) => number) => plan.directions.reduce((a, d) => a + f(d), 0);
  return {
    added: sum((d) => d.added.length),
    removed: sum((d) => d.removed.length),
    retimed: sum((d) => d.retimed.length),
    unchanged: sum((d) => d.unchanged.length),
    alreadyRun: sum((d) => d.alreadyRun.length),
    protectedHandEdited: sum((d) => d.protectedHandEdited.length),
    overwrittenHandEdited: sum((d) => d.overwrittenHandEdited.length),
    outside: sum((d) => d.outside),
    nearClashes: sum((d) => d.nearClashes),
  };
}
