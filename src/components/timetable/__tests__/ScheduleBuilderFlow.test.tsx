// @vitest-environment jsdom
// Rendered schedule-tool flows through TimetableGrid (decisions 2026-12-22):
//   - a first build lays both directions (return after the layover), names
//     trips in the feed's pattern, defaults the headsign to the destination,
//     auto-blocks, and is ONE undo step;
//   - Cancel leaves the exported GTFS byte-identical and records no history;
//   - a second, windowed run is additive and touches nothing outside it;
//   - typing a time marks the trip hand-edited (same undo step) and the
//     builder's replace mode protects and counts it;
//   - Run time defaults to the day type on screen, not every day type.
import '../../../test-utils/dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import JSZip from 'jszip';
import { resetStore, store } from '../../../test-utils/store';
import { historyDepths, undo } from '../../../store/history';
import type { Calendar, Route, RouteStop, Stop, StopTime, Trip } from '../../../types/gtfs';
import { exportGtfsZip } from '../../../services/gtfsExport';
import { clearRoadEstimateCache } from '../../../services/schedule/roadEstimateCache';
import { TimetableGrid } from '../TimetableGrid';

// Road network: 2 car-minutes per segment (×1.3, +18 s dwell → an 8-minute run
// over four stops). No network in tests.
vi.mock('../../../services/travelTime', async (orig) => ({
  ...(await orig<typeof import('../../../services/travelTime')>()),
  estimateStopTravelByRoad: vi.fn(async (coords: unknown[]) => coords.map((_, i) => i * 120)),
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => clearRoadEstimateCache());

const route: Route = { route_id: 'R', route_short_name: '10', route_long_name: 'Ten', route_type: 3, agency_id: 'A', route_color: '', route_text_color: '' };
const stop = (id: string, lat: number): Stop => ({ stop_id: id, stop_name: `Stop ${id}`, stop_lat: lat, stop_lon: -111, location_type: 0 }) as Stop;
const rs = (stop_id: string, dir: 0 | 1, seq: number): RouteStop => ({ route_id: 'R', stop_id, direction_id: dir, stop_sequence: seq }) as RouteStop;
const cal = (id: string, weekday: 0 | 1): Calendar => ({
  service_id: id, monday: weekday, tuesday: weekday, wednesday: weekday, thursday: weekday, friday: weekday,
  saturday: weekday ? 0 : 1, sunday: 0, start_date: '20260101', end_date: '20261231',
}) as Calendar;
const hhmm = (sec: number) => `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:00`;

/** A dir-0 trip A→D starting at `startMin` (minutes after midnight), 20-min run. */
function baseTrip(id: string, startMin: number, service = 'WK'): { trip: Trip; rows: StopTime[] } {
  const s = startMin * 60;
  return {
    trip: { trip_id: id, route_id: 'R', service_id: service, direction_id: 0, trip_headsign: 'Downtown' },
    rows: ['A', 'B', 'C', 'D'].map((stop_id, i) => ({
      trip_id: id, stop_id, stop_sequence: i + 1, arrival_time: hhmm(s + i * 400), departure_time: hhmm(s + i * 400),
    }) as StopTime),
  };
}

function seed(trips: { trip: Trip; rows: StopTime[] }[] = [], calendars = [cal('WK', 1)]) {
  resetStore({
    routes: [route],
    stops: [stop('A', 45), stop('B', 45.01), stop('C', 45.02), stop('D', 45.03)],
    routeStops: [
      rs('A', 0, 1), rs('B', 0, 2), rs('C', 0, 3), rs('D', 0, 4),
      rs('D', 1, 1), rs('C', 1, 2), rs('B', 1, 3), rs('A', 1, 4),
    ],
    trips: trips.map((t) => t.trip),
    stopTimes: trips.flatMap((t) => t.rows),
    calendars,
    selectedRouteId: 'R',
    timetableDirectionId: 0,
  });
}

async function exportFiles(): Promise<Record<string, string>> {
  const blob = await exportGtfsZip();
  const buf = typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : await new Response(blob).arrayBuffer();
  const zip = await JSZip.loadAsync(buf);
  const out: Record<string, string> = {};
  for (const name of Object.keys(zip.files).sort()) out[name] = await zip.file(name)!.async('string');
  return out;
}

const region = () => screen.getByRole('region', { name: 'Build schedule' });
async function setField(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const el = within(region()).getByLabelText(label);
  await user.clear(el);
  await user.type(el, value);
}

describe('Build schedule — first build', () => {
  it('lays both directions, pairs the return after the layover, auto-blocks, one undo step', async () => {
    seed();
    const user = userEvent.setup();
    render(<TimetableGrid />);
    await user.click(screen.getByRole('button', { name: 'Build schedule' }));
    // The road estimate (8 min) fills the run time before anything is built.
    expect(await within(region()).findAllByText(/Road network: 8 min/)).toHaveLength(2);
    await setField(user, 'Last departure', '08:00');

    await user.click(await within(region()).findByRole('button', { name: 'Build 10 trips' }));

    const s = store();
    const out = s.trips.filter((t) => t.direction_id === 0);
    const back = s.trips.filter((t) => t.direction_id === 1);
    expect(out).toHaveLength(5);
    expect(back).toHaveLength(5);
    // Destination headsigns, never the route name; fallback ids <route>-<n>.
    expect(new Set(out.map((t) => t.trip_headsign))).toEqual(new Set(['Stop D']));
    expect(new Set(back.map((t) => t.trip_headsign))).toEqual(new Set(['Stop A']));
    expect(out.map((t) => t.trip_id)).toEqual(['10-1', '10-2', '10-3', '10-4', '10-5']);
    const first = (id: string) => s.stopTimes.find((r) => r.trip_id === id && r.stop_sequence === 1)?.departure_time;
    expect(out.map((t) => first(t.trip_id))).toEqual(['06:00:00', '06:30:00', '07:00:00', '07:30:00', '08:00:00']);
    // 06:00 + 8 min run + 5 min layover (max of 10% of the round trip, 5 min).
    expect(first(back[0].trip_id)).toBe('06:13:00');
    // One bus covers a 26-minute cycle at a 30-minute headway.
    expect(new Set(s.trips.map((t) => t.block_id))).toEqual(new Set(['B1']));
    expect(s.routes[0]._min_layover_min).toBe(5);

    expect(historyDepths().undo).toBe(1);
    act(() => { undo(); });
    expect(store().trips).toEqual([]);
    expect(store().routes[0]._min_layover_min).toBeUndefined();
  });

  it('follows the feed\'s trip-id pattern', async () => {
    seed([baseTrip('PURPLE-A-1', 360), baseTrip('PURPLE-A-2', 390)]);
    const user = userEvent.setup();
    render(<TimetableGrid />);
    await user.click(screen.getByRole('button', { name: /Build schedule…/ }));
    await user.click(within(region()).getByRole('checkbox', { name: /Build .* too/ }));
    await setField(user, 'First departure', '07:00');
    await setField(user, 'Last departure', '07:30');
    await user.click(await within(region()).findByRole('button', { name: 'Add 2 trips' }));
    expect(store().trips.map((t) => t.trip_id)).toEqual(['PURPLE-A-1', 'PURPLE-A-2', 'PURPLE-A-3', 'PURPLE-A-4']);
    // Existing headsign wins over the last stop name.
    expect(store().trips[3].trip_headsign).toBe('Downtown');
  });
});

describe('Build schedule — Cancel never changes the feed', () => {
  it('exports byte-identical GTFS and records no history after open, edit, cancel', async () => {
    seed([baseTrip('t1', 360), baseTrip('t2', 390)]);
    const before = await exportFiles();
    const user = userEvent.setup();
    render(<TimetableGrid />);
    await user.click(screen.getByRole('button', { name: /Build schedule…/ }));
    await within(region()).findAllByText(/Road network: 8 min/);
    await setField(user, 'First departure', '05:00');
    await setField(user, 'Headway (minutes)', '10');
    await user.click(within(region()).getByRole('radio', { name: 'Replace trips in this window' }));
    await user.click(within(region()).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('region', { name: 'Build schedule' })).not.toBeInTheDocument();
    expect(historyDepths().undo).toBe(0);
    expect(await exportFiles()).toEqual(before);
  });
});

describe('Build schedule — re-runnable and additive', () => {
  // Base: every 30 min 06:00–10:00 westbound.
  const base = () => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => baseTrip(`W-${k + 1}`, 360 + k * 30));

  it('a 06:30–08:30 every-15 run adds only the missing departures; trips outside are untouched', async () => {
    seed(base());
    const rowsBefore = store().stopTimes;
    const user = userEvent.setup();
    render(<TimetableGrid />);
    await user.click(screen.getByRole('button', { name: /Build schedule…/ }));
    await user.click(within(region()).getByRole('checkbox', { name: /Build .* too/ }));
    // Read back from the trips on screen.
    expect(within(region()).getByLabelText('First departure')).toHaveValue('06:00');
    expect(within(region()).getByLabelText('Headway (minutes)')).toHaveValue(30);
    await setField(user, 'First departure', '06:30');
    await setField(user, 'Last departure', '08:30');
    await setField(user, 'Headway (minutes)', '15');

    expect(within(region()).getByRole('radio', { name: 'Add alongside existing trips' })).toBeChecked();
    expect(within(region()).getByText(/adds 4 · 5 already run at those times · 4 outside the window untouched/)).toBeInTheDocument();
    await user.click(within(region()).getByRole('button', { name: 'Add 4 trips' }));

    const s = store();
    expect(s.trips).toHaveLength(13);
    expect(s.trips.slice(9).map((t) => t.trip_id)).toEqual(['W-10', 'W-11', 'W-12', 'W-13']);
    // Every original row is the same object: nothing outside (or inside) was rewritten.
    for (const r of rowsBefore) expect(s.stopTimes).toContain(r);
    expect(historyDepths().undo).toBe(1);
  });

  it('typing a time flags the trip hand-edited in the same step; replace mode keeps and counts it', async () => {
    seed(base());
    const user = userEvent.setup();
    render(<TimetableGrid />);
    // W-3 (07:00) — its stop C cell.
    const cell = document.querySelector<HTMLInputElement>('input[data-ti="2"][data-si="2"]:not([data-part="d"])')!;
    await user.clear(cell);
    await user.type(cell, '07:16{Enter}');
    expect(store().trips.find((t) => t.trip_id === 'W-3')?._hand_edited).toBe(true);
    expect(historyDepths().undo).toBe(1);
    expect(screen.getAllByLabelText('Hand-edited')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: /Build schedule…/ }));
    await user.click(within(region()).getByRole('checkbox', { name: /Build .* too/ }));
    await setField(user, 'First departure', '06:45');
    await setField(user, 'Last departure', '07:45');
    await user.click(within(region()).getByRole('radio', { name: 'Replace trips in this window' }));
    expect(within(region()).getByText(/1 hand-edited trip kept/)).toBeInTheDocument();
    await user.click(within(region()).getByRole('button', { name: /Replace in window/ }));
    const s = store();
    // W-3 kept as typed; the non-hand-edited W-4 (07:30) replaced.
    expect(s.stopTimes.find((r) => r.trip_id === 'W-3' && r.stop_sequence === 3)?.arrival_time).toBe('07:16:00');
    expect(s.trips.some((t) => t.trip_id === 'W-4')).toBe(false);
    expect(s.trips.filter((t) => t.trip_id === 'W-1' || t.trip_id === 'W-9')).toHaveLength(2);
  });
});

describe('Run time — scope defaults to what is on screen', () => {
  it('re-times this day type only; other day types are opt-in', async () => {
    seed([baseTrip('wk1', 360), baseTrip('wk2', 420), baseTrip('sa1', 360, 'SAT')], [cal('WK', 1), cal('SAT', 0)]);
    const satRows = store().stopTimes.filter((r) => r.trip_id === 'sa1');
    const user = userEvent.setup();
    render(<TimetableGrid />);
    await user.click(screen.getByRole('button', { name: /Run time: all 2 trips/ }));
    expect(screen.getByRole('checkbox', { name: /Also SAT/ })).not.toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Total minutes' }));
    const min = screen.getByLabelText('Run time (minutes)');
    await user.clear(min);
    await user.type(min, '30');
    await user.click(screen.getByRole('button', { name: 'Re-time 2 trips' }));

    const s = store();
    const end = (id: string) => s.stopTimes.find((r) => r.trip_id === id && r.stop_sequence === 4)?.arrival_time;
    expect(end('wk1')).toBe('06:30:00');
    expect(end('wk2')).toBe('07:30:00');
    expect(s.stopTimes.filter((r) => r.trip_id === 'sa1')).toEqual(satRows);
    expect(historyDepths().undo).toBe(1);
  });
});
