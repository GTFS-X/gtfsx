import { findFlexZoneRoute } from '../flex/flexHelpers';
import type { FlexZone } from '../../store/flexSlice';
import type { Route } from '../../types/gtfs';

/**
 * GTFS extended route_type for Demand and Response Bus Service. New flex routes
 * are created as Bus (3) now (FLEX_DEFAULT_ROUTE_TYPE), so this only recognizes
 * a 715 route that has no zone attached (an imported feed, or a user's pick).
 */
export const FLEX_ROUTE_TYPE = 715;

/**
 * The flex zone a route is paired with, if any. Inverts flexHelpers'
 * findFlexZoneRoute (zone → route) so the pairing rule — explicit
 * zone.routeId first, legacy name match as fallback — has one definition.
 */
export function findFlexZoneForRoute(
  route: Route,
  zones: FlexZone[],
  routes: Route[],
): FlexZone | undefined {
  return zones.find((z) => findFlexZoneRoute(routes, z)?.route_id === route.route_id);
}

/**
 * True when a route is demand-response: it's zone-paired (whatever its
 * route_type, normally 3), or it carries the extended 715 route_type. Such a
 * route's trip is synthesized at export time (materializeFlex), so it has no
 * trips in the store and must not be shown the fixed-route timetable empty
 * state.
 */
export function isFlexRoute(route: Route, zones: FlexZone[], routes: Route[]): boolean {
  return route.route_type === FLEX_ROUTE_TYPE || !!findFlexZoneForRoute(route, zones, routes);
}
