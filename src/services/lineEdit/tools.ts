// Line-edit tool registry. Each tool is a small set of PURE functions over the
// session's base geometry and its own params; the session layer (session.ts)
// owns the store, history, preview and commit, so a tool never touches the
// feed. Adding a tool = a LineEditTool id + params type (types/lineEdit.ts)
// + a LineEditToolDef here (+ optional banner controls in
// components/map/lineEdit/LineEditBanner.tsx).
import type { ShapePoint } from '../../types/gtfs';
import type {
  LineEditParamsByTool,
  LineEditSession,
  LineEditTool,
  TrimParams,
} from '../../types/lineEdit';
import { nearestVertexIndex, trimShapeAtIndex } from '../shapeHelpers';

/** Preview feature roles, styled by LineEditPreviewLayer:
 *  - 'draft'    the proposed geometry (drawn by the session layer, not tools)
 *  - 'removed'  geometry the commit would delete (dashed, muted)
 *  - 'handle'   the point the user picked (cut point, split point…)
 *  - 'endpoint' labelled start/end markers so sides are unambiguous */
export type LineEditPreviewRole = 'draft' | 'removed' | 'handle' | 'endpoint';

export type LineEditPreviewFeature = GeoJSON.Feature<
  GeoJSON.LineString | GeoJSON.Point,
  { role: LineEditPreviewRole; label?: string }
>;

export interface LineEditToolDef<T extends LineEditTool> {
  id: T;
  /** Short tool name for the banner ("Trim"). */
  name: string;
  /** Label of the single feed-history step the commit records. */
  historyLabel: string;
  initialParams(base: ShapePoint[]): LineEditParamsByTool[T];
  /** Proposed geometry for these params, or null when there's nothing to
   *  apply yet (no point chosen, or the result would be a no-op/degenerate).
   *  The commit writes exactly this — so the preview IS the result. */
  computeDraft(base: ShapePoint[], params: LineEditParamsByTool[T]): ShapePoint[] | null;
  /** New params for a map click, or null to ignore the click. */
  onMapClick(
    base: ShapePoint[],
    params: LineEditParamsByTool[T],
    lng: number,
    lat: number,
  ): LineEditParamsByTool[T] | null;
  /** One-line banner instruction for the current state. */
  instructions(session: LineEditSession<T>): string;
  /** Extra preview geometry (removed parts, handles) beyond the draft line. */
  previewExtras?(base: ShapePoint[], params: LineEditParamsByTool[T]): LineEditPreviewFeature[];
}

const lineOf = (pts: ShapePoint[]): GeoJSON.LineString => ({
  type: 'LineString',
  coordinates: pts.map((p) => [p.shape_pt_lon, p.shape_pt_lat]),
});
const pointOf = (p: ShapePoint): GeoJSON.Point => ({
  type: 'Point',
  coordinates: [p.shape_pt_lon, p.shape_pt_lat],
});

/** Endpoint markers shared by tools that act on one end/side of a line. */
export function endpointFeatures(base: ShapePoint[]): LineEditPreviewFeature[] {
  if (base.length < 2) return [];
  return [
    { type: 'Feature', geometry: pointOf(base[0]), properties: { role: 'endpoint', label: 'Start' } },
    { type: 'Feature', geometry: pointOf(base[base.length - 1]), properties: { role: 'endpoint', label: 'End' } },
  ];
}

/** The side trimShapeAtIndex removes, given the side the user keeps. */
const removedSide = (keep: TrimParams['keep']): 'start' | 'end' => (keep === 'start' ? 'end' : 'start');

export const trimTool: LineEditToolDef<'trim'> = {
  id: 'trim',
  name: 'Trim',
  historyLabel: 'trim shape',
  initialParams: () => ({ cutIndex: null, keep: 'start' }),
  computeDraft(base, { cutIndex, keep }) {
    if (cutIndex === null) return null;
    const out = trimShapeAtIndex(base, removedSide(keep), cutIndex);
    // trimShapeAtIndex returns its input when the cut would leave <2 points;
    // a cut at the kept side's far end removes nothing. Neither is applicable.
    if (out === base || out.length === base.length) return null;
    return out;
  },
  onMapClick(base, params, lng, lat) {
    const idx = nearestVertexIndex(base, lng, lat);
    return idx === -1 ? null : { ...params, cutIndex: idx };
  },
  instructions(session) {
    const { params, draft, base } = session;
    if (params.cutIndex === null) return 'Click the highlighted line where it should be cut';
    if (!draft) return `Nothing to remove there — pick another point or keep the ${params.keep === 'start' ? 'end' : 'start'} side`;
    return `Keeping the ${params.keep} side (${draft.length} of ${base.length} points) — click to move the cut`;
  },
  previewExtras(base, { cutIndex, keep }) {
    const extras = endpointFeatures(base);
    if (cutIndex === null || cutIndex < 0 || cutIndex >= base.length) return extras;
    const removed = keep === 'start' ? base.slice(cutIndex) : base.slice(0, cutIndex + 1);
    if (removed.length >= 2) {
      extras.unshift({ type: 'Feature', geometry: lineOf(removed), properties: { role: 'removed' } });
    }
    extras.push({ type: 'Feature', geometry: pointOf(base[cutIndex]), properties: { role: 'handle' } });
    return extras;
  },
};

// The registry is typed per tool so each def sees its own params.
export const LINE_EDIT_TOOLS: { [T in LineEditTool]: LineEditToolDef<T> } = {
  trim: trimTool,
};

export function getLineEditTool<T extends LineEditTool>(tool: T): LineEditToolDef<T> {
  return LINE_EDIT_TOOLS[tool] as LineEditToolDef<T>;
}

export { lineOf as lineEditLineGeometry };
