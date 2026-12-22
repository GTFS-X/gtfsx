// Regression: a route's stop list re-imported with a run of stops listed twice.
//
// Reproduced from Mark's `streamline_purple_alt-3` export (staging, 2026-12-22,
// route 6852 Purpleline, eastbound shape 28770). GTFS numbers each trip's stops
// on its own; the editor uses stop_sequence as the column id every trip on a
// pattern shares. The Streamline source feed numbers its short-turns from 0, so
// on import the weekend short-turns (Main & College … Bozeman Health, 0..15)
// sat under the long trip's first columns (Fallon & Cottonwood …, 0..23): 144
// of 803 Purpleline rows under another stop's column. Every later edit keyed by
// stop_sequence (remove, reorder, Build schedule) compounded it, until the
// export held two numberings for one shape: 9 weekend trips at 0..14 and 12
// built weekday trips at 0..7,16..23. Re-importing took the first trip's 15
// stops and backfillMissingRouteStops appended 16..23 from the others: Main &
// Rouse … Ellis & Highland twice, 23 stops. The load path did the same to the
// saved draft (pattern 0..7,16..23 + weekend rows at 8..14 → 23 columns).
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { importGtfsZip } from '../gtfsParse';
import { alignStopTimesToPatterns, repairRouteStops } from '../routeStopMigration';
import type { RouteStop, StopTime, Trip } from '../../types/gtfs';

const ROUTE = '6852';
const SHAPE = '28770';

const rs = (stop_id: string, stop_sequence: number): RouteStop => ({
  route_id: ROUTE, stop_id, direction_id: 1, stop_sequence, _snapped: true, shape_id: SHAPE,
});
const trip = (trip_id: string, shape_id: string | null = SHAPE): Trip =>
  ({ trip_id, route_id: ROUTE, service_id: 'WK', direction_id: 1, shape_id: shape_id ?? undefined }) as Trip;
/** One row per [stop_id, stop_sequence]; times one minute apart. */
const rows = (trip_id: string, spec: [string, number][], startMin = 8 * 60): StopTime[] =>
  spec.map(([stop_id, stop_sequence], i) => {
    const m = startMin + i;
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
    return { trip_id, stop_id, stop_sequence, arrival_time: t, departure_time: t };
  });
const seqd = (ids: string[], from = 0): [string, number][] => ids.map((id, i) => [id, from + i]);

/** Every row sits under a column naming its own stop. */
function misplaced(routeStops: RouteStop[], trips: Trip[], stopTimes: StopTime[]): number {
  let bad = 0;
  for (const t of trips) {
    const cols = new Map(routeStops.filter((r) => r.shape_id === t.shape_id).map((r) => [r.stop_sequence, r.stop_id]));
    for (const st of stopTimes) if (st.trip_id === t.trip_id && cols.get(st.stop_sequence) !== st.stop_id) bad++;
  }
  return bad;
}
const pattern = (routeStops: RouteStop[]) =>
  routeStops.filter((r) => r.shape_id === SHAPE).sort((a, b) => a.stop_sequence - b.stop_sequence).map((r) => r.stop_id);

// Purpleline eastbound, shortened names.
const WEST = ['FALLON', 'RESORT', 'EAGLE', 'ASPEN', 'YELLOWSTONE', 'GOLDEN', 'LAREDO', 'HARMON'];
const MID = ['COLLEGE', '23RD', 'AMBANK', '11TH', 'BAB7', 'BAB3', 'TRACY'];
const EAST = ['ROUSE', 'LIBRARY', 'LINDLEY', 'HIGHLAND', 'TANDC', 'HAGGERTY', 'ELLIS'];
const END = 'HEALTH';

describe('alignStopTimesToPatterns', () => {
  it('moves a short-turn numbered from 0 under its own stops, keeping the pattern and its numbering', () => {
    const full = [...WEST, ...MID, 'BLACK', ...EAST, END];
    const routeStops = full.map((id, i) => rs(id, i));
    const trips = [trip('G-2'), trip('WKND')];
    const stopTimes = [...rows('G-2', seqd(full)), ...rows('WKND', seqd([...MID, 'BLACK', ...EAST, END]))];
    expect(misplaced(routeStops, trips, stopTimes)).toBe(16);

    const out = alignStopTimesToPatterns(routeStops, trips, stopTimes);
    expect(out.routeStops).toBe(routeStops); // no column added, none renumbered
    expect(misplaced(out.routeStops, trips, out.stopTimes)).toBe(0);
    const wknd = out.stopTimes.filter((st) => st.trip_id === 'WKND');
    expect(wknd.map((st) => st.stop_sequence)).toEqual(Array.from({ length: 16 }, (_, i) => i + 8));
    // Times ride along with their row.
    expect(wknd[0]).toMatchObject({ stop_id: 'COLLEGE', departure_time: '08:00:00' });
    // The long trip is untouched.
    expect(out.stopTimes.filter((st) => st.trip_id === 'G-2')).toEqual(stopTimes.filter((st) => st.trip_id === 'G-2'));
  });

  it('returns both inputs by reference when every trip already lines up', () => {
    const ids = [...MID, ...EAST];
    const routeStops = ids.map((id, i) => rs(id, i + 1)); // GTFS 1-based numbering is fine
    const trips = [trip('A'), trip('B')];
    const stopTimes = [...rows('A', seqd(ids, 1)), ...rows('B', seqd(ids.slice(0, 5), 1))];
    const out = alignStopTimesToPatterns(routeStops, trips, stopTimes);
    expect(out.routeStops).toBe(routeStops);
    expect(out.stopTimes).toBe(stopTimes);
  });

  it('adds a stop the pattern lacks in place (between its neighbours), not appended at the end', () => {
    const ids = [...MID, ...EAST];
    const routeStops = ids.map((id, i) => rs(id, i));
    const trips = [trip('SHORT'), trip('LONG')];
    const longIds = [...WEST.slice(-2), ...MID, 'BLACK', ...EAST, END];
    const stopTimes = [...rows('SHORT', seqd(ids)), ...rows('LONG', seqd(longIds))];

    const out = alignStopTimesToPatterns(routeStops, trips, stopTimes);
    expect(pattern(out.routeStops)).toEqual(longIds);
    expect(out.routeStops.map((r) => r.stop_sequence).sort((a, b) => a - b)).toEqual(longIds.map((_, i) => i));
    expect(misplaced(out.routeStops, trips, out.stopTimes)).toBe(0);
  });

  it('lines up a loop that visits a stop twice', () => {
    const loop = ['HUB', 'A', 'B', 'C', 'HUB', 'D', 'E', 'HUB'];
    const routeStops = loop.map((id, i) => rs(id, i));
    const trips = [trip('FULL'), trip('PART')];
    // Starts at the hub's SECOND visit, numbered from 0.
    const stopTimes = [...rows('FULL', seqd(loop)), ...rows('PART', seqd(['HUB', 'D', 'E', 'HUB']))];
    const out = alignStopTimesToPatterns(routeStops, trips, stopTimes);
    expect(out.routeStops).toBe(routeStops);
    expect(out.stopTimes.filter((st) => st.trip_id === 'PART').map((st) => st.stop_sequence)).toEqual([4, 5, 6, 7]);
  });

  it('leaves a shapeless trip beside shaped patterns to the backfill', () => {
    const routeStops = MID.map((id, i) => rs(id, i));
    const trips = [trip('A'), trip('NOSHAPE', null)];
    const stopTimes = [...rows('A', seqd(MID)), ...rows('NOSHAPE', seqd(EAST))];
    const out = alignStopTimesToPatterns(routeStops, trips, stopTimes);
    expect(out.stopTimes).toBe(stopTimes);
  });
});

describe('Mark’s streamline_purple export: no stop run listed twice', () => {
  // The two numberings the export carried for shape 28770.
  const weekendIds = ['MALL', ...MID, ...EAST]; // 0..14, no Bozeman Health
  const builtSpec: [string, number][] = [...seqd(['MALL', ...MID]), ...seqd([...EAST, END], 16)]; // 0..7,16..23
  const trips = [trip('WKND-R1-15'), trip('Purpleline-25')];
  const stopTimes = [...rows('WKND-R1-15', seqd(weekendIds)), ...rows('Purpleline-25', builtSpec)];
  const wanted = ['MALL', ...MID, ...EAST, END];

  it('re-import: the 16-stop pattern, once each (was 23 with the east run twice)', async () => {
    const csv = (header: string, lines: string[]) => [header, ...lines].join('\n') + '\n';
    const allStops = [...new Set([...weekendIds, END])];
    const files: Record<string, string> = {
      'agency.txt': 'agency_id,agency_name,agency_url,agency_timezone\nA,Streamline,https://x.test,America/Denver\n',
      'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,1,1,20260101,20261231\n',
      'routes.txt': `route_id,agency_id,route_short_name,route_type\n${ROUTE},A,Purpleline,3\n`,
      'stops.txt': csv('stop_id,stop_name,stop_lat,stop_lon', allStops.map((id, i) => `${id},${id},45.${600 + i},-111.0`)),
      'shapes.txt': csv('shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence', [`${SHAPE},45.6,-111.0,0`, `${SHAPE},45.7,-111.0,1`]),
      'trips.txt': csv('route_id,service_id,trip_id,direction_id,shape_id', trips.map((t) => `${ROUTE},WK,${t.trip_id},1,${SHAPE}`)),
      'stop_times.txt': csv('trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        stopTimes.map((st) => `${st.trip_id},${st.arrival_time},${st.departure_time},${st.stop_id},${st.stop_sequence}`)),
    };
    const zip = new JSZip();
    for (const [name, body] of Object.entries(files)) zip.file(name, body);
    const data = await importGtfsZip((await zip.generateAsync({ type: 'uint8array' })) as unknown as File);

    expect(pattern(data.routeStops)).toEqual(wanted);
    const dataTrips = data.trips.filter((t) => t.route_id === ROUTE);
    expect(misplaced(data.routeStops, dataTrips, data.stopTimes)).toBe(0);
  });

  it('opening the saved draft heals it instead of adding the run a second time', () => {
    // The draft's own stop list matched the built trips (0..7,16..23); the
    // weekend trips' Rouse … Ellis rows at 8..14 had no column.
    const draftRouteStops = builtSpec.map(([id, seq]) => rs(id, seq));
    const fixed = repairRouteStops(draftRouteStops, trips, stopTimes);
    expect(pattern(fixed.routeStops)).toEqual(wanted);
    expect(fixed.repaired).toBe(true);
    expect(misplaced(fixed.routeStops, trips, fixed.stopTimes)).toBe(0);
    expect(fixed.stopTimes.filter((st) => st.trip_id === 'WKND-R1-15').map((st) => st.stop_sequence))
      .toEqual([0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22]);
  });
});
