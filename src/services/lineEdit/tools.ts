// Line-edit tool registry. Each tool is a small set of PURE functions over the
// session's base geometry and its own params (contract: toolTypes.ts); the
// session layer (session.ts) owns the store, history, preview and commit, so
// a tool never touches the feed. Adding a tool = a LineEditTool id + params
// type (types/lineEdit.ts) + a LineEditToolDef (+ optional banner controls in
// components/map/lineEdit/LineEditBanner.tsx).
import type { LineEditTool, TrimParams } from '../../types/lineEdit';
import { nearestVertexIndex, trimShapeAtIndex } from '../shapeHelpers';
import { combineTool, duplicateTool, splitTool } from './multiShapeTools';
import { extendTool, reverseTool, simplifyTool, verticesTool } from './singleShapeTools';
import { endpointFeatures, feature, lineOf, pointOf, type LineEditToolDef } from './toolTypes';

export type { LineEditToolDef, LineEditPreviewFeature, LineEditPreviewRole, LineEditContext } from './toolTypes';
export { endpointFeatures } from './toolTypes';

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
    if (removed.length >= 2) extras.unshift(feature(lineOf(removed), 'removed'));
    extras.push(feature(pointOf(base[cutIndex]), 'handle'));
    return extras;
  },
};

// The registry is typed per tool so each def sees its own params.
export const LINE_EDIT_TOOLS: { [T in LineEditTool]: LineEditToolDef<T> } = {
  trim: trimTool,
  vertices: verticesTool,
  extend: extendTool,
  reverse: reverseTool,
  simplify: simplifyTool,
  split: splitTool,
  duplicate: duplicateTool,
  combine: combineTool,
};

export function getLineEditTool<T extends LineEditTool>(tool: T): LineEditToolDef<T> {
  return LINE_EDIT_TOOLS[tool] as LineEditToolDef<T>;
}

export { lineOf as lineEditLineGeometry };
