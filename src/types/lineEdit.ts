import type { ShapePoint } from './gtfs';

/**
 * Line-edit mode — the shared foundation for every map tool that reshapes a
 * single shape (trim today; extend, split, join, reverse, simplify… next).
 *
 * A session is pure UI state (uiSlice.lineEdit, never in HISTORY_KEYS or the
 * persisted keys): entering a tool, previewing and cancelling never touch the
 * feed. Only commitLineEdit() writes, as ONE undoable history step, and it
 * writes exactly the `draft` the preview layer was drawing.
 *
 * See services/lineEdit/ for the API and the tool registry.
 */

/** Tool ids. Add a tool here, give it a LineEditParamsByTool entry and a
 *  LineEditToolDef in services/lineEdit/tools.ts. */
export type LineEditTool = 'trim';

/** What the session edits: always one shape, with the route / direction it
 *  serves resolved at entry (via its first trip, else the draft _route_id). */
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

export interface LineEditParamsByTool {
  trim: TrimParams;
}

/** One reversible step of a session: the tool's parameters and the draft
 *  they produce. Session-local undo/redo walks these. */
export interface LineEditStep<T extends LineEditTool = LineEditTool> {
  params: LineEditParamsByTool[T];
  /** Proposed geometry, or null when nothing would change yet. */
  draft: ShapePoint[] | null;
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
