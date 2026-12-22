import { describe, expect, it } from 'vitest';
import type { StopTime, Trip } from '../../../types/gtfs';
import { planRunTime, withRunTimeRows } from '../runTimeTool';
import { computeTurnarounds, defaultCopyOffset, planCopy, type TripSpanInfo } from '../tripTools';
import { resolveTripIdScheme } from '../tripIdPattern';

const st = (trip_id: string, seq: number, t: string, stop_id = `S${seq}`): StopTime =>
  ({ trip_id, stop_id, stop_sequence: seq, arrival_time: t, departure_time: t }) as StopTime;
const trip = (id: string, dir: 0 | 1 = 0, extra: Partial<Trip> = {}): Trip =>
  ({ trip_id: id, route_id: 'R', service_id: 'WK', direction_id: dir, shape_id: 'S', ...extra }) as Trip;

describe('run-time tool', () => {
  const rows = (id: string, times: string[]) => times.map((t, i) => st(id, i + 1, t));
  const base = {
    patternSeqs: [1, 2, 3, 4],
    profile: [0, 300, 600, 900],
    overwriteHandEdited: false,
  };

  it('total: keeps the start, scales the trip\'s own offsets (a hand-tuned shape survives)', () => {
    const plan = planRunTime({
      ...base, method: 'total', targetSecs: 40 * 60,
      trips: [{ tripId: 'a', handEdited: false, rows: rows('a', ['07:00:00', '07:02:00', '07:12:00', '07:20:00']) }],
    });
    expect(plan.ok).toBe(true);
    expect(plan.rows.get('a')!.map((r) => r.arrival_time)).toEqual(['07:00:00', '07:04:00', '07:24:00', '07:40:00']);
    expect(plan.oldRun).toMatchObject({ median: 1200 });
    expect(plan.newRun).toMatchObject({ median: 2400 });
  });

  it('road: lays times from the profile; blanks stay blank on a timed trip', () => {
    const plan = planRunTime({
      ...base, method: 'road', targetSecs: 0,
      trips: [{ tripId: 'a', handEdited: false, rows: [st('a', 1, '07:00:00'), st('a', 2, ''), st('a', 3, '07:30:00'), st('a', 4, '07:40:00')] }],
    });
    expect(plan.rows.get('a')!.map((r) => r.arrival_time)).toEqual(['07:00:00', '', '07:10:00', '07:15:00']);
  });

  it('road: a fresh trip with one time fills every served stop', () => {
    const plan = planRunTime({
      ...base, method: 'road', targetSecs: 0,
      trips: [{ tripId: 'n', handEdited: false, rows: [st('n', 1, '08:00:00'), st('n', 2, ''), st('n', 3, ''), st('n', 4, '')] }],
    });
    expect(plan.rows.get('n')!.map((r) => r.arrival_time)).toEqual(['08:00:00', '08:05:00', '08:10:00', '08:15:00']);
  });

  it('skips and counts hand-edited trips unless overwriting', () => {
    const trips = [{ tripId: 'h', handEdited: true, rows: rows('h', ['07:00:00', '07:05:00', '07:10:00', '07:20:00']) }];
    const kept = planRunTime({ ...base, method: 'total', targetSecs: 1800, trips });
    expect(kept.skippedHandEdited).toEqual(['h']);
    expect(kept.rows.size).toBe(0);
    const over = planRunTime({ ...base, method: 'total', targetSecs: 1800, trips, overwriteHandEdited: true });
    expect(over.changed).toEqual(['h']);
  });

  it('withRunTimeRows replaces rows in place', () => {
    const all = [...rows('a', ['07:00:00', '07:05:00', '07:10:00', '07:20:00']), st('b', 1, '09:00:00')];
    const plan = planRunTime({ ...base, method: 'total', targetSecs: 2400, trips: [{ tripId: 'a', handEdited: false, rows: all.slice(0, 4) }] });
    const next = withRunTimeRows(all, plan);
    expect(next).toHaveLength(5);
    expect(next[4]).toBe(all[4]);
    expect(next[3].arrival_time).toBe('07:40:00');
  });
});

describe('turnaround column', () => {
  const span = (tripId: string, dir: 0 | 1, start: number, end: number, from: string, to: string, blockId?: string): TripSpanInfo =>
    ({ tripId, directionId: dir, patternKey: '', startSec: start, endSec: end, startStopId: from, endStopId: to, blockId });

  it('pairs each arrival with the next departure back from the terminal', () => {
    const t = computeTurnarounds([
      span('w1', 0, 21600, 22800, 'A', 'B'),
      span('e1', 1, 23100, 24300, 'B', 'A'),
      span('e0', 1, 22000, 23000, 'B', 'A'),
    ], 300);
    expect(t.get('w1')).toMatchObject({ nextTripId: 'e1', layoverSecs: 300, flag: 'ok', via: 'terminal' });
  });

  it('follows the block and flags negative and short layovers', () => {
    const t = computeTurnarounds([
      span('a', 0, 21600, 22800, 'A', 'B', 'B1'),
      span('b', 1, 22700, 24000, 'B', 'A', 'B1'),
      span('c', 0, 24120, 25000, 'A', 'B', 'B1'),
    ], 300);
    expect(t.get('a')).toMatchObject({ nextTripId: 'b', layoverSecs: -100, flag: 'negative', via: 'block' });
    expect(t.get('b')).toMatchObject({ flag: 'short', layoverSecs: 120 });
    expect(t.get('c')).toBeNull();
  });
});

describe('Copy', () => {
  const scheme = resolveTripIdScheme(['P-1', 'P-2'], [], 'P');
  const src = (id: string, start: string, end: string) => ({ trip: trip(id, 0, { block_id: 'B1', _hand_edited: true }), rows: [st(id, 1, start), st(id, 2, end)], windows: [] });

  it('copies one trip N times at the headway, unblocked, ids in the feed pattern', () => {
    const plan = planCopy({
      sources: [src('P-2', '08:00:00', '08:20:00')], copies: 3, offsetSecs: 3600,
      existing: [], schemeFor: () => scheme, allTripIds: new Set(['P-1', 'P-2']),
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.trips.map((t) => t.trip_id)).toEqual(['P-3', 'P-4', 'P-5']);
    expect(plan.trips.every((t) => t.block_id === undefined && !t._hand_edited)).toBe(true);
    expect(plan.starts).toEqual([32400, 36000, 39600]);
  });

  it('a clash with an existing departure blocks Apply with the times named', () => {
    const plan = planCopy({
      sources: [src('P-2', '08:00:00', '08:20:00')], copies: 2, offsetSecs: 3600,
      existing: [{ tripId: 'x', directionId: 0, patternKey: 'S', startSec: 36000, endSec: 37000, startStopId: 'S1', endStopId: 'S2' }],
      schemeFor: () => scheme, allTripIds: new Set(['P-2']),
    });
    expect(plan).toMatchObject({ ok: false, clashes: ['10:00'] });
  });

  it('default offset continues a run of n trips', () => {
    expect(defaultCopyOffset(1, 900)).toBe(900);
    expect(defaultCopyOffset(4, 900)).toBe(3600);
    expect(defaultCopyOffset(1, null)).toBe(1800);
  });
});
