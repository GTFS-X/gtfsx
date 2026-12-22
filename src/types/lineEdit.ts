import type { ShapePoint } from './gtfs';

/**
 * Line-edit mode — the shared foundation for every map tool that reshapes
 * shapes: trim, edit vertices, extend, reverse, simplify (one shape) and
 * split, duplicate, combine (which also create or consume shapes).
 *
 * A session is pure UI state (uiSlice.lineEdit, never in HISTORY_KEYS or the
 * persisted keys): entering a tool, previewing and cancelling never touch the
 * feed. Only commitLineEdit() writes, as ONE undoable history step, and it
 * writes exactly the `draft` / `created` / `removed` the preview was drawing.
 *
 * See services/lineEdit/ for the API and the tool registry.
 */

/** Tool ids. Add a tool here, give it a LineEditParamsByTool entry and a
 *  LineEditToolDef in services/lineEdit/tools.ts. */
export type LineEditTool =
  | 'trim'
  | 'vertices'
  | 'extend'
  | 'reverse'
  | 'simplify'
  | 'split'
  | 'duplicate'
  | 'combine';

export type LngLat = [number, number];

/** What the session edits: always one target shape, with the route /
 *  direction it serves resolved at entry (via its first trip, else the draft
 *  _route_id). Multi-shape tools name their other inputs in their params. */
export interface LineEditTarget {
  shapeId: string;
  routeId: string | null;
  directionId: 0 | 1 | null;
}

/** Trim: cut at a vertex and keep one side. `cutIndex` null = nothing chosen
 *  yet. `keep: 'start'` keeps the shape's beginning up to the cut (the tail
 *  is removed); `keep: 'end'` keeps from the cut to the shape's end. */
export interface TrimParams {
  cutIndex: number | null;
  keep: 'start' | 'end';
}

/** Edit vertices: the edited line as the vertex editor (mapbox-gl-draw
 *  shapeEditMode) reports it. null = untouched (the base geometry). */
export interface VerticesParams {
  coords: LngLat[] | null;
}

/** Road-routing state for tools that can snap new geometry to roads. The
 *  route is fetched asynchronously (Mapbox Directions) and lands in the SAME
 *  session step that asked for it; Done is blocked while it's pending or
 *  failed, so a commit can never apply a path the preview didn't show. */
export type SnapState = 'off' | 'pending' | 'ok' | 'failed';

/** Extend: append new segments at either end. `waypoints` are the clicked
 *  points in drawing order (away from the chosen end). With `snap`, `routed`
 *  holds the road path from the end vertex through the waypoints. */
export interface ExtendParams {
  end: 'start' | 'end';
  waypoints: LngLat[];
  snap: boolean;
  snapState: SnapState;
  routed: LngLat[] | null;
}

/** Reverse: flip the vertex order. No inputs; the session previews it. */
export interface ReverseParams {
  reversed: true;
}

/** Simplify: Ramer–Douglas–Peucker with a tolerance in metres. */
export interface SimplifyParams {
  toleranceM: number;
}

/** A point on a line: on segment `seg` (between vertex seg and seg+1) at
 *  fraction `t`, or exactly on vertex `seg` when t === 0. */
export interface LinePosition {
  seg: number;
  t: number;
  point: LngLat;
}

/** Split: cut the line in two at `at`. The ORIGINAL shape id (and with it
 *  every trip and stop pattern that references it) stays with the part named
 *  by `originalKeeps`; the other part becomes `newShapeId`. */
export interface SplitParams {
  at: LinePosition | null;
  originalKeeps: 'first' | 'second';
  newShapeId: string;
  /** The source shape's name at entry (names the new part). */
  sourceName?: string;
}

/** Duplicate: an independent copy (optionally reversed, optionally with the
 *  route's stops and a stub trip), the original untouched. */
export interface DuplicateParams {
  newShapeId: string;
  newTripId: string;
  reverse: boolean;
  copyStops: boolean;
  /** Captured at entry: the source's name, and whether this route has a trip
   *  / stops on it (decides the stub trip, the stop copy and the route link). */
  sourceName?: string;
  hasTrip: boolean;
  stopCount: number;
}

/** One input line of a combine, in join order. `points` is the store's array
 *  at the time it was added (commit refuses if it changed since). */
export interface CombinePart {
  shapeId: string;
  flip: boolean;
  points: ShapePoint[];
  /** Trips + route stops that reference this shape when it was added. Only
   *  an unreferenced line may be deleted by `removeJoined`. */
  refs: number;
}

/** How a combine bridges the gap between consecutive lines. */
export type CombineGapMode = 'straight' | 'snap';

/** Combine/join: lines joined end to start in `parts` order (the target is
 *  one of them), written onto the target shape. Gaps wider than the join
 *  tolerance must be bridged explicitly (`gapMode`); nothing is assumed. */
export interface CombineParams {
  parts: CombinePart[];
  gapMode: CombineGapMode | null;
  snapState: SnapState;
  /** Routed connector per join (index i joins parts[i] → parts[i+1]); null
   *  for joins that need none. Only meaningful with gapMode 'snap'. */
  connectors: (LngLat[] | null)[] | null;
  /** Also delete the other input lines — only offered for lines nothing
   *  (no trip, no route stop) references. */
  removeJoined: boolean;
}

export interface LineEditParamsByTool {
  trim: TrimParams;
  vertices: VerticesParams;
  extend: ExtendParams;
  reverse: ReverseParams;
  simplify: SimplifyParams;
  split: SplitParams;
  duplicate: DuplicateParams;
  combine: CombineParams;
}

/** A shape a commit will create. */
export interface LineEditNewShape {
  shapeId: string;
  points: ShapePoint[];
  name?: string;
  /** Draft route link (Shape._route_id) so the shape is listed under its
   *  route before any trip uses it. */
  routeId?: string;
  /** Short preview label ("Part 2", "Copy"). */
  label: string;
}

/** What a set of params produces: the target's new geometry plus any shapes
 *  created or removed. Commit writes exactly this. */
export interface LineEditOutput {
  /** Proposed geometry for the target, or null when it is unchanged. */
  draft: ShapePoint[] | null;
  created: LineEditNewShape[];
  /** Shape ids the commit deletes (never one that is still referenced). */
  removed: string[];
}

/** One reversible step of a session: the tool's parameters and what they
 *  produce. Session-local undo/redo walks these. */
export interface LineEditStep<T extends LineEditTool = LineEditTool> extends LineEditOutput {
  params: LineEditParamsByTool[T];
}

export interface LineEditSession<T extends LineEditTool = LineEditTool> extends LineEditStep<T> {
  tool: T;
  target: LineEditTarget;
  /** The target's points AT ENTRY (same reference as the store's array).
   *  Drafts are computed from this, and commit refuses if the shape has
   *  changed underneath the session (e.g. a feed-level undo). */
  base: ShapePoint[];
  /** Session-local history of steps (not the feed's undo stack). */
  past: LineEditStep<T>[];
  future: LineEditStep<T>[];
}
