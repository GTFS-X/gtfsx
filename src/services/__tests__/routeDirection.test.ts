// One selected direction per route (services/routeDirection.ts). The Timetable
// toggle, the Routes › Stops Direction select and a click on a route's line on
// the map all go through setRouteDirection, which keeps the two rails' store
// fields in step and remembers the pick per route.
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../store';
import {
  defaultRouteDirection, pickRouteLineHit, restoreRouteDirection, selectRouteDirectionFromMap, setRouteDirection,
} from '../routeDirection';
import { noShapeBucketId } from '../../components/ui/shapePatterns';
import type { RouteStop, Shape, StopTime, Trip } from '../../types/gtfs';

const pts = [{ shape_pt_lat: 0, shape_pt_lon: 0, shape_pt_sequence: 1 }, { shape_pt_lat: 1, shape_pt_lon: 1, shape_pt_sequence: 2 }];
const shape = (shape_id: string, extra: Partial<Shape> = {}): Shape => ({ shape_id, points: pts, ...extra } as Shape);
const trip = (trip_id: string, route_id: string, direction_id: 0 | 1, shape_id?: string): Trip =>
  ({ trip_id, route_id, service_id: 'wk', direction_id, shape_id });
const rs = (route_id: string, shape_id: string, direction_id: 0 | 1): RouteStop =>
  ({ route_id, stop_id: `s-${shape_id}`, direction_id, stop_sequence: 1, _snapped: false, shape_id, _uid: `u-${shape_id}` } as RouteStop);
const st = (trip_id: string, time: string): StopTime =>
  ({ trip_id, stop_id: 'x', stop_sequence: 1, arrival_time: time, departure_time: time } as StopTime);

function seed() {
  useStore.setState({
    routes: [
      { route_id: 'purple', route_type: 3, route_color: '9900cc', route_text_color: 'ffffff', agency_id: 'a', route_short_name: 'P', route_long_name: '' },
      { route_id: 'gold', route_type: 3, route_color: 'ffcc00', route_text_color: '000000', agency_id: 'a', route_short_name: 'G', route_long_name: '' },
    ] as never,
    calendars: [{ service_id: 'wk' }] as never,
    calendarDates: [],
    // purple: out-and-back (east = dir 0, west = dir 1); westbound starts first.
    // gold: one direction only.
    trips: [trip('p0', 'purple', 0, 'east'), trip('p1', 'purple', 1, 'west'), trip('g0', 'gold', 0, 'gold-shape')],
    stopTimes: [st('p0', '08:00:00'), st('p1', '07:06:00'), st('g0', '09:00:00')],
    shapes: [shape('east'), shape('west'), shape('gold-shape')],
    routeStops: [rs('purple', 'east', 0), rs('purple', 'west', 1), rs('gold', 'gold-shape', 0)],
    routeDirections: {},
    selectedRouteId: 'purple',
    editingRouteId: 'purple',
    timetableServiceId: null,
    timetableDirectionId: 0,
    timetableShapeId: 'east',
    stopPlacementDirection: 0,
    stopsPanelShapeId: 'east',
    mapMode: 'select',
  });
}
beforeEach(seed);

const rails = () => {
  const s = useStore.getState();
  return {
    timetable: [s.timetableDirectionId, s.timetableShapeId],
    stops: [s.stopPlacementDirection, s.stopsPanelShapeId],
  };
};

describe('setRouteDirection — the two rails stay in sync', () => {
  it('a Timetable pick moves the Routes › Stops select', () => {
    setRouteDirection('purple', 1, 'west'); // Timetable toggle → Westbound
    expect(rails()).toEqual({ timetable: [1, 'west'], stops: [1, 'west'] });
  });

  it('a Stops-tab pick moves the Timetable toggle', () => {
    setRouteDirection('purple', 1, 'west');
    setRouteDirection('purple', 0, 'east'); // Stops select → Eastbound
    expect(rails()).toEqual({ timetable: [0, 'east'], stops: [0, 'east'] });
  });

  it('a direction-only pick resolves each rail to that direction\'s pattern', () => {
    setRouteDirection('purple', 1);
    expect(rails()).toEqual({ timetable: [1, 'west'], stops: [1, 'west'] });
    expect(useStore.getState().routeDirections.purple).toEqual({ directionId: 1, shapeId: 'west' });
  });

  it('keeps the timetable on its "No shape" bucket while the Stops rail falls back to a real shape', () => {
    // A shapeless ghost trip in direction 1 gives the timetable a bucket pattern.
    useStore.setState({ trips: [...useStore.getState().trips, trip('ghost', 'purple', 1)] });
    const bucket = noShapeBucketId(1);
    setRouteDirection('purple', 1, bucket);
    const s = useStore.getState();
    expect(s.timetableShapeId).toBe(bucket);
    expect(s.timetableDirectionId).toBe(1);
    expect([s.stopPlacementDirection, s.stopsPanelShapeId]).toEqual([1, 'west']);
  });

  it('a route that is not selected is only remembered, not pushed into the rails', () => {
    setRouteDirection('gold', 0, 'gold-shape');
    expect(rails()).toEqual({ timetable: [0, 'east'], stops: [0, 'east'] });
    expect(useStore.getState().routeDirections.gold).toEqual({ directionId: 0, shapeId: 'gold-shape' });
  });

  it('shapeless route: plain direction toggles sync with no shape', () => {
    useStore.setState({ trips: [], shapes: [], routeStops: [], timetableShapeId: null, stopsPanelShapeId: null });
    setRouteDirection('purple', 1);
    expect(rails()).toEqual({ timetable: [1, null], stops: [1, null] });
  });

  it('a direction with no pattern on a shaped route leaves the timetable alone', () => {
    useStore.setState({ selectedRouteId: 'gold', editingRouteId: 'gold', timetableShapeId: 'gold-shape', stopsPanelShapeId: 'gold-shape' });
    setRouteDirection('gold', 1);
    const s = useStore.getState();
    expect([s.timetableDirectionId, s.timetableShapeId]).toEqual([0, 'gold-shape']);
  });
});

describe('switching routes', () => {
  it('restores each route\'s remembered direction', () => {
    setRouteDirection('purple', 1, 'west');
    useStore.getState().selectRoute('gold');
    restoreRouteDirection('gold');
    expect(rails()).toEqual({ timetable: [0, 'gold-shape'], stops: [0, 'gold-shape'] });
    useStore.getState().selectRoute('purple');
    restoreRouteDirection('purple');
    expect(rails()).toEqual({ timetable: [1, 'west'], stops: [1, 'west'] });
  });

  it('defaults a never-picked route to the direction whose service starts first', () => {
    expect(defaultRouteDirection(useStore.getState(), 'purple')).toBe(1); // west 07:06 < east 08:00
    restoreRouteDirection('purple');
    expect(rails()).toEqual({ timetable: [1, 'west'], stops: [1, 'west'] });
  });

  it('a new feed forgets the old feed\'s picks', async () => {
    setRouteDirection('purple', 1);
    const { loadingFeed } = await import('../../store/history');
    loadingFeed(() => undefined);
    expect(useStore.getState().routeDirections).toEqual({});
  });
});

describe('map click → direction', () => {
  const hit = (route_id: string, shape_id: string, direction_id: 0 | 1) =>
    ({ layer: { id: 'route-lines' }, properties: { route_id, shape_id, direction_id } });

  it('clicking a direction\'s line selects that route + direction on both rails', () => {
    useStore.setState({ selectedRouteId: 'gold' });
    const dir = selectRouteDirectionFromMap('purple', 'west', 0);
    expect(dir).toBe(1);
    expect(useStore.getState().selectedRouteId).toBe('purple');
    expect(rails()).toEqual({ timetable: [1, 'west'], stops: [1, 'west'] });
  });

  it('resolves a trip-less shape\'s direction from its route_stops, not the map default 0', () => {
    useStore.setState({
      trips: [trip('p0', 'purple', 0, 'east')],
      timetableShapeId: 'east',
    });
    expect(selectRouteDirectionFromMap('purple', 'west', 0)).toBe(1);
  });

  it('topmost route wins when routes overlap', () => {
    const picked = pickRouteLineHit([hit('gold', 'gold-shape', 0), hit('purple', 'east', 0)], { routeId: 'purple', directionId: 0, shapeId: 'east' });
    expect(picked?.properties.route_id).toBe('gold');
  });

  it('on a shared trunk of the selected route, keeps the current direction', () => {
    const hits = [hit('purple', 'west', 1), hit('purple', 'east', 0)];
    expect(pickRouteLineHit(hits, { routeId: 'purple', directionId: 0, shapeId: 'east' })?.properties.shape_id).toBe('east');
    expect(pickRouteLineHit(hits, { routeId: 'purple', directionId: 1, shapeId: 'west' })?.properties.shape_id).toBe('west');
  });

  it('an unshared segment switches direction', () => {
    const picked = pickRouteLineHit([hit('purple', 'west', 1)], { routeId: 'purple', directionId: 0, shapeId: 'east' });
    expect(picked?.properties.shape_id).toBe('west');
  });

  it('ignores non-route layers and empty hits', () => {
    expect(pickRouteLineHit([{ layer: { id: 'stop-circles' }, properties: {} }], { routeId: null, directionId: 0, shapeId: null })).toBeUndefined();
    expect(pickRouteLineHit(undefined, { routeId: null, directionId: 0, shapeId: null })).toBeUndefined();
  });
});
