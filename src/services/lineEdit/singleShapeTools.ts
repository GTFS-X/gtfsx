// Single-shape line-edit tools: edit vertices, extend, reverse, simplify.
// (Trim lives in tools.ts with the registry.) See toolTypes.ts for the
// contract; every function here is pure except Extend's async road routing,
// which goes through the session's refine hook.
import type { ShapePoint } from '../../types/gtfs';
import type { ExtendParams, LngLat } from '../../types/lineEdit';
import { routeThroughStops } from '../routeGeometry';
import { simplifyShapePoints } from '../simplifyShape';
import { haversineM, metresToDegrees, pointsFromCoords, resequence, sameCoords, toLngLat } from './geometry';
import {
  endpointFeatures,
  feature,
  lineOf,
  plural,
  pointOf,
  shapeUsage,
  type LineEditToolDef,
} from './toolTypes';

// ── Edit vertices ────────────────────────────────────────────────────────────
//
// WRAPS the existing vertex editor rather than re-implementing it: the
// mapbox-gl-draw shapeEditMode (drag, Alt-click insert, Shift-click range,
// Delete, Redraw segment with road snapping) stays the interaction engine,
// and this tool only owns its data flow. The editor's edits land in this
// session's draft instead of the feed, so the vertex editor gets the same
// contract as every other tool: nothing changes until Done, Cancel is free,
// Done is one undo step, ⌘Z steps the draft. One editor, not two.

export const verticesTool: LineEditToolDef<'vertices'> = {
  id: 'vertices',
  name: 'Edit shape',
  historyLabel: 'reshape route',
  initialParams: () => ({ coords: null }),
  computeDraft(base, { coords }) {
    if (!coords || sameCoords(base, coords)) return null;
    return pointsFromCoords(coords);
  },
  onMapClick: () => null, // the draw mode handles map input
  instructions(session) {
    const n = session.draft?.length ?? session.base.length;
    return `Drag a vertex to move it · Alt-click the line to insert one · select a vertex + Delete to remove it · Shift-click for a range (${n} points)`;
  },
  doneWithoutChange: true,
  drawsOwnGeometry: true,
};

// ── Extend ───────────────────────────────────────────────────────────────────

const anchorOf = (base: ShapePoint[], end: ExtendParams['end']): LngLat =>
  toLngLat(end === 'end' ? base[base.length - 1] : base[0]);

/** The new path from the chosen end vertex out through the waypoints, as the
 *  preview shows and the commit applies — or null while nothing is drawn. */
export function extendPath(base: ShapePoint[], p: ExtendParams): LngLat[] | null {
  if (base.length < 2 || p.waypoints.length === 0) return null;
  const anchor = anchorOf(base, p.end);
  if (!p.snap) return [anchor, ...p.waypoints];
  if (!p.routed || p.routed.length < 2) return [anchor, ...p.waypoints]; // pending/failed: straight placeholder, Done blocked
  // Directions snaps its first point onto the road; keep the line continuous
  // by joining the end vertex to it explicitly.
  const r = p.routed;
  return haversineM(anchor, r[0]) > 0.5 ? [anchor, ...r] : [anchor, ...r.slice(1)];
}

function withSnap(p: ExtendParams): ExtendParams {
  return p.snap && p.waypoints.length > 0
    ? { ...p, snapState: 'pending', routed: null }
    : { ...p, snapState: p.snap ? 'ok' : 'off', routed: null };
}

/** Params after changing the end / snap mode / waypoints from the banner. */
export function updateExtend(p: ExtendParams, patch: Partial<Pick<ExtendParams, 'end' | 'snap' | 'waypoints'>>): ExtendParams {
  return withSnap({ ...p, ...patch });
}

export const extendTool: LineEditToolDef<'extend'> = {
  id: 'extend',
  name: 'Extend',
  historyLabel: 'extend shape',
  initialParams: () => ({ end: 'end', waypoints: [], snap: false, snapState: 'off', routed: null }),
  computeDraft(base, p) {
    const path = extendPath(base, p);
    if (!path) return null;
    const baseCoords = base.map(toLngLat);
    const coords = p.end === 'end'
      ? [...baseCoords, ...path.slice(1)]
      : [...path.slice(1).reverse(), ...baseCoords];
    return pointsFromCoords(coords);
  },
  onMapClick(base, p, lng, lat, ctx) {
    // Before anything is drawn, a click on the OTHER end picks that end.
    if (p.waypoints.length === 0) {
      const other = anchorOf(base, p.end === 'end' ? 'start' : 'end');
      if (haversineM(other, [lng, lat]) <= ctx.pickRadiusM) {
        return withSnap({ ...p, end: p.end === 'end' ? 'start' : 'end' });
      }
    }
    return withSnap({ ...p, waypoints: [...p.waypoints, [lng, lat]] });
  },
  refine(base, p) {
    if (!p.snap || p.snapState !== 'pending' || p.waypoints.length === 0) return null;
    return routeThroughStops([anchorOf(base, p.end), ...p.waypoints]).then((r) =>
      r.status === 'failed'
        ? { ...p, snapState: 'failed' as const, routed: null }
        : { ...p, snapState: 'ok' as const, routed: r.coords },
    );
  },
  blocker(s) {
    if (s.params.snap && s.params.snapState === 'pending') return 'Snapping to roads…';
    if (s.params.snap && s.params.snapState === 'failed') {
      return "Couldn't snap that to roads — switch to Straight, or step back (⌘Z) and click closer to a road.";
    }
    return null;
  },
  instructions(s) {
    const { params: p, base, draft } = s;
    const from = p.end === 'end' ? 'End' : 'Start';
    if (p.waypoints.length === 0) {
      return `Click the map to draw new segments from the ${from} (click the other end first to extend from there)`;
    }
    const added = draft ? draft.length - base.length : 0;
    const mode = p.snap ? (p.snapState === 'pending' ? 'snapping to roads…' : p.snapState === 'failed' ? 'snap failed' : 'snapped to roads') : 'straight';
    return `Extending from the ${from}: ${plural(p.waypoints.length, 'click')}, +${plural(added, 'point')} (${mode}) — keep clicking, ⌘Z removes the last`;
  },
  previewExtras(base, p) {
    const extras = endpointFeatures(base);
    const path = extendPath(base, p);
    if (path) extras.unshift(feature(lineOf(path), 'added'));
    for (const w of p.waypoints) extras.push(feature(pointOf(w), 'vertex'));
    extras.push(feature(pointOf(anchorOf(base, p.end)), 'handle'));
    return extras;
  },
};

// ── Reverse ──────────────────────────────────────────────────────────────────

/** Impact note for any tool that makes a shape run the other way. */
export function reversedTripsNote(trips: number): string | null {
  if (trips === 0) return null;
  return `${plural(trips, 'trip')} use this shape. Their stops keep their order, so they would run against the line: `
    + 'stop distances are re-measured and any that no longer fit are cleared and reported. '
    + 'To serve the other direction, Duplicate with Reverse instead.';
}

export const reverseTool: LineEditToolDef<'reverse'> = {
  id: 'reverse',
  name: 'Reverse',
  historyLabel: 'reverse shape',
  initialParams: () => ({ reversed: true }),
  computeDraft: (base) => (base.length < 2 ? null : resequence(base.slice().reverse())),
  onMapClick: () => null,
  instructions: () => 'Preview: the line now runs the other way (see the arrows and Start / End). Done applies it.',
  previewExtras: (base) => endpointFeatures(base.slice().reverse()),
  impact(s, ctx) {
    const note = reversedTripsNote(shapeUsage(s.target.shapeId, ctx.trips, ctx.routeStops).trips);
    return note ? [note] : [];
  },
};

// ── Simplify ─────────────────────────────────────────────────────────────────

/** Presets, metres. Same levels the old Simplify picker offered. */
export const SIMPLIFY_PRESETS_M = [
  { label: 'Light', metres: 3 },
  { label: 'Medium', metres: 8 },
  { label: 'Heavy', metres: 20 },
] as const;
export const SIMPLIFY_MAX_M = 50;

export const simplifyTool: LineEditToolDef<'simplify'> = {
  id: 'simplify',
  name: 'Simplify',
  historyLabel: 'simplify shape',
  initialParams: () => ({ toleranceM: 8 }),
  computeDraft(base, { toleranceM }) {
    if (base.length <= 2 || !(toleranceM > 0)) return null;
    const out = simplifyShapePoints(base, metresToDegrees(toleranceM));
    return out.length < base.length && out.length >= 2 ? out : null;
  },
  onMapClick: () => null,
  instructions(s) {
    if (!s.draft) return `No vertex can be removed at this tolerance (${s.base.length} points) — raise it`;
    return `${s.base.length} → ${s.draft.length} points. The original is drawn dashed underneath; Done applies the simplified line.`;
  },
  previewExtras(base, _p, s) {
    const extras = [feature(lineOf(base), 'original')];
    if (s.draft && s.draft.length <= 2000) for (const p of s.draft) extras.push(feature(pointOf(p), 'vertex'));
    return extras;
  },
};
