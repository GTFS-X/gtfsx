import { describe, expect, it } from 'vitest';
import {
  defaultLayoverSecs, departureTimes, detectSchedule, planBuild, planTotals, roadProfile, scaleProfile,
  type BuildInput, type BuildPattern, type ExistingTrip, type PatternStop,
} from '../scheduleBuilder';
import { resolveTripIdScheme } from '../tripIdPattern';

const H = (h: number, m = 0) => h * 3600 + m * 60;
const stops = (n: number, prefix: string): PatternStop[] =>
  Array.from({ length: n }, (_, i) => ({ stopId: `${prefix}${i}`, seq: i + 1, name: `${prefix}${i}`, lat: 45 + i * 0.01, lon: -111, timepoint: i === 0 || i === n - 1 }));

function pattern(dir: 0 | 1, ids: string[] = [], runMin = 20): BuildPattern {
  const s = stops(4, dir === 0 ? 'W' : 'E');
  return {
    routeId: 'R', directionId: dir, patternKey: dir === 0 ? 'shpW' : 'shpE', shapeId: dir === 0 ? 'shpW' : 'shpE', serviceId: 'WK',
    stops: s, headsign: dir === 0 ? 'West End' : 'East End', runSecs: runMin * 60, profile: [0, 1, 2, 3],
    idScheme: resolveTripIdScheme(ids, ids, 'R'),
  };
}

const existingTrip = (id: string, dir: 0 | 1, start: number, run = 1200, handEdited = false): ExistingTrip => ({
  tripId: id, directionId: dir, patternKey: dir === 0 ? 'shpW' : 'shpE', startSec: start, endSec: start + run, handEdited,
});

function input(over: Partial<BuildInput> = {}): BuildInput {
  return {
    primary: pattern(0), paired: null, firstSec: H(6), end: { kind: 'last', lastSec: H(8) }, headwaySecs: 1800,
    mode: 'add', replaceHandEdited: false, encoding: 'explicit', existing: [], allTripIds: new Set(), ...over,
  };
}

describe('profiles', () => {
  it('scales to whole minutes, monotonic, exact total', () => {
    expect(scaleProfile([0, 10, 20, 30], 1500)).toEqual([0, 480, 1020, 1500]);
    expect(scaleProfile([0, 0, 0], 600)).toEqual([0, 300, 600]); // degenerate → even spacing
  });
  it('road profile adds dwell at intermediate stops and slows by the factor', () => {
    expect(roadProfile([0, 100, 200], 18, 1.5)).toEqual([0, 150, 318]);
  });
  it('default layover is max(10% of the round trip, 5 min)', () => {
    expect(defaultLayoverSecs(1200, 1200)).toBe(300);
    expect(defaultLayoverSecs(2400, 3000)).toBe(540);
  });
  it('departures by last time or count', () => {
    expect(departureTimes(H(6), 1800, { kind: 'last', lastSec: H(7, 10) })).toEqual([H(6), H(6, 30), H(7)]);
    expect(departureTimes(H(6), 900, { kind: 'count', count: 3 })).toEqual([H(6), H(6, 15), H(6, 30)]);
  });
});

describe('detectSchedule', () => {
  it('reads span, modal headway and median run time back from trips', () => {
    const d = detectSchedule([
      { startSec: H(6), endSec: H(6, 18) }, { startSec: H(7), endSec: H(7, 30) },
      { startSec: H(8), endSec: H(8, 30) }, { startSec: H(8, 30), endSec: H(9) },
    ]);
    expect(d).toMatchObject({ firstSec: H(6), lastSec: H(8, 30), headwaySecs: 3600, medianRunSecs: 1800, minRunSecs: 1080, maxRunSecs: 1800 });
  });
});

describe('planBuild — first build, both directions', () => {
  it('pairs the return trips after the layover, headsign = destination, ids follow the feed', () => {
    const plan = planBuild(input({
      primary: pattern(0, ['PURPLE-A-1', 'PURPLE-A-2']),
      paired: { pattern: pattern(1, []), layoverSecs: 600 },
      allTripIds: new Set(['PURPLE-A-1', 'PURPLE-A-2']),
    }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const [w, e] = plan.directions;
    expect(w.departures).toEqual([H(6), H(6, 30), H(7), H(7, 30), H(8)]);
    // 06:00 + 20 min run + 10 min layover = 06:30.
    expect(e.departures[0]).toBe(H(6, 30));
    expect(e.departures).toHaveLength(5);
    expect(plan.newTrips.filter((t) => t.direction_id === 0).map((t) => t.trip_id)).toEqual(['PURPLE-A-3', 'PURPLE-A-4', 'PURPLE-A-5', 'PURPLE-A-6', 'PURPLE-A-7']);
    expect(plan.newTrips[0].trip_headsign).toBe('West End');
    const first = plan.stopTimes.filter((s) => s.trip_id === 'PURPLE-A-3');
    expect(first.map((s) => s.arrival_time)).toEqual(['06:00:00', '06:07:00', '06:13:00', '06:20:00']);
    expect(first.map((s) => s.timepoint)).toEqual([1, 0, 0, 1]);
  });

  it('a return-departure override moves the whole return run', () => {
    const plan = planBuild(input({ paired: { pattern: pattern(1), layoverSecs: 600, firstSec: H(6, 45) } }));
    expect(plan.ok && plan.directions[1].departures[0]).toBe(H(6, 45));
  });

  it('validates instead of clamping', () => {
    expect(planBuild(input({ end: { kind: 'last', lastSec: H(5) } }))).toMatchObject({ ok: false });
    expect(planBuild(input({ headwaySecs: 0 }))).toMatchObject({ ok: false });
    expect(planBuild(input({ primary: { ...pattern(0), runSecs: 0 } }))).toMatchObject({ ok: false });
    expect(planBuild(input({ headwaySecs: 60, end: { kind: 'last', lastSec: H(23) } }))).toMatchObject({ ok: false, error: expect.stringContaining('at most') });
    expect(planBuild(input({ paired: { pattern: { ...pattern(1), stops: stops(1, 'E') }, layoverSecs: 300 } }))).toMatchObject({ ok: false });
  });
});

describe('planBuild — additive re-runs and windows', () => {
  // Base all-day pattern: every 30 min 06:00–10:00 westbound.
  const base = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => existingTrip(`W${k}`, 0, H(6) + k * 1800));

  it('a second run 06:30–08:30 every 15 min adds only the new departures; trips outside are untouched', () => {
    const plan = planBuild(input({
      existing: base, firstSec: H(6, 30), end: { kind: 'last', lastSec: H(8, 30) }, headwaySecs: 900, mode: 'add',
      allTripIds: new Set(base.map((t) => t.tripId)),
    }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const totals = planTotals(plan);
    expect(totals.added).toBe(4); // 06:45, 07:15, 07:45, 08:15
    expect(totals.alreadyRun).toBe(5);
    expect(totals.removed).toBe(0);
    expect(plan.directions[0].outside).toBe(4); // 06:00, 09:00, 09:30, 10:00
    expect(plan.removeTripIds).toEqual([]);
    const starts = plan.stopTimes.filter((s) => s.stop_sequence === 1).map((s) => s.departure_time);
    expect(starts).toEqual(['06:45:00', '07:15:00', '07:45:00', '08:15:00']);
  });

  it('replace in the window: keeps ids at matching times, removes the rest, leaves outside trips alone', () => {
    const plan = planBuild(input({
      existing: base, firstSec: H(7), end: { kind: 'last', lastSec: H(8) }, headwaySecs: 1200, mode: 'replace',
      allTripIds: new Set(base.map((t) => t.tripId)),
    }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const d = plan.directions[0];
    // New departures 07:00, 07:20, 07:40, 08:00. 07:00 (W2) and 08:00 (W4) keep ids.
    expect(d.retimed.sort()).toEqual(['W2', 'W4']);
    expect(d.added).toHaveLength(2);
    expect(d.removed).toEqual(['W3']); // 07:30
    expect(d.outside).toBe(6);
    expect(plan.relaidTripIds.sort()).toEqual(['W2', 'W4']);
  });

  it('a kept trip whose times already match is unchanged, not re-laid', () => {
    const p = pattern(0);
    const rows = [0, 420, 780, 1200].map((o, i) => ({ seq: i + 1, arr: secs(H(7) + o), dep: secs(H(7) + o) }));
    const plan = planBuild(input({
      primary: p, existing: [{ ...existingTrip('K', 0, H(7)), rows }], firstSec: H(7), end: { kind: 'count', count: 1 }, mode: 'replace',
    }));
    expect(plan.ok && plan.directions[0].unchanged).toEqual(['K']);
    expect(plan.ok && plan.relaidTripIds).toEqual([]);
  });

  it('hand-edited trips are protected and counted; opting in overwrites them', () => {
    const existing = [existingTrip('H1', 0, H(7), 1200, true), existingTrip('H2', 0, H(7, 30), 1200, true), existingTrip('P', 0, H(7, 10))];
    const kept = planBuild(input({ existing, firstSec: H(7), end: { kind: 'last', lastSec: H(8) }, headwaySecs: 1800, mode: 'replace' }));
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.directions[0].protectedHandEdited.sort()).toEqual(['H1', 'H2']);
    expect(kept.removeTripIds).toEqual(['P']);
    expect(kept.relaidTripIds).toEqual([]);
    // 07:00 and 07:30 are held by the protected trips; only 08:00 is new.
    expect(kept.directions[0].added).toHaveLength(1);

    const over = planBuild(input({ existing, firstSec: H(7), end: { kind: 'last', lastSec: H(8) }, headwaySecs: 1800, mode: 'replace', replaceHandEdited: true }));
    expect(over.ok && over.directions[0].overwrittenHandEdited.sort()).toEqual(['H1', 'H2']);
    expect(over.ok && over.directions[0].protectedHandEdited).toEqual([]);
  });

  it('flags departures within 2 minutes of an existing trip in add mode', () => {
    const plan = planBuild(input({ existing: [existingTrip('X', 0, H(6, 31))], firstSec: H(6), end: { kind: 'count', count: 2 } }));
    expect(plan.ok && plan.directions[0].nearClashes).toBe(1);
  });

  it('other patterns in the same direction are never in scope', () => {
    const other: ExistingTrip = { ...existingTrip('B', 0, H(6)), patternKey: 'branch' };
    const plan = planBuild(input({ existing: [other], mode: 'replace' }));
    expect(plan.ok && plan.removeTripIds).toEqual([]);
    expect(plan.ok && plan.directions[0].added).toHaveLength(5);
  });

  it('frequency encoding writes one template + a half-open window', () => {
    const plan = planBuild(input({ encoding: 'frequency' }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.newTrips).toHaveLength(1);
    expect(plan.frequencies).toEqual([expect.objectContaining({ start_time: '06:00:00', end_time: '08:30:00', headway_secs: 1800 })]);
  });

  it('an overlapping frequency template blocks an additive run with a reason', () => {
    const f: ExistingTrip = { ...existingTrip('F', 0, H(6)), frequencyWindows: [{ startSec: H(5), endSec: H(23) }] };
    expect(planBuild(input({ existing: [f] }))).toMatchObject({ ok: false, error: expect.stringContaining('frequency-based') });
  });
});

function secs(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}
