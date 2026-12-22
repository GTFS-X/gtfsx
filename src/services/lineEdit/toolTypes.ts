// The tool contract and the preview vocabulary shared by every line-edit
// tool. Tools are PURE functions over the session's base geometry and their
// own params; the session layer (session.ts) owns the store, history,
// preview and commit, so a tool never writes the feed except through its
// commitExtras hook, which runs inside the commit's single history step.
import type { RouteStop, Shape, ShapePoint, Trip } from '../../types/gtfs';
import type {
  LineEditNewShape,
  LineEditParamsByTool,
  LineEditSession,
  LineEditTarget,
  LineEditTool,
  LngLat,
} from '../../types/lineEdit';

/** Preview feature roles, styled by LineEditPreviewLayer:
 *  - 'draft'     the target's proposed geometry (drawn by the session layer)
 *  - 'created'   a shape the commit creates (split's other part, a copy)
 *  - 'removed'   geometry the commit would delete (dashed, muted)
 *  - 'original'  the untouched original, for before/after (thin, dashed)
 *  - 'added'     new geometry within the draft (extend's segments)
 *  - 'connector' a bridge across a gap (combine)
 *  - 'handle'    the point the user picked (cut point, split point…)
 *  - 'vertex'    small vertex dots (simplify's kept points, extend waypoints)
 *  - 'endpoint'  labelled Start / End markers so sides are unambiguous
 *  - 'label'     a text-only marker ("1", "2", "Copy") */
export type LineEditPreviewRole =
  | 'draft'
  | 'created'
  | 'removed'
  | 'original'
  | 'added'
  | 'connector'
  | 'handle'
  | 'vertex'
  | 'endpoint'
  | 'label';

export type LineEditPreviewFeature = GeoJSON.Feature<
  GeoJSON.LineString | GeoJSON.Point,
  { role: LineEditPreviewRole; label?: string }
>;

/** Read-only feed context a tool may consult (entry, clicks, impact). */
export interface LineEditContext {
  shapes: Shape[];
  trips: Trip[];
  routeStops: RouteStop[];
  target: LineEditTarget;
  /** Map-click pick radius in metres at the current zoom. */
  pickRadiusM: number;
}

/** Feed write access for commitExtras (the store's own actions). */
export interface LineEditWriter {
  trips: Trip[];
  routeStops: RouteStop[];
  addTrip: (t: Trip) => void;
  addRouteStop: (rs: RouteStop) => void;
}

export interface LineEditToolDef<T extends LineEditTool> {
  id: T;
  /** Short tool name for the banner ("Trim"). */
  name: string;
  /** Label of the single feed-history step the commit records. */
  historyLabel: string;
  initialParams(base: ShapePoint[], ctx: LineEditContext): LineEditParamsByTool[T];
  /** Proposed geometry for the target for these params, or null when it is
   *  unchanged (nothing chosen yet, or a no-op/degenerate result). The commit
   *  writes exactly this — so the preview IS the result. */
  computeDraft(base: ShapePoint[], params: LineEditParamsByTool[T]): ShapePoint[] | null;
  /** Shapes the commit creates (multi-shape tools). */
  computeCreated?(base: ShapePoint[], params: LineEditParamsByTool[T], target: LineEditTarget): LineEditNewShape[];
  /** Shape ids the commit deletes (multi-shape tools). */
  computeRemoved?(params: LineEditParamsByTool[T], target: LineEditTarget): string[];
  /** New params for a map click, or null to ignore the click. */
  onMapClick(
    base: ShapePoint[],
    params: LineEditParamsByTool[T],
    lng: number,
    lat: number,
    ctx: LineEditContext,
  ): LineEditParamsByTool[T] | null;
  /** One-line banner instruction for the current state. */
  instructions(session: LineEditSession<T>): string;
  /** Extra preview geometry (removed parts, handles, labels) beyond the
   *  draft and created lines. */
  previewExtras?(base: ShapePoint[], params: LineEditParamsByTool[T], session: LineEditSession<T>): LineEditPreviewFeature[];
  /** Why Done is unavailable for tool-specific reasons (routing pending, an
   *  unbridged gap…), or null. Checked after the generic validity checks. */
  blocker?(session: LineEditSession<T>): string | null;
  /** Other shapes the result was computed from; commit refuses if any of
   *  them changed since (same rule as the target's `base`). */
  dependencies?(params: LineEditParamsByTool[T]): { shapeId: string; points: ShapePoint[] }[];
  /** Async completion of a step (road routing). Returns the completed params,
   *  or null when nothing is pending. Applied to the same step, no new undo. */
  refine?(base: ShapePoint[], params: LineEditParamsByTool[T]): Promise<LineEditParamsByTool[T]> | null;
  /** What the commit will do to data beyond the geometry (trips, stops) —
   *  shown in the banner before Done and reported after it. */
  impact?(session: LineEditSession<T>, ctx: LineEditContext): string[];
  /** Feed writes beyond geometry (stub trip, stop copies), run inside the
   *  commit's single history step after the shapes are written. */
  commitExtras?(session: LineEditSession<T>, w: LineEditWriter): void;
  /** Done with no change just closes the tool (the vertex editor). */
  doneWithoutChange?: boolean;
  /** The tool's own map control renders the line (the vertex editor's
   *  mapbox-gl-draw buffer); the preview layer draws nothing for it. */
  drawsOwnGeometry?: boolean;
}

export const lineOf = (pts: ShapePoint[] | LngLat[]): GeoJSON.LineString => ({
  type: 'LineString',
  coordinates: (pts as (ShapePoint | LngLat)[]).map((p) =>
    Array.isArray(p) ? [p[0], p[1]] : [p.shape_pt_lon, p.shape_pt_lat],
  ),
});

export const pointOf = (p: ShapePoint | LngLat): GeoJSON.Point => ({
  type: 'Point',
  coordinates: Array.isArray(p) ? [p[0], p[1]] : [p.shape_pt_lon, p.shape_pt_lat],
});

export const feature = (
  geometry: GeoJSON.LineString | GeoJSON.Point,
  role: LineEditPreviewRole,
  label?: string,
): LineEditPreviewFeature => ({
  type: 'Feature',
  geometry,
  properties: label === undefined ? { role } : { role, label },
});

/** Endpoint markers shared by tools that act on one end/side of a line. */
export function endpointFeatures(base: ShapePoint[]): LineEditPreviewFeature[] {
  if (base.length < 2) return [];
  return [
    feature(pointOf(base[0]), 'endpoint', 'Start'),
    feature(pointOf(base[base.length - 1]), 'endpoint', 'End'),
  ];
}

/** Trips on a shape, and route stops on it (for impact reports). */
export function shapeUsage(shapeId: string, trips: Trip[], routeStops: RouteStop[]) {
  return {
    trips: trips.filter((t) => t.shape_id === shapeId).length,
    stops: routeStops.filter((rs) => rs.shape_id === shapeId).length,
  };
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
