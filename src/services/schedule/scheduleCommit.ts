// Store side of the schedule tools: route/service metrics for previews, the
// builder's auto-block, and committing a builder plan as ONE history step.

import { useStore } from '../../store';
import { historyTransaction } from '../../store/history';
import type { Frequency, Route, Stop, StopTime, Trip } from '../../types/gtfs';
import { buildBlocks } from '../blockBuilder';
import {
  applyRouteCosts, calculateRouteSpans, DEFAULT_COST_PER_REVENUE_HOUR, DEFAULT_DEADHEAD_FACTOR,
} from '../costEstimation';
import { withoutTranslationsFor } from '../translations';
import type { BuildPlan } from './scheduleBuilder';

export interface RouteServiceMetrics {
  trips: number;
  /** Buses needed on this route + service: greedy blocking at the minimum
   *  layover (never fewer than the peak in service). */
  vehicles: number;
  revHoursPerDay: number;
  /** The whole route, every service day, annualized (Costs panel model). */
  annualCost: number;
}

type Calendars = Pick<ReturnType<typeof useStore.getState>, 'calendars' | 'calendarDates'>;

/** A route's trips + a stop_times index restricted to them (cheap to clone). */
export function routeRowsIndex(routeId: string, trips: readonly Trip[], stopTimes: readonly StopTime[]): Map<string, StopTime[]> {
  const ids = new Set(trips.filter((t) => t.route_id === routeId).map((t) => t.trip_id));
  const out = new Map<string, StopTime[]>();
  for (const st of stopTimes) {
    if (!ids.has(st.trip_id)) continue;
    const arr = out.get(st.trip_id);
    if (arr) arr.push(st); else out.set(st.trip_id, [st]);
  }
  return out;
}

/** The route's trips and stop_times index AFTER a builder plan is applied. */
export function afterPlan(
  routeTrips: readonly Trip[],
  byTrip: Map<string, StopTime[]>,
  frequencies: readonly Frequency[],
  plan: Extract<BuildPlan, { ok: true }>,
): { trips: Trip[]; byTrip: Map<string, StopTime[]>; frequencies: Frequency[] } {
  const remove = new Set(plan.removeTripIds);
  const trips = [...routeTrips.filter((t) => !remove.has(t.trip_id)), ...plan.newTrips];
  const next = new Map(byTrip);
  for (const id of remove) next.delete(id);
  for (const id of plan.relaidTripIds) next.delete(id);
  for (const st of plan.stopTimes) {
    const arr = next.get(st.trip_id);
    if (arr) arr.push(st); else next.set(st.trip_id, [st]);
  }
  return {
    trips,
    byTrip: next,
    frequencies: [...frequencies.filter((f) => !remove.has(f.trip_id)), ...plan.frequencies],
  };
}

export function routeServiceMetrics(args: {
  route: Route;
  serviceId: string;
  trips: readonly Trip[];
  byTrip: Map<string, StopTime[]>;
  frequencies: readonly Frequency[];
  stops: readonly Stop[];
  minLayoverSecs: number;
  calendars: Calendars['calendars'];
  calendarDates: Calendars['calendarDates'];
}): RouteServiceMetrics {
  const { route, serviceId } = args;
  const routeTrips = args.trips.filter((t) => t.route_id === route.route_id);
  const freqIds = new Set(args.frequencies.map((f) => f.trip_id));
  const svcFixed = routeTrips.filter((t) => t.service_id === serviceId && !freqIds.has(t.trip_id));
  const rows: StopTime[] = [];
  for (const t of svcFixed) rows.push(...(args.byTrip.get(t.trip_id) ?? []));
  const blocks = new Set(buildBlocks(svcFixed, rows, [...args.stops], {
    serviceId, interline: false, minLayoverSecs: args.minLayoverSecs,
  }).values()).size;
  const spans = calculateRouteSpans(route.route_id, {
    routes: [route], trips: routeTrips, calendars: args.calendars, calendarDates: args.calendarDates,
    stopTimes: [], stopTimesByTrip: args.byTrip, frequencies: [...args.frequencies],
  });
  const svc = spans._serviceBreakdown.find((s) => s.serviceId === serviceId);
  const rate = route._cost_per_revenue_hour ?? DEFAULT_COST_PER_REVENUE_HOUR;
  const stats = applyRouteCosts(spans, rate, DEFAULT_DEADHEAD_FACTOR);
  return {
    trips: routeTrips.filter((t) => t.service_id === serviceId).length,
    vehicles: Math.max(blocks, svc?.peak ?? 0),
    revHoursPerDay: svc?.revHours ?? 0,
    annualCost: stats.annualCost,
  };
}

/* ---------------- auto-block ---------------- */

export type AutoBlockCheck = { ok: true } | { ok: false; reason: string };

/** Whether the builder may re-block a route's trips on a service: not when one
 *  of its blocks is shared with another route (interlined), which a single-
 *  route re-block would split. */
export function canAutoBlock(trips: readonly Trip[], routeId: string, serviceId: string): AutoBlockCheck {
  const mine = new Set<string>();
  for (const t of trips) if (t.route_id === routeId && t.service_id === serviceId && t.block_id) mine.add(t.block_id);
  if (mine.size === 0) return { ok: true };
  const shared = trips.find((t) => t.route_id !== routeId && t.service_id === serviceId && t.block_id && mine.has(t.block_id));
  return shared
    ? { ok: false, reason: `Block ${shared.block_id} is shared with another route, so blocks are kept as they are. Re-block the day in the Blocks view.` }
    : { ok: true };
}

/**
 * Greedy blocks (Quick Block's algorithm) for one route + service at the given
 * minimum layover, named with the next free `B<n>` ids on that service so they
 * never collide with another route's blocks. Returns trip_id → block_id for the
 * route's fixed trips on the service; trips the blocker could not place (no
 * timed stop_times) are absent and must be cleared by the caller.
 */
export function routeBlockAssignment(
  trips: readonly Trip[],
  stopTimes: readonly StopTime[],
  stops: readonly Stop[],
  frequencies: readonly Frequency[],
  routeId: string,
  serviceId: string,
  minLayoverSecs: number,
): Map<string, string> {
  const freqIds = new Set(frequencies.map((f) => f.trip_id));
  const scope = trips.filter((t) => t.route_id === routeId && t.service_id === serviceId && !freqIds.has(t.trip_id));
  const scopeIds = new Set(scope.map((t) => t.trip_id));
  const rows = stopTimes.filter((st) => scopeIds.has(st.trip_id));
  const raw = buildBlocks(scope, rows, [...stops], { serviceId, interline: false, minLayoverSecs });
  const used = new Set(trips.filter((t) => t.service_id === serviceId && !scopeIds.has(t.trip_id) && t.block_id).map((t) => t.block_id as string));
  const rename = new Map<string, string>();
  let n = 1;
  const order = [...new Set(raw.values())].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  for (const b of order) {
    while (used.has(`B${n}`)) n++;
    rename.set(b, `B${n}`);
    used.add(`B${n}`);
  }
  const out = new Map<string, string>();
  for (const [tripId, b] of raw) out.set(tripId, rename.get(b) as string);
  return out;
}

/** Write a block assignment for a route + service onto trips (pure). */
export function withRouteBlocks(trips: readonly Trip[], routeId: string, serviceId: string, assignment: Map<string, string>, freqIds: ReadonlySet<string>): Trip[] {
  return trips.map((t) => {
    if (t.route_id !== routeId || t.service_id !== serviceId || freqIds.has(t.trip_id)) return t;
    const b = assignment.get(t.trip_id);
    if ((t.block_id ?? undefined) === b) return t;
    const next = { ...t };
    if (b) next.block_id = b; else delete next.block_id;
    return next;
  });
}

/* ---------------- commit ---------------- */

export interface CommitResult {
  /** Blocks written by the auto-block, or null when it did not run. */
  blocks: number | null;
  autoBlockSkipped?: string;
}

/**
 * Apply a builder plan as ONE history step: trips, stop_times, frequencies,
 * translations of removed trips, the route's remembered builder settings and
 * (optionally) the route's blocks for the service. One Ctrl+Z restores all of
 * it together.
 */
export function commitBuildPlan(
  plan: Extract<BuildPlan, { ok: true }>,
  opts: {
    routeId: string;
    serviceId: string;
    autoBlock: { minLayoverSecs: number } | null;
    routePatch?: Partial<Route>;
  },
): CommitResult {
  return historyTransaction('build schedule', () => {
    const s = useStore.getState();
    const remove = new Set(plan.removeTripIds);
    const relaid = new Set(plan.relaidTripIds);
    let trips = s.trips
      .filter((t) => !remove.has(t.trip_id))
      .map((t) => {
        if (!relaid.has(t.trip_id) || !t._hand_edited) return t;
        const next = { ...t };
        delete next._hand_edited; // re-laid by the builder: no longer a hand edit
        return next;
      });
    trips = [...trips, ...plan.newTrips];
    const stopTimes = [
      ...s.stopTimes.filter((st) => !remove.has(st.trip_id) && !relaid.has(st.trip_id)),
      ...plan.stopTimes,
    ];
    const frequencies = [...s.frequencies.filter((f) => !remove.has(f.trip_id)), ...plan.frequencies];

    let result: CommitResult = { blocks: null };
    if (opts.autoBlock) {
      const check = canAutoBlock(trips, opts.routeId, opts.serviceId);
      if (check.ok) {
        const assignment = routeBlockAssignment(trips, stopTimes, s.stops, frequencies, opts.routeId, opts.serviceId, opts.autoBlock.minLayoverSecs);
        trips = withRouteBlocks(trips, opts.routeId, opts.serviceId, assignment, new Set(frequencies.map((f) => f.trip_id)));
        result = { blocks: new Set(assignment.values()).size };
      } else {
        result = { blocks: null, autoBlockSkipped: check.reason };
      }
    }

    s.setTrips(trips);
    s.setStopTimes(stopTimes);
    if (plan.frequencies.length > 0 || plan.removeTripIds.some((id) => s.frequencies.some((f) => f.trip_id === id))) {
      s.setFrequencies(frequencies);
    }
    if (remove.size > 0) {
      const tr = withoutTranslationsFor(s.translations, 'trips', remove);
      if (tr !== s.translations) s.setTranslations(tr);
    }
    if (opts.routePatch && Object.keys(opts.routePatch).length > 0) s.updateRoute(opts.routeId, opts.routePatch);
    return result;
  });
}
