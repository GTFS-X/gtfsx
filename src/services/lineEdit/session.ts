// Line-edit session API — the one place a line-edit tool's work reaches the
// store. Contract (types/lineEdit.ts):
//   start / params / click / step-undo / cancel  → UI state only (uiSlice.lineEdit)
//   commit                                       → ONE feed history step, writing
//                                                  exactly session.draft
import { useStore } from '../../store';
import type { Shape, ShapePoint, Trip } from '../../types/gtfs';
import type {
  LineEditParamsByTool,
  LineEditSession,
  LineEditStep,
  LineEditTarget,
  LineEditTool,
} from '../../types/lineEdit';
import { commitShapeGeometry } from '../shapeEdit';
import { getLineEditTool, lineEditLineGeometry, type LineEditPreviewFeature } from './tools';

/** Route + direction a shape serves: its first trip, else its draft _route_id. */
export function resolveLineEditTarget(shapeId: string, shapes: Shape[], trips: Trip[]): LineEditTarget | null {
  const shape = shapes.find((s) => s.shape_id === shapeId);
  if (!shape) return null;
  const trip = trips.find((t) => t.shape_id === shapeId);
  const dir = trip?.direction_id;
  return {
    shapeId,
    routeId: trip?.route_id ?? shape._route_id ?? null,
    directionId: dir === 0 || dir === 1 ? dir : null,
  };
}

const get = () => useStore.getState();

/** Enter a tool on a shape. Returns false (and changes nothing) if the shape
 *  doesn't exist or has fewer than 2 points. Replaces any running session. */
export function startLineEdit(tool: LineEditTool, shapeId: string): boolean {
  const st = get();
  const shape = st.shapes.find((s) => s.shape_id === shapeId);
  const target = resolveLineEditTarget(shapeId, st.shapes, st.trips);
  if (!shape || !target || shape.points.length < 2) return false;
  const def = getLineEditTool(tool);
  const params = def.initialParams(shape.points);
  const session: LineEditSession = {
    tool,
    target,
    base: shape.points,
    params,
    draft: def.computeDraft(shape.points, params),
    past: [],
    future: [],
  };
  st.setLineEdit(session);
  return true;
}

/** Apply new tool params: recompute the draft and record a session step. */
export function setLineEditParams<T extends LineEditTool>(params: LineEditParamsByTool[T]): void {
  const s = get().lineEdit as LineEditSession<T> | null;
  if (!s) return;
  const def = getLineEditTool(s.tool);
  const prev: LineEditStep<T> = { params: s.params, draft: s.draft };
  get().setLineEdit({
    ...s,
    params,
    draft: def.computeDraft(s.base, params),
    past: [...s.past, prev],
    future: [],
  } as LineEditSession);
}

/** Route a map click to the active tool. True when a session consumed it. */
export function lineEditMapClick(lng: number, lat: number): boolean {
  const s = get().lineEdit;
  if (!s) return false;
  const next = getLineEditTool(s.tool).onMapClick(s.base, s.params, lng, lat);
  if (next) setLineEditParams(next);
  return true;
}

/** Session-local undo/redo (Cmd/Ctrl+Z while a tool is open). Never touches
 *  the feed's history. Returns false when there's nothing to step. */
export function undoLineEditStep(): boolean {
  const s = get().lineEdit;
  if (!s || s.past.length === 0) return false;
  const prev = s.past[s.past.length - 1];
  get().setLineEdit({
    ...s,
    ...prev,
    past: s.past.slice(0, -1),
    future: [{ params: s.params, draft: s.draft }, ...s.future],
  } as LineEditSession);
  return true;
}

export function redoLineEditStep(): boolean {
  const s = get().lineEdit;
  if (!s || s.future.length === 0) return false;
  const [next, ...rest] = s.future;
  get().setLineEdit({
    ...s,
    ...next,
    past: [...s.past, { params: s.params, draft: s.draft }],
    future: rest,
  } as LineEditSession);
  return true;
}

/** Leave the tool with the feed untouched. */
export function cancelLineEdit(): void {
  if (get().lineEdit) get().setLineEdit(null);
}

/** True when the target shape changed (or vanished) after the session began —
 *  e.g. a feed-level undo — so the draft no longer applies. */
export function lineEditIsStale(session: LineEditSession, shapes: Shape[]): boolean {
  const shape = shapes.find((x) => x.shape_id === session.target.shapeId);
  return !shape || shape.points !== session.base;
}

/** Why Done is unavailable, or null when the session can be committed. */
export function lineEditBlocker(session: LineEditSession, shapes: Shape[]): string | null {
  if (lineEditIsStale(session, shapes)) return 'This shape changed outside the tool — cancel and start again.';
  if (!session.draft) return 'Nothing to apply yet.';
  if (session.draft.length < 2) return 'The result would have fewer than 2 points.';
  if (!session.draft.every((p) => Number.isFinite(p.shape_pt_lat) && Number.isFinite(p.shape_pt_lon))) {
    return 'The result has invalid coordinates.';
  }
  return null;
}

export type LineEditCommitResult = { ok: true } | { ok: false; error: string };

/** Write the draft to the feed as ONE undoable step and close the session.
 *  Refuses (and keeps the session open, feed untouched) if blocked. */
export function commitLineEdit(): LineEditCommitResult {
  const st = get();
  const s = st.lineEdit;
  if (!s) return { ok: false, error: 'No line edit in progress.' };
  const blocker = lineEditBlocker(s, st.shapes);
  if (blocker) return { ok: false, error: blocker };
  const draft = s.draft as ShapePoint[];
  st.setLineEdit(null);
  commitShapeGeometry(s.target.shapeId, draft, getLineEditTool(s.tool).historyLabel);
  return { ok: true };
}

/** Everything the preview layer draws for a session: the draft line (when
 *  there is one) plus the tool's extras. Pure — safe to call per render. */
export function buildLineEditPreview(session: LineEditSession): GeoJSON.FeatureCollection {
  const def = getLineEditTool(session.tool);
  const features: LineEditPreviewFeature[] = [
    ...(def.previewExtras?.(session.base, session.params as never) ?? []),
  ];
  if (session.draft && session.draft.length >= 2) {
    // Draft goes after 'removed' so it paints on top where they meet.
    const at = features.findIndex((f) => f.properties.role !== 'removed');
    features.splice(at === -1 ? features.length : at, 0, {
      type: 'Feature',
      geometry: lineEditLineGeometry(session.draft),
      properties: { role: 'draft' },
    });
  }
  return { type: 'FeatureCollection', features };
}
