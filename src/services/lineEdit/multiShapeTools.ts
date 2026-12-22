// Multi-shape line-edit tools: split (target → two shapes), duplicate
// (target + a copy) and combine (several shapes → the target). They extend
// the single-shape contract with computeCreated / computeRemoved /
// dependencies / commitExtras; the session layer still writes everything as
// ONE undo step and the preview still draws exactly what Done writes.
//
// Trip handling (the feed-protection rule: never silently re-point or drop):
//   - Split: the ORIGINAL shape id, and with it every trip and stop pattern
//     that references it, stays on ONE part — the user picks which ("Trips
//     stay on Part 1 / Part 2"). The other part is a brand-new shape with no
//     trips. Nothing is re-pointed. Stop distances are re-measured on the
//     kept part; trips whose stops fall on the other part get them cleared,
//     and the commit reports exactly which.
//   - Combine: the joined line is written onto the target shape, so its trips
//     keep it (distances re-measured). The other input lines are kept as they
//     are unless the user asks to delete them, and only lines nothing
//     references can be deleted. Nothing is re-pointed.
//   - Duplicate: the original is untouched; the copy gets a placeholder trip
//     (as the Duplicate button always did) so it is listed with the route.
import type { RouteStop, Shape } from '../../types/gtfs';
import type { CombineParams, CombinePart, LngLat } from '../../types/lineEdit';
import { generateId } from '../idGenerator';
import { routeThroughStops } from '../routeGeometry';
import { duplicateShapePoints } from '../shapeHelpers';
import { distanceToLineM, haversineM, midPoint, nearestPositionOnLine, pointsFromCoords, resequence, splitAt, toLngLat } from './geometry';
import { reversedTripsNote } from './singleShapeTools';
import {
  endpointFeatures,
  feature,
  lineOf,
  plural,
  pointOf,
  shapeUsage,
  type LineEditPreviewFeature,
  type LineEditToolDef,
} from './toolTypes';

// ── Split ────────────────────────────────────────────────────────────────────

export const splitTool: LineEditToolDef<'split'> = {
  id: 'split',
  name: 'Split',
  historyLabel: 'split shape',
  initialParams: (_base, ctx) => ({
    at: null,
    originalKeeps: 'first',
    newShapeId: generateId('shape'),
    sourceName: ctx.shapes.find((s) => s.shape_id === ctx.target.shapeId)?._name,
  }),
  computeDraft(base, p) {
    const parts = p.at ? splitAt(base, p.at) : null;
    if (!parts) return null;
    return p.originalKeeps === 'first' ? parts[0] : parts[1];
  },
  computeCreated(base, p, target) {
    const parts = p.at ? splitAt(base, p.at) : null;
    if (!parts) return [];
    const n = p.originalKeeps === 'first' ? 2 : 1;
    return [{
      shapeId: p.newShapeId,
      points: parts[n - 1],
      name: p.sourceName ? `${p.sourceName} (part ${n})` : `Part ${n}`,
      routeId: target.routeId ?? undefined,
      label: `Part ${n}`,
    }];
  },
  onMapClick(base, p, lng, lat, ctx) {
    const pos = nearestPositionOnLine(base, lng, lat, Math.max(1, ctx.pickRadiusM / 3));
    return pos ? { ...p, at: { seg: pos.seg, t: pos.t, point: pos.point } } : null;
  },
  instructions(s) {
    const { params: p, draft, created } = s;
    if (!p.at) return 'Click the highlighted line where it should be split';
    if (!draft || created.length === 0) return "That's an end of the line — click a point between the ends";
    const [first, second] = p.originalKeeps === 'first' ? [draft, created[0].points] : [created[0].points, draft];
    return `Part 1: ${first.length} points · Part 2: ${second.length} points (in line order) — click to move the split`;
  },
  previewExtras(base, p, s) {
    const extras = endpointFeatures(base);
    if (!p.at) return extras;
    if (s.draft && s.created[0]) {
      const [first, second] = p.originalKeeps === 'first' ? [s.draft, s.created[0].points] : [s.created[0].points, s.draft];
      extras.push(feature(pointOf(midPoint(first)), 'label', 'Part 1'));
      extras.push(feature(pointOf(midPoint(second)), 'label', 'Part 2'));
    }
    extras.push(feature(pointOf(p.at.point), 'handle'));
    return extras;
  },
  impact(s, ctx) {
    const kept = s.params.originalKeeps === 'first' ? 'Part 1' : 'Part 2';
    const other = s.params.originalKeeps === 'first' ? 'Part 2' : 'Part 1';
    const u = shapeUsage(s.target.shapeId, ctx.trips, ctx.routeStops);
    if (u.trips === 0 && u.stops === 0) return [`${other} becomes a new shape on this route; ${kept} keeps the shape id.`];
    return [
      `${kept} keeps the shape id, so its ${plural(u.trips, 'trip')} and ${plural(u.stops, 'route stop')} stay on it — nothing is re-pointed. `
      + `${other} is a new shape with no trips. Stop distances are re-measured on ${kept}; trips with stops on ${other} have theirs cleared, and you'll be told which.`,
    ];
  },
};

// ── Duplicate ────────────────────────────────────────────────────────────────

const routeStopsOn = (routeStops: RouteStop[], routeId: string | null, shapeId: string) =>
  routeStops
    .filter((rs) => rs.route_id === routeId && rs.shape_id === shapeId)
    .sort((a, b) => a.stop_sequence - b.stop_sequence);

export const duplicateTool: LineEditToolDef<'duplicate'> = {
  id: 'duplicate',
  name: 'Duplicate',
  historyLabel: 'duplicate shape',
  initialParams(_base, ctx) {
    const { target } = ctx;
    return {
      newShapeId: generateId('shape'),
      newTripId: generateId('trip'),
      reverse: false,
      copyStops: true,
      sourceName: ctx.shapes.find((s) => s.shape_id === target.shapeId)?._name,
      hasTrip: ctx.trips.some((t) => t.route_id === target.routeId && t.shape_id === target.shapeId),
      stopCount: routeStopsOn(ctx.routeStops, target.routeId, target.shapeId).length,
    };
  },
  computeDraft: () => null, // the original is never changed
  computeCreated(base, p, target) {
    let points = duplicateShapePoints(base);
    if (p.reverse) points = resequence(points.slice().reverse());
    // A copy with no stub trip and no copied stops belongs to the route only
    // through _route_id (same rule as before: duplicateShapeRouteLink).
    const linked = p.hasTrip || (p.copyStops && p.stopCount > 0);
    return [{
      shapeId: p.newShapeId,
      points,
      name: p.sourceName ? `${p.sourceName} (copy)` : undefined,
      routeId: linked ? undefined : target.routeId ?? undefined,
      label: 'Copy',
    }];
  },
  onMapClick: () => null,
  instructions: (s) =>
    `Done adds an independent copy${s.params.reverse ? ' running the other way' : ''} (${s.base.length} points). The original is not changed.`,
  previewExtras(_base, _p, s) {
    const copy = s.created[0]?.points ?? [];
    return copy.length >= 2 ? [...endpointFeatures(copy), feature(pointOf(midPoint(copy)), 'label', 'Copy')] : [];
  },
  impact(s) {
    const p = s.params;
    const out: string[] = [];
    if (p.hasTrip) out.push('Adds a placeholder trip on the copy (same service and direction, headsign “(copy)”, no stop times) so it is listed with the route.');
    if (p.copyStops && p.stopCount > 0) out.push(`Copies ${plural(p.stopCount, 'stop')}${p.reverse ? ' in reverse order' : ''}.`);
    return out;
  },
  commitExtras(s, w) {
    const p = s.params;
    const routeId = s.target.routeId;
    const src = w.trips.find((t) => t.route_id === routeId && t.shape_id === s.target.shapeId);
    if (p.hasTrip && src) {
      w.addTrip({
        ...src,
        trip_id: p.newTripId,
        shape_id: p.newShapeId,
        trip_headsign: src.trip_headsign ? `${src.trip_headsign} (copy)` : '',
      });
    }
    if (p.copyStops) {
      const stops = routeStopsOn(w.routeStops, routeId, s.target.shapeId);
      const n = stops.length;
      stops.forEach((rs, i) => {
        // Drop _uid so each copied instance gets a fresh handle.
        const { _uid: _drop, ...rest } = rs;
        void _drop;
        w.addRouteStop({ ...rest, shape_id: p.newShapeId, stop_sequence: p.reverse ? n - 1 - i : i });
      });
    }
  },
};

// ── Combine / join ───────────────────────────────────────────────────────────

/** Ends closer than this are treated as touching: joined directly. */
export const JOIN_TOLERANCE_M = 1;

export const partCoords = (p: CombinePart): LngLat[] => {
  const c = p.points.map(toLngLat);
  return p.flip ? c.reverse() : c;
};

/** Gap in metres at each join (i joins parts[i] → parts[i+1]). */
export function combineGaps(parts: CombinePart[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < parts.length; i++) {
    const a = partCoords(parts[i]);
    const b = partCoords(parts[i + 1]);
    out.push(haversineM(a[a.length - 1], b[0]));
  }
  return out;
}

/** The connector bridging join i, as previewed and applied (null when the
 *  ends touch, or no mode is chosen yet). */
export function combineConnector(p: CombineParams, i: number): LngLat[] | null {
  const gap = combineGaps(p.parts)[i];
  if (gap === undefined || gap <= JOIN_TOLERANCE_M) return null;
  const a = partCoords(p.parts[i]);
  const b = partCoords(p.parts[i + 1]);
  const from = a[a.length - 1];
  const to = b[0];
  if (p.gapMode === 'snap' && p.snapState === 'ok' && p.connectors?.[i]) return [from, ...p.connectors[i]!, to];
  return [from, to];
}

export function combineCoords(p: CombineParams): LngLat[] | null {
  if (p.parts.length < 2) return null;
  const gaps = combineGaps(p.parts);
  const out: LngLat[] = [...partCoords(p.parts[0])];
  for (let i = 1; i < p.parts.length; i++) {
    const next = partCoords(p.parts[i]);
    if (gaps[i - 1] <= JOIN_TOLERANCE_M) {
      out.push(...next.slice(1));
    } else {
      const conn = combineConnector(p, i - 1)!;
      out.push(...conn.slice(1, -1), ...next);
    }
  }
  // Drop exact consecutive duplicates (a routed connector can echo an end).
  return out.filter((c, i) => i === 0 || c[0] !== out[i - 1][0] || c[1] !== out[i - 1][1]);
}

/** Re-derive the routing state after the parts or gap mode changed. */
export function withGaps(p: CombineParams): CombineParams {
  const needs = combineGaps(p.parts).some((g) => g > JOIN_TOLERANCE_M);
  return {
    ...p,
    connectors: null,
    snapState: p.gapMode === 'snap' ? (needs ? 'pending' : 'ok') : 'off',
  };
}

const refsOf = (shapeId: string, ctx: { trips: { shape_id?: string }[]; routeStops: { shape_id?: string }[] }) =>
  ctx.trips.filter((t) => t.shape_id === shapeId).length + ctx.routeStops.filter((rs) => rs.shape_id === shapeId).length;

/** Add a line, choosing where (append or prepend) and which way round it
 *  joins with the smallest gap. The user can reorder / flip afterwards. */
export function addCombinePart(
  p: CombineParams,
  shape: Shape,
  ctx: { trips: { shape_id?: string }[]; routeStops: { shape_id?: string }[] },
): CombineParams {
  if (shape.points.length < 2 || p.parts.some((x) => x.shapeId === shape.shape_id)) return p;
  const first = partCoords(p.parts[0]);
  const last = partCoords(p.parts[p.parts.length - 1]);
  const head = first[0];
  const tail = last[last.length - 1];
  const s = toLngLat(shape.points[0]);
  const e = toLngLat(shape.points[shape.points.length - 1]);
  const options = [
    { at: 'end' as const, flip: false, d: haversineM(tail, s) },
    { at: 'end' as const, flip: true, d: haversineM(tail, e) },
    { at: 'start' as const, flip: false, d: haversineM(e, head) },
    { at: 'start' as const, flip: true, d: haversineM(s, head) },
  ];
  const best = options.reduce((a, b) => (b.d < a.d ? b : a));
  const part: CombinePart = { shapeId: shape.shape_id, flip: best.flip, points: shape.points, refs: refsOf(shape.shape_id, ctx) };
  return withGaps({ ...p, parts: best.at === 'end' ? [...p.parts, part] : [part, ...p.parts] });
}

export const removeCombinePart = (p: CombineParams, shapeId: string): CombineParams =>
  withGaps({ ...p, parts: p.parts.filter((x) => x.shapeId !== shapeId) });

export function moveCombinePart(p: CombineParams, i: number, delta: -1 | 1): CombineParams {
  const j = i + delta;
  if (j < 0 || j >= p.parts.length) return p;
  const parts = p.parts.slice();
  [parts[i], parts[j]] = [parts[j], parts[i]];
  return withGaps({ ...p, parts });
}

export const flipCombinePart = (p: CombineParams, i: number): CombineParams =>
  withGaps({ ...p, parts: p.parts.map((x, k) => (k === i ? { ...x, flip: !x.flip } : x)) });

export const setCombineGapMode = (p: CombineParams, gapMode: CombineParams['gapMode']): CombineParams =>
  withGaps({ ...p, gapMode });

export const combineTool: LineEditToolDef<'combine'> = {
  id: 'combine',
  name: 'Join',
  historyLabel: 'join shapes',
  initialParams: (base, ctx) => ({
    parts: [{ shapeId: ctx.target.shapeId, flip: false, points: base, refs: refsOf(ctx.target.shapeId, ctx) }],
    gapMode: null,
    snapState: 'off',
    connectors: null,
    removeJoined: false,
  }),
  computeDraft(_base, p) {
    const coords = combineCoords(p);
    return coords && coords.length >= 2 ? pointsFromCoords(coords) : null;
  },
  computeRemoved: (p, target) =>
    p.removeJoined ? p.parts.filter((x) => x.shapeId !== target.shapeId && x.refs === 0).map((x) => x.shapeId) : [],
  dependencies: (p) => p.parts.map((x) => ({ shapeId: x.shapeId, points: x.points })),
  onMapClick(_base, p, lng, lat, ctx) {
    let best: Shape | null = null;
    let bestD = Infinity;
    for (const sh of ctx.shapes) {
      if (sh.shape_id === ctx.target.shapeId || sh.points.length < 2) continue;
      const d = distanceToLineM(sh.points, lng, lat);
      if (d < bestD) { bestD = d; best = sh; }
    }
    if (!best || bestD > ctx.pickRadiusM) return null;
    return p.parts.some((x) => x.shapeId === best!.shape_id)
      ? removeCombinePart(p, best.shape_id)
      : addCombinePart(p, best, ctx);
  },
  refine(_base, p) {
    if (p.gapMode !== 'snap' || p.snapState !== 'pending') return null;
    const gaps = combineGaps(p.parts);
    return Promise.all(gaps.map(async (g, i) => {
      if (g <= JOIN_TOLERANCE_M) return null;
      const a = partCoords(p.parts[i]);
      const b = partCoords(p.parts[i + 1]);
      const r = await routeThroughStops([a[a.length - 1], b[0]]);
      return r.status === 'failed' ? undefined : r.coords;
    })).then((conns) =>
      conns.some((c) => c === undefined)
        ? { ...p, snapState: 'failed' as const, connectors: null }
        : { ...p, snapState: 'ok' as const, connectors: conns as (LngLat[] | null)[] },
    );
  },
  blocker(s) {
    const p = s.params;
    if (p.parts.length < 2) return 'Pick at least one more line to join.';
    const gaps = combineGaps(p.parts).filter((g) => g > JOIN_TOLERANCE_M).length;
    if (gaps > 0 && !p.gapMode) return `The lines don't meet (${plural(gaps, 'gap')}) — choose how to bridge ${gaps === 1 ? 'it' : 'them'}, or Cancel.`;
    if (gaps > 0 && p.snapState === 'pending') return 'Snapping the connectors to roads…';
    if (gaps > 0 && p.snapState === 'failed') return "Couldn't route a connector on roads — use Straight connector, or Cancel.";
    return null;
  },
  instructions(s) {
    const p = s.params;
    if (p.parts.length < 2) return 'Click another line on the map (or add one below) to join it — lines join end to start, in list order';
    const gaps = combineGaps(p.parts).filter((g) => g > JOIN_TOLERANCE_M).length;
    const gapText = gaps === 0 ? 'the ends meet' : p.gapMode === 'snap' ? `${plural(gaps, 'gap')} bridged on roads` : p.gapMode === 'straight' ? `${plural(gaps, 'gap')} bridged straight` : `${plural(gaps, 'gap')} to bridge`;
    return `Joining ${p.parts.length} lines into this shape (${s.draft?.length ?? 0} points; ${gapText}) — click a line to add or remove it`;
  },
  previewExtras(_base, p, s) {
    const extras: LineEditPreviewFeature[] = [];
    const removed = new Set(s.removed);
    p.parts.forEach((part, i) => {
      if (removed.has(part.shapeId)) extras.push(feature(lineOf(part.points), 'removed'));
      extras.push(feature(pointOf(midPoint(part.points)), 'label', String(i + 1)));
    });
    for (let i = 0; i + 1 < p.parts.length; i++) {
      const conn = combineConnector(p, i);
      if (conn) extras.push(feature(lineOf(conn), 'connector'));
    }
    if (s.draft) extras.push(...endpointFeatures(s.draft));
    return extras;
  },
  impact(s, ctx) {
    const p = s.params;
    const out: string[] = [];
    const u = shapeUsage(s.target.shapeId, ctx.trips, ctx.routeStops);
    if (u.trips > 0) out.push(`The joined line replaces this shape, so its ${plural(u.trips, 'trip')} keep it; their stop distances are re-measured.`);
    const tgt = p.parts.find((x) => x.shapeId === s.target.shapeId);
    if (tgt?.flip) {
      const note = reversedTripsNote(u.trips);
      if (note) out.push(note);
    }
    const others = p.parts.filter((x) => x.shapeId !== s.target.shapeId);
    const kept = others.filter((x) => !s.removed.includes(x.shapeId));
    if (s.removed.length > 0) out.push(`Deletes ${plural(s.removed.length, 'joined line')} nothing else uses.`);
    if (kept.length > 0) {
      const used = kept.filter((x) => x.refs > 0).length;
      out.push(`Keeps the other ${plural(kept.length, 'line')} unchanged${used > 0 ? ` (${used} still used by trips or stops)` : ''}.`);
    }
    return out;
  },
};

/** For the Join banner: shapes offered in "Add a line". */
export function combineCandidates(shapes: Shape[], params: CombineParams, routeShapeIds: string[]): Shape[] {
  const inUse = new Set(params.parts.map((x) => x.shapeId));
  return routeShapeIds
    .map((id) => shapes.find((s) => s.shape_id === id))
    .filter((s): s is Shape => !!s && !inUse.has(s.shape_id) && s.points.length >= 2);
}

