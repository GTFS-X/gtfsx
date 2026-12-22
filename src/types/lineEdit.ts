import type { ShapePoint } from './gtfs';

/**
 * Line-edit mode — the shared foundation for every map tool that reshapes
 * shapes: trim, edit vertices, extend, reverse, simplify (one shape) and
 * (and, next, tools that create or consume shapes).
 *
 * A session is pure UI state (uiSlice.lineEdit, never in HISTORY_KEYS or the
 * persisted keys): entering a tool, previewing and cancelling never touch the
 * feed. Only commitLineEdit() writes, as ONE undoable history step, and it
 * writes exactly the `draft` the preview was drawing.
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
  | 'simplify';

export type LngLat = [number, number];

/** What the session edits: always one target shape, with the route /
 *  direction it serves resolved at entry (via its first trip, else the draft
 *  _route_id). */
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

export interface LineEditParamsByTool {
  trim: TrimParams;
  vertices: VerticesParams;
  extend: ExtendParams;
  reverse: ReverseParams;
  simplify: SimplifyParams;
}

/** What a set of params produces. Commit writes exactly this. */
export interface LineEditOutput {
  /** Proposed geometry for the target, or null when it is unchanged. */
  draft: ShapePoint[] | null;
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
