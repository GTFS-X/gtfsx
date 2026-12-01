// @vitest-environment jsdom
// A new flex zone's route defaults to route_type 3 (Bus), not the extended 715
// (Demand and Response Bus Service): the MobilityData validator reports 715 as
// out of range and NTD/RTAP reviewers asked agencies to change it. Nothing may
// identify a flex route by route_type, so a type-3 route linked to a zone must
// still land in the Routes panel's Flex section (and stay out of the fixed
// list), and an explicit or imported 715 must be left alone. The export-time
// synthesized route (zone with no route) is covered in flexMicrotransit.test.ts.
import '../../../test-utils/dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { resetStore, store } from '../../../test-utils/store';
import type { Route, Trip } from '../../../types/gtfs';
import type { FlexZone } from '../../../store/flexSlice';
import { RouteList } from '../RouteList';
import { createFlexZoneWithRoute, FLEX_DEFAULT_ROUTE_TYPE } from '../../flex/flexHelpers';
import { isFlexRoute } from '../../timetable/flexRouteMatch';

const SQUARE: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]] },
  }],
};

const route = (route_id: string, short: string, long: string, route_type = 3): Route =>
  ({ route_id, route_short_name: short, route_long_name: long, route_type, route_color: '336699' }) as Route;
const zone = (id: string, routeId: string | undefined, name: string): FlexZone =>
  ({ id, name, bufferMiles: 0, routeId, geojson: SQUARE }) as unknown as FlexZone;

/** The Flex section is the block under the "Flex (N)" heading. */
function flexSection(): HTMLElement {
  const heading = screen.getByText(/^Flex \(\d+\)$/);
  return heading.parentElement as HTMLElement;
}

describe('flex route default route_type', () => {
  beforeEach(() => resetStore({ routes: [], trips: [], flexZones: [] }));

  it('is Bus (3)', () => {
    expect(FLEX_DEFAULT_ROUTE_TYPE).toBe(3);
  });

  it('creates a new zone\'s route as route_type 3', () => {
    createFlexZoneWithRoute({ id: 'z-new', name: 'Northside Dial-a-Ride', bufferMiles: 0, geojson: SQUARE });
    const z = store().flexZones.find((f) => f.id === 'z-new')!;
    const r = store().routes.find((x) => x.route_id === z.routeId)!;
    expect(r.route_type).toBe(3);
  });

  it('keeps an explicitly chosen 715 on an existing route (no rewrite)', () => {
    resetStore({ routes: [route('DAR', '', 'Dial-a-Ride', 715)], flexZones: [] });
    createFlexZoneWithRoute({ id: 'z', name: 'Dial-a-Ride', bufferMiles: 0, geojson: SQUARE, routeId: 'DAR' });
    expect(store().routes).toHaveLength(1);
    expect(store().routes[0].route_type).toBe(715);
  });
});

describe('Flex section uses zone linkage, not route_type', () => {
  it('lists a type-3 route linked to a zone under Flex and not among fixed routes', () => {
    // BSB-style: a paratransit route hand-changed from 715 to 3.
    resetStore({
      routes: [route('R1', '1', 'Downtown Loop'), route('PARA', '', 'Paratransit', 3)],
      trips: [{ trip_id: 'T1', route_id: 'R1', service_id: 'WK' } as Trip],
      flexZones: [zone('z-para', 'PARA', 'Paratransit')],
    });
    render(<RouteList />);
    const flex = flexSection();
    expect(within(flex).getByText('Paratransit')).toBeInTheDocument();
    expect(screen.getByText(/^Flex \(1\)$/)).toBeInTheDocument();
    // Only one "Paratransit" row in the whole panel: the Flex one.
    expect(screen.getAllByText('Paratransit')).toHaveLength(1);
    expect(isFlexRoute(store().routes[1], store().flexZones, store().routes)).toBe(true);
    expect(isFlexRoute(store().routes[0], store().flexZones, store().routes)).toBe(false);
  });

  it('still lists a 715 route linked to a zone under Flex', () => {
    resetStore({
      routes: [route('R1', '1', 'Downtown Loop'), route('DAR', '', 'Dial-a-Ride', 715)],
      trips: [{ trip_id: 'T1', route_id: 'R1', service_id: 'WK' } as Trip],
      flexZones: [zone('z-dar', 'DAR', 'Dial-a-Ride')],
    });
    render(<RouteList />);
    expect(within(flexSection()).getByText('Dial-a-Ride')).toBeInTheDocument();
    expect(screen.getAllByText('Dial-a-Ride')).toHaveLength(1);
  });
});
