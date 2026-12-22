// Line-edit session API — the one place a line-edit tool's work reaches the
// store. Contract (types/lineEdit.ts):
//   start / params / click / step-undo / cancel  → UI state only (uiSlice.lineEdit)
//   commit                                       → ONE feed history step, writing
//                                                  exactly the session's draft,
//                                                  created and removed shapes
import { create } from 'zustand';
import { useStore } from '../../store';
import { historyTransaction } from '../../store/history';
import type { ShapeDistanceReport } from '../../store/shapeSlice';
import type { Shape, ShapePoint, Trip } from '../../types/gtfs';
import type {
  LineEditOutput,
  LineEditParamsByTool,
  LineEditSession,
  LineEditStep,
  LineEditTarget,
  LineEditTool,
} from '../../types/lineEdit';
import { clearedTripsMessage } from '../shapeEdit';
import { getLineEditTool, lineEditLineGeometry } from './tools';
import { feature, type LineEditContext, type LineEditPreviewFeature, type LineEditToolDef } from './toolTypes';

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

/** Default map pick radius (metres) when the caller can't measure the zoom. */
export const DEFAULT_PICK_RADIUS_M = 30;

/** Read-only feed context for a tool. */
export function lineEditContext(target: LineEditTarget, pickRadiusM = DEFAULT_PICK_RADIUS_M): LineEditContext {
  const st = get();
  return { shapes: st.shapes, trips: st.trips, routeStops: st.routeStops, target, pickRadiusM };
}

function computeStep<T extends LineEditTool>(
  def: LineEditToolDef<T>,
  base: ShapePoint[],
  params: LineEditParamsByTool[T],
  target: LineEditTarget,
): LineEditStep<T> {
  return {
    params,
    draft: def.computeDraft(base, params),
    created: def.computeCreated?.(base, params, target) ?? [],
    removed: def.computeRemoved?.(params, target) ?? [],
  };
}

const stepOf = <T extends LineEditTool>(s: LineEditSession<T>): LineEditStep<T> => ({
  params: s.params,
  draft: s.draft,
  created: s.created,
  removed: s.removed,
});

/** Run the tool's async completion (road routing) for the current step, and
 *  fold the result into that SAME step if nothing changed meanwhile. */
function refineCurrentStep(): void {
  const s = get().lineEdit;
  if (!s) return;
  const def = getLineEditTool(s.tool);
  const pending = def.refine?.(s.base, s.params as never);
  if (!pending) return;
  const asked = s.params;
  pending
    .then((params) => {
      const cur = get().lineEdit;
      if (!cur || cur.params !== asked) return; // superseded or cancelled
      get().setLineEdit({ ...cur, ...computeStep(def as LineEditToolDef<LineEditTool>, cur.base, params, cur.target) } as LineEditSession);
    })
    .catch(() => { /* refine reports failure through its params */ });
}

/** Enter a tool on a shape. Returns false (and changes nothing) if the shape
 *  doesn't exist or has fewer than 2 points. Replaces any running session.
 *  `routeId` names the route the user is working in (a shape shared by two
 *  routes otherwise resolves to its first trip's route). */
export function startLineEdit(tool: LineEditTool, shapeId: string, opts: { routeId?: string | null } = {}): boolean {
  const st = get();
  const shape = st.shapes.find((s) => s.shape_id === shapeId);
  const resolved = resolveLineEditTarget(shapeId, st.shapes, st.trips);
  if (!shape || !resolved || shape.points.length < 2) return false;
  const target: LineEditTarget = opts.routeId ? { ...resolved, routeId: opts.routeId } : resolved;
  const def = getLineEditTool(tool) as LineEditToolDef<LineEditTool>;
  const params = def.initialParams(shape.points, lineEditContext(target));
  const session: LineEditSession = {
    tool,
    target,
    base: shape.points,
    ...computeStep(def, shape.points, params, target),
    past: [],
    future: [],
  };
  st.setLineEdit(session);
  // A new tool supersedes the last commit's report (it may since be undone).
  useLineEditReport.setState({ report: null });
  refineCurrentStep();
  return true;
}

/** Apply new tool params: recompute the output and record a session step. */
export function setLineEditParams<T extends LineEditTool>(params: LineEditParamsByTool[T]): void {
  const s = get().lineEdit as LineEditSession<T> | null;
  if (!s) return;
  const def = getLineEditTool(s.tool);
  get().setLineEdit({
    ...s,
    ...computeStep(def, s.base, params, s.target),
    past: [...s.past, stepOf(s)],
    future: [],
  } as LineEditSession);
  refineCurrentStep();
}

/** Route a map click to the active tool. True when a session consumed it.
 *  `pickRadiusM` is how close (metres, at the current zoom) a click must be
 *  to pick an endpoint or another line. */
export function lineEditMapClick(lng: number, lat: number, pickRadiusM = DEFAULT_PICK_RADIUS_M): boolean {
  const s = get().lineEdit;
  if (!s) return false;
  const def = getLineEditTool(s.tool) as LineEditToolDef<LineEditTool>;
  const next = def.onMapClick(s.base, s.params, lng, lat, lineEditContext(s.target, pickRadiusM));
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
    future: [stepOf(s), ...s.future],
  } as LineEditSession);
  refineCurrentStep();
  return true;
}

export function redoLineEditStep(): boolean {
  const s = get().lineEdit;
  if (!s || s.future.length === 0) return false;
  const [next, ...rest] = s.future;
  get().setLineEdit({
    ...s,
    ...next,
    past: [...s.past, stepOf(s)],
    future: rest,
  } as LineEditSession);
  refineCurrentStep();
  return true;
}

/** Leave the tool with the feed untouched. */
export function cancelLineEdit(): void {
  if (get().lineEdit) get().setLineEdit(null);
}

/** True when the target shape (or another shape the result depends on)
 *  changed or vanished after the session began — e.g. a feed-level undo — so
 *  the draft no longer applies. */
export function lineEditIsStale(session: LineEditSession, shapes: Shape[]): boolean {
  const shape = shapes.find((x) => x.shape_id === session.target.shapeId);
  if (!shape || shape.points !== session.base) return true;
  const deps = getLineEditTool(session.tool).dependencies?.(session.params as never) ?? [];
  return deps.some((d) => shapes.find((x) => x.shape_id === d.shapeId)?.points !== d.points);
}

const hasOutput = (o: LineEditOutput) => !!o.draft || o.created.length > 0 || o.removed.length > 0;

function invalidLine(points: ShapePoint[]): string | null {
  if (points.length < 2) return 'would have fewer than 2 points';
  if (!points.every((p) => Number.isFinite(p.shape_pt_lat) && Number.isFinite(p.shape_pt_lon)
    && Math.abs(p.shape_pt_lat) <= 90 && Math.abs(p.shape_pt_lon) <= 180)) return 'has invalid coordinates';
  const a = points[0];
  if (points.every((p) => p.shape_pt_lat === a.shape_pt_lat && p.shape_pt_lon === a.shape_pt_lon)) return 'has no length';
  return null;
}

/** Why Done is unavailable, or null when the session can be committed. */
export function lineEditBlocker(session: LineEditSession, shapes: Shape[]): string | null {
  if (lineEditIsStale(session, shapes)) return 'This shape changed outside the tool — cancel and start again.';
  const def = getLineEditTool(session.tool);
  const toolBlocker = def.blocker?.(session as never);
  if (toolBlocker) return toolBlocker;
  if (!hasOutput(session)) return def.doneWithoutChange ? null : 'Nothing to apply yet.';
  if (session.draft) {
    const bad = invalidLine(session.draft);
    if (bad) return bad === 'would have fewer than 2 points' ? 'The result would have fewer than 2 points.' : `The result ${bad}.`;
  }
  for (const c of session.created) {
    const bad = invalidLine(c.points);
    if (bad) return `${c.label} ${bad}.`;
    if (shapes.some((s) => s.shape_id === c.shapeId)) return `Shape id ${c.shapeId} is already taken — cancel and start again.`;
  }
  return null;
}

/** What Done will do beyond the geometry (trips, stops), for the banner. */
export function lineEditImpact(session: LineEditSession): string[] {
  const def = getLineEditTool(session.tool);
  return def.impact?.(session as never, lineEditContext(session.target)) ?? [];
}

/** The last commit's report (what happened to trips and distances), for the
 *  map toast. Transient UI state, never in the feed. */
export const useLineEditReport = create<{ report: { title: string; lines: string[]; nonce: number } | null }>(() => ({ report: null }));

export type LineEditCommitResult = { ok: true; notices?: string[] } | { ok: false; error: string };

/** Write the session's output to the feed as ONE undoable step and close the
 *  session. Refuses (and keeps the session open, feed untouched) if blocked. */
export function commitLineEdit(): LineEditCommitResult {
  const st = get();
  const s = st.lineEdit;
  if (!s) return { ok: false, error: 'No line edit in progress.' };
  const blocker = lineEditBlocker(s, st.shapes);
  if (blocker) return { ok: false, error: blocker };
  const def = getLineEditTool(s.tool) as LineEditToolDef<LineEditTool>;
  if (!hasOutput(s)) { // doneWithoutChange: nothing to write
    st.setLineEdit(null);
    return { ok: true };
  }
  const impact = lineEditImpact(s);
  st.setLineEdit(null);

  const reports: (ShapeDistanceReport | null)[] = [];
  const renumber = (pts: ShapePoint[]) => pts.map((p, i) => ({
    shape_pt_lat: p.shape_pt_lat,
    shape_pt_lon: p.shape_pt_lon,
    shape_pt_sequence: i,
    shape_dist_traveled: 0,
  }));
  historyTransaction(def.historyLabel, () => {
    if (s.draft) {
      get().updateShapePoints(s.target.shapeId, renumber(s.draft));
      reports.push(get().recalcShapeDistances(s.target.shapeId));
    }
    for (const c of s.created) {
      get().addShape({
        shape_id: c.shapeId,
        points: renumber(c.points),
        ...(c.name ? { _name: c.name } : {}),
        ...(c.routeId ? { _route_id: c.routeId } : {}),
      });
      reports.push(get().recalcShapeDistances(c.shapeId));
    }
    if (def.commitExtras) {
      const w = get();
      def.commitExtras(s, { trips: w.trips, routeStops: w.routeStops, addTrip: w.addTrip, addRouteStop: w.addRouteStop });
    }
    for (const id of s.removed) get().removeShape(id);
  });

  const notices = [...impact, ...reports.map(clearedTripsMessage).filter((m): m is string => !!m)];
  if (notices.length > 0) {
    useLineEditReport.setState((r) => ({
      report: { title: `${def.name} applied — ⌘Z undoes it`, lines: notices, nonce: (r.report?.nonce ?? 0) + 1 },
    }));
  }
  return notices.length > 0 ? { ok: true, notices } : { ok: true };
}

/** Everything the preview layer draws for a session: the draft line (when
 *  there is one), created lines, plus the tool's extras. Pure — safe to call
 *  per render. */
export function buildLineEditPreview(session: LineEditSession): GeoJSON.FeatureCollection {
  const def = getLineEditTool(session.tool) as LineEditToolDef<LineEditTool>;
  if (def.drawsOwnGeometry) return { type: 'FeatureCollection', features: [] };
  const features: LineEditPreviewFeature[] = [...(def.previewExtras?.(session.base, session.params, session) ?? [])];
  const lines: LineEditPreviewFeature[] = [];
  if (session.draft && session.draft.length >= 2) lines.push(feature(lineEditLineGeometry(session.draft), 'draft'));
  for (const c of session.created) {
    if (c.points.length >= 2) lines.push(feature(lineEditLineGeometry(c.points), 'created', c.label));
  }
  // Result lines go after the leading 'removed'/'original' context so they
  // paint on top where they meet.
  const at = features.findIndex((f) => f.properties.role !== 'removed' && f.properties.role !== 'original');
  features.splice(at === -1 ? features.length : at, 0, ...lines);
  return { type: 'FeatureCollection', features };
}
