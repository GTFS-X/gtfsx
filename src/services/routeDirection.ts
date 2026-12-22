// One selected direction per route, shared by every surface that picks one.
//
// Three places let the user choose a route's direction: the Timetable toolbar
// (bottom panel; also the Visualization tab's Marey chart, which shares its
// fields), the Routes › Stops "Direction" select (right rail), and — new — a
// click on the route's line on the map. Each surface keeps its own store fields
// because their pattern lists differ slightly (the timetable adds synthetic
// "No shape" buckets), so instead of collapsing them, every pick goes through
// setRouteDirection(), which:
//   1. remembers the pick per route (ui.routeDirections), and
//   2. when the route is the selected one, mirrors it into BOTH surfaces —
//      timetableDirectionId/timetableShapeId and
//      stopPlacementDirection/stopsPanelShapeId — choosing, for each, a pattern
//      that actually exists in that surface's list.
// Coming back to a route restores its remembered pick (restoreRouteDirection);
// a route never picked defaults to the timetable's existing rule (the direction
// whose service starts earliest).

import { useStore } from '../store';
import type { AppStore } from '../store';
import type { RouteDirectionPick } from '../store/uiSlice';
import type { ShapePattern } from '../components/ui/shapePatterns';
import { computeShapePatterns, computeTimetablePatterns } from '../components/ui/shapePatterns';
import { earliestDepartureDirection, resolveActiveServiceId } from '../components/timetable/timetableGridHelpers';
import { allServiceIds } from './serviceIds';
import { gtfsTimeToSeconds } from '../utils/time';

type State = AppStore;

/** The pattern a surface should show for `directionId`: the requested shape if
 *  it is one of this surface's patterns in that direction, else the surface's
 *  current shape if it still fits, else the remembered shape, else the first
 *  pattern in the direction. null = the surface has no pattern in that
 *  direction (or no patterns at all — the plain direction toggle). */
export function patternForDirection(
  patterns: readonly ShapePattern[],
  directionId: 0 | 1,
  ...preferred: (string | null | undefined)[]
): string | null {
  for (const id of preferred) {
    if (id && patterns.some((p) => p.shapeId === id && p.directionId === directionId)) return id;
  }
  return patterns.find((p) => p.directionId === directionId)?.shapeId ?? null;
}

export interface RouteDirectionPlan {
  pick: RouteDirectionPick;
  /** Fields to write for the timetable; null = leave the timetable alone (the
   *  route isn't the selected one, or the timetable has no pattern in that
   *  direction to show). */
  timetable: { directionId: 0 | 1; shapeId: string | null } | null;
  /** Fields to write for the Routes › Stops subpanel (and stop placement). */
  stops: { directionId: 0 | 1; shapeId: string | null } | null;
}

/** Pure: what setRouteDirection would write. Exported for tests. */
export function planRouteDirection(
  state: State,
  routeId: string,
  directionId: 0 | 1,
  shapeId: string | null = null,
): RouteDirectionPlan {
  const remembered = state.routeDirections[routeId];
  const rememberedShape = remembered?.directionId === directionId ? remembered.shapeId : null;
  const isSelected = state.selectedRouteId === routeId;

  let timetable: RouteDirectionPlan['timetable'] = null;
  let stops: RouteDirectionPlan['stops'] = null;
  if (isSelected) {
    const ttPatterns = computeTimetablePatterns(routeId, state.trips, state.routeStops, state.shapes);
    const ttShape = patternForDirection(ttPatterns, directionId, shapeId, state.timetableShapeId, rememberedShape);
    // A shaped route with nothing in this direction: the timetable can't show
    // it, so don't point it at a pattern that doesn't exist.
    if (ttPatterns.length === 0 || ttShape) timetable = { directionId, shapeId: ttShape };

    const stopPatterns = computeShapePatterns(routeId, state.trips, state.routeStops, state.shapes);
    stops = {
      directionId,
      shapeId: patternForDirection(stopPatterns, directionId, shapeId, state.stopsPanelShapeId, rememberedShape),
    };
  }
  // Remember the most specific shape we resolved, so a same-direction variant
  // picked on one surface is what the other shows when it next opens.
  const pickedShape = shapeId ?? timetable?.shapeId ?? stops?.shapeId ?? rememberedShape ?? null;
  return { pick: { directionId, shapeId: pickedShape }, timetable, stops };
}

/**
 * Select `directionId` (optionally a specific pattern `shapeId`) for a route
 * and sync every surface. The one entry point for direction pickers.
 */
export function setRouteDirection(routeId: string | null, directionId: 0 | 1, shapeId: string | null = null): void {
  if (!routeId) return;
  const st = useStore.getState();
  const plan = planRouteDirection(st, routeId, directionId, shapeId);
  const cur = st.routeDirections[routeId];
  if (!cur || cur.directionId !== plan.pick.directionId || cur.shapeId !== plan.pick.shapeId) {
    st.rememberRouteDirection(routeId, plan.pick);
  }
  if (plan.timetable) {
    if (st.timetableShapeId !== plan.timetable.shapeId) st.setTimetableShapeId(plan.timetable.shapeId);
    if (st.timetableDirectionId !== plan.timetable.directionId) st.setTimetableDirectionId(plan.timetable.directionId);
  }
  if (plan.stops) {
    if (st.stopsPanelShapeId !== plan.stops.shapeId) st.setStopsPanelShapeId(plan.stops.shapeId);
    if (st.stopPlacementDirection !== plan.stops.directionId) st.setStopPlacementDirection(plan.stops.directionId);
  }
}

/** The direction a route opens on when the user hasn't picked one: whichever
 *  direction's service starts earliest (same rule the timetable has always
 *  used), over the timetable's active service. */
export function defaultRouteDirection(state: State, routeId: string): 0 | 1 {
  const serviceId = resolveActiveServiceId(state.timetableServiceId, [...allServiceIds(state)]);
  const dirByTrip = new Map<string, 0 | 1>();
  for (const t of state.trips) {
    if (t.route_id !== routeId) continue;
    if (serviceId && t.service_id !== serviceId) continue;
    dirByTrip.set(t.trip_id, t.direction_id);
  }
  if (dirByTrip.size === 0) {
    // No trips yet: the first pattern's direction (0 for a fresh route).
    return computeShapePatterns(routeId, state.trips, state.routeStops, state.shapes)[0]?.directionId ?? 0;
  }
  // First timed stop of each trip (lowest stop_sequence with a time).
  const first = new Map<string, { seq: number; sec: number }>();
  for (const s of state.stopTimes) {
    if (!dirByTrip.has(s.trip_id)) continue;
    const time = s.departure_time || s.arrival_time;
    if (!time) continue;
    const prev = first.get(s.trip_id);
    if (!prev || s.stop_sequence < prev.seq) first.set(s.trip_id, { seq: s.stop_sequence, sec: gtfsTimeToSeconds(time) });
  }
  return earliestDepartureDirection(
    [...dirByTrip].map(([tripId, directionId]) => ({ directionId, firstSec: first.get(tripId)?.sec ?? null })),
  );
}

/** The pick a route should open on: the remembered one, else the default. */
export function resolveRouteDirectionPick(state: State, routeId: string): RouteDirectionPick {
  return state.routeDirections[routeId] ?? { directionId: defaultRouteDirection(state, routeId), shapeId: null };
}

/** Apply a route's remembered (or default) direction to every surface. Called
 *  when the selected route changes. */
export function restoreRouteDirection(routeId: string | null): void {
  if (!routeId) return;
  const pick = resolveRouteDirectionPick(useStore.getState(), routeId);
  setRouteDirection(routeId, pick.directionId, pick.shapeId);
}

/** Minimal shape of a Mapbox feature from the `route-lines` layer. */
export interface RouteLineHit {
  layer?: { id?: string } | null;
  properties?: { route_id?: unknown; shape_id?: unknown; direction_id?: unknown } | null;
}

/**
 * Which route line a map click means. Mapbox returns hits topmost-first; the
 * topmost route wins (unchanged behaviour for picking a route). When the click
 * lands where several shapes of THAT route overlap (the shared trunk of an
 * out-and-back), keep the direction that is already selected instead of
 * flipping it — clicking a direction's own unshared segment is how to switch.
 */
export function pickRouteLineHit<T extends RouteLineHit>(
  hits: readonly T[] | undefined,
  current: { routeId: string | null; directionId: 0 | 1; shapeId: string | null },
): T | undefined {
  const lines = (hits ?? []).filter((f) => f.layer?.id === 'route-lines' && f.properties);
  const top = lines[0];
  if (!top) return undefined;
  const routeId = top.properties!.route_id;
  if (routeId !== current.routeId) return top;
  const sameRoute = lines.filter((f) => f.properties!.route_id === routeId);
  return sameRoute.find((f) => current.shapeId && f.properties!.shape_id === current.shapeId)
    ?? sameRoute.find((f) => f.properties!.direction_id === current.directionId)
    ?? top;
}

/** Direction of a clicked shape, resolved like the Stops subpanel does (trips,
 *  then route_stops, then draw order), so a trip-less shape gets its real
 *  direction rather than the map feature's default 0. */
export function directionOfShape(state: State, routeId: string, shapeId: string | null, fallback: 0 | 1): 0 | 1 {
  if (!shapeId) return fallback;
  const p = computeShapePatterns(routeId, state.trips, state.routeStops, state.shapes).find((x) => x.shapeId === shapeId);
  return p?.directionId ?? fallback;
}

/**
 * A click on a route's line on the map (select mode): select that route and the
 * direction of the clicked shape, syncing the Timetable and the Routes › Stops
 * subpanel. Callers handle the popup; line-edit and other modes never reach
 * here (MapView routes those clicks elsewhere first).
 */
export function selectRouteDirectionFromMap(routeId: string, shapeId: string | null, fallbackDirection: 0 | 1): 0 | 1 {
  const st = useStore.getState();
  const directionId = directionOfShape(st, routeId, shapeId, fallbackDirection);
  if (st.selectedRouteId !== routeId) st.selectRoute(routeId);
  setRouteDirection(routeId, directionId, shapeId);
  return directionId;
}

/** Current pick for the selected route, for pickRouteLineHit. */
export function currentRouteDirection(state: State): { routeId: string | null; directionId: 0 | 1; shapeId: string | null } {
  const rid = state.selectedRouteId;
  const pick = rid ? state.routeDirections[rid] : undefined;
  return { routeId: rid, directionId: pick?.directionId ?? state.timetableDirectionId, shapeId: pick?.shapeId ?? null };
}
