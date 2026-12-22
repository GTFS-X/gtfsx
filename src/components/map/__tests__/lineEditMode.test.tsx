// @vitest-environment jsdom
// Line-edit foundation + the Trim tool. Covers the feed-protection contract
// (enter / preview / cancel leave the feed byte-identical; only Done writes,
// as one undo step, exactly the previewed draft), the shared banner, the
// Routes › Shapes entry point, and MapView/AppShell wiring.
//
// Origin: trim mode had no Esc branch, no exit button and a generic banner;
// the only way out was clicking the map, which applied a trim.
import '../../../test-utils/dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetStore, store } from '../../../test-utils/store';
import { DATA_KEYS } from '../../../store/persistedKeys';
import { historyDepths, undo } from '../../../store/history';
import type { Route, Shape, ShapePoint, Trip } from '../../../types/gtfs';
import type { TrimParams } from '../../../types/lineEdit';
import {
  buildLineEditPreview,
  cancelLineEdit,
  commitLineEdit,
  lineEditBlocker,
  lineEditMapClick,
  redoLineEditStep,
  setLineEditParams,
  startLineEdit,
  undoLineEditStep,
} from '../../../services/lineEdit';
import { DrawingIndicator } from '../DrawingIndicator';
import { RouteShapesTab } from '../../routes/RouteShapesTab';

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(join(here, '..', f), 'utf8');

// Five vertices due north along lon -111.
const pts: ShapePoint[] = [0, 1, 2, 3, 4].map((i) => ({
  shape_pt_lat: 45 + i * 0.01,
  shape_pt_lon: -111,
  shape_pt_sequence: i,
  shape_dist_traveled: i * 1000,
}));
const shape: Shape = { shape_id: 'SH', _name: 'Outbound loop', points: pts } as Shape;
const other: Shape = { shape_id: 'OTHER', points: pts.map((p) => ({ ...p, shape_pt_lon: -112 })) } as Shape;

function seed() {
  resetStore({
    routes: [{ route_id: 'R', route_short_name: '10', route_long_name: 'Ten', route_type: 3, route_color: '274BAC' } as Route],
    shapes: [shape, other],
    trips: [{ trip_id: 'T1', route_id: 'R', service_id: 'WK', direction_id: 1, shape_id: 'SH' } as Trip],
    sidebarSection: 'routes',
    routeDetailTab: 'shapes',
    editingRouteId: 'R',
    selectedRouteId: 'R',
  });
}

/** Serialize every persisted feed key — the "feed bytes". */
const feedBytes = () => {
  const st = store() as unknown as Record<string, unknown>;
  return JSON.stringify(DATA_KEYS.map((k) => [k, st[k]]));
};
const coords = (p: ShapePoint[]) => p.map((x) => [x.shape_pt_lon, x.shape_pt_lat]);
const shapeSH = () => store().shapes.find((s) => s.shape_id === 'SH')!;
/** Click the map exactly on vertex i of the target. */
const clickVertex = (i: number) => lineEditMapClick(pts[i].shape_pt_lon, pts[i].shape_pt_lat);

describe('line-edit session: feed protection', () => {
  beforeEach(seed);

  it('enter → preview → step back → cancel leaves the feed byte-identical and the undo stack empty', () => {
    const before = feedBytes();
    const depths = historyDepths();

    expect(startLineEdit('trim', 'SH')).toBe(true);
    expect(store().mapMode).toBe('line_edit');
    clickVertex(2);
    expect(store().lineEdit?.draft).not.toBeNull();
    setLineEditParams<'trim'>({ ...(store().lineEdit!.params as TrimParams), keep: 'end' });
    undoLineEditStep();
    redoLineEditStep();
    expect(feedBytes()).toBe(before); // previewing never writes

    cancelLineEdit();
    expect(store().mapMode).toBe('select');
    expect(store().lineEdit).toBeNull();
    expect(feedBytes()).toBe(before);
    expect(historyDepths()).toEqual(depths);
  });

  it('leaving via setMapMode (e.g. another tool) also discards the draft', () => {
    const before = feedBytes();
    startLineEdit('trim', 'SH');
    clickVertex(3);
    store().setMapMode('select');
    expect(store().lineEdit).toBeNull();
    expect(feedBytes()).toBe(before);
  });

  it('resolves the target route + direction and refuses unknown / degenerate shapes', () => {
    startLineEdit('trim', 'SH');
    expect(store().lineEdit?.target).toEqual({ shapeId: 'SH', routeId: 'R', directionId: 1 });
    cancelLineEdit();
    expect(startLineEdit('trim', 'nope')).toBe(false);
    expect(store().lineEdit).toBeNull();
  });
});

describe('Trim tool: cut point + retained side', () => {
  beforeEach(seed);

  it('keep start keeps vertices 0..cut; keep end keeps cut..last', () => {
    startLineEdit('trim', 'SH');
    clickVertex(2);
    expect(coords(store().lineEdit!.draft!)).toEqual(coords(pts.slice(0, 3)));
    setLineEditParams<'trim'>({ cutIndex: 2, keep: 'end' });
    expect(coords(store().lineEdit!.draft!)).toEqual(coords(pts.slice(2)));
  });

  it('a cut that removes nothing has no draft and Done is blocked', () => {
    startLineEdit('trim', 'SH');
    expect(lineEditBlocker(store().lineEdit!, store().shapes)).toBe('Nothing to apply yet.');
    clickVertex(4); // keep start, cut at the last vertex → nothing removed
    expect(store().lineEdit!.draft).toBeNull();
    expect(commitLineEdit().ok).toBe(false);
    expect(store().lineEdit).not.toBeNull(); // still open, feed untouched
  });

  it('Done applies exactly the previewed geometry as ONE undo step; undo restores the original', () => {
    const before = feedBytes();
    const undoDepth = historyDepths().undo;
    startLineEdit('trim', 'SH');
    clickVertex(1);
    setLineEditParams<'trim'>({ cutIndex: 1, keep: 'end' });
    const preview = buildLineEditPreview(store().lineEdit!);
    const draftLine = preview.features.find((f) => f.properties?.role === 'draft')!;

    expect(commitLineEdit()).toEqual({ ok: true });
    expect(store().mapMode).toBe('select');
    expect(coords(shapeSH().points)).toEqual((draftLine.geometry as GeoJSON.LineString).coordinates);
    expect(coords(shapeSH().points)).toEqual(coords(pts.slice(1)));
    expect(store().shapes.find((s) => s.shape_id === 'OTHER')).toEqual(other); // unrelated data intact
    expect(historyDepths().undo).toBe(undoDepth + 1);

    undo();
    expect(feedBytes()).toBe(before);
  });

  it('preview marks the removed part, the cut handle and labelled endpoints', () => {
    startLineEdit('trim', 'SH');
    clickVertex(3);
    const roles = buildLineEditPreview(store().lineEdit!).features.map((f) => f.properties?.role);
    expect(roles).toEqual(['removed', 'draft', 'endpoint', 'endpoint', 'handle']);
  });

  it('refuses to commit if the shape changed underneath the session', () => {
    startLineEdit('trim', 'SH');
    clickVertex(2);
    store().updateShapePoints('SH', pts.slice(0, 4));
    const changed = feedBytes();
    const r = commitLineEdit();
    expect(r.ok).toBe(false);
    expect(feedBytes()).toBe(changed);
  });
});

describe('line-edit banner', () => {
  beforeEach(seed);

  it('names tool + target, blocks Done until a cut, and Cancel exits with the feed untouched', async () => {
    const user = userEvent.setup();
    const before = feedBytes();
    startLineEdit('trim', 'SH');
    render(<DrawingIndicator />);

    expect(screen.getByTestId('line-edit-title')).toHaveTextContent('Trim: 10 · Outbound loop');
    expect(screen.getByTestId('line-edit-instructions')).toHaveTextContent(/where it should be cut/);
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    expect(screen.getByTestId('line-edit-banner')).toHaveTextContent(/Esc/);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store().lineEdit).toBeNull();
    expect(feedBytes()).toBe(before);
    expect(screen.queryByTestId('line-edit-banner')).not.toBeInTheDocument();
  });

  it('the Keep toggle switches the retained side and Done applies it', async () => {
    const user = userEvent.setup();
    startLineEdit('trim', 'SH');
    render(<DrawingIndicator />);
    clickVertex(2);
    await user.click(await screen.findByRole('radio', { name: 'End side' }));
    expect((store().lineEdit!.params as TrimParams).keep).toBe('end');
    expect(screen.getByTestId('line-edit-instructions')).toHaveTextContent(/Keeping the end side \(3 of 5 points\)/);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(coords(shapeSH().points)).toEqual(coords(pts.slice(2)));
    expect(store().lineEdit).toBeNull();
  });
});

describe('Routes › Shapes Trim entry point', () => {
  beforeEach(seed);

  it('Trim opens the tool on that shape; the row offers Cancel', async () => {
    const user = userEvent.setup();
    render(<RouteShapesTab />);
    await user.click(screen.getAllByRole('button', { name: 'Trim' })[0]);
    expect(store().lineEdit?.tool).toBe('trim');
    expect(store().lineEdit?.target.shapeId).toBe('SH');

    expect(screen.getByTestId('line-edit-active-note')).toHaveTextContent(/Trim in progress/);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store().lineEdit).toBeNull();
  });
});

describe('wiring (source contracts — MapView needs a live Mapbox map)', () => {
  it('MapView: Esc in line_edit cancels; clicks go to the session; no window-global trim state', () => {
    const text = src('MapView.tsx');
    expect(text).toMatch(/if \(currentMode === 'line_edit'\) \{[\s\S]{0,400}?cancelLineEdit\(\)/);
    expect(text).toMatch(/mapMode === 'line_edit'\) \{[\s\S]{0,300}?lineEditMapClick\(/);
    expect(text).toContain('<LineEditPreviewLayer />');
    expect(text).not.toContain('__trimShape');
  });

  it('AppShell: Cmd/Ctrl+Z steps the session instead of the feed while a tool is open', () => {
    const text = src('../layout/AppShell.tsx');
    expect(text).toMatch(/if \(useStore\.getState\(\)\.lineEdit\) \{\s*if \(e\.shiftKey\) redoLineEditStep\(\);\s*else undoLineEditStep\(\);/);
  });

  it('RouteLayer spotlights the target and hides it once a draft is previewed', () => {
    const text = src('RouteLayer.tsx');
    expect(text).toContain("id: 'route-line-edit-casing'");
    expect(text).toMatch(/'line-opacity': \['case',\s*\['get', 'isLineEditTarget'\], 1,/);
    expect(text).toContain('!(lineEditHasDraft && shape.shape_id === lineEditShapeId)');
  });

  it("the preview's lines slot under RouteLayer's 'route-labels' (which must exist)", () => {
    expect(src('RouteLayer.tsx')).toContain("id: 'route-labels'");
    expect(src('lineEdit/LineEditPreviewLayer.tsx')).toContain("const ROUTE_LABELS_LAYER_ID = 'route-labels';");
  });
});
