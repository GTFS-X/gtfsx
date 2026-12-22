// @vitest-environment jsdom
// Phase 2 line-edit tools on the shared session layer: Extend, Reverse,
// Simplify. Every
// tool gets the same feed-protection contract as Trim (lineEditMode.test):
//   - enter → preview → step back → cancel leaves the feed byte-identical
//     and the undo stack untouched
//   - Done applies EXACTLY what the preview drew, as ONE undo step
//   - undo restores the feed byte-identically
//   - unrelated shapes (and everything else) are untouched
// plus each tool's own behaviour.
import '../../../test-utils/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Road routing is network-only; route every request as a dog-leg via a
// fixed midpoint so a snapped result is recognisable.
const routing = vi.hoisted(() => ({ fail: false, calls: 0 }));
vi.mock('../../../services/routeGeometry', () => ({
  routeThroughStops: async (pts: [number, number][]) => {
    routing.calls += 1;
    if (routing.fail) return { status: 'failed', coords: pts };
    const a = pts[0];
    const b = pts[pts.length - 1];
    return { status: 'routed', coords: [a, [a[0] + 0.0005, (a[1] + b[1]) / 2], ...pts.slice(1)] };
  },
}));

import { resetStore, store } from '../../../test-utils/store';
import { DATA_KEYS } from '../../../store/persistedKeys';
import { historyDepths, undo, redo } from '../../../store/history';
import type { Route, RouteStop, Shape, ShapePoint, Stop, StopTime, Trip } from '../../../types/gtfs';
import type { ExtendParams, LineEditTool } from '../../../types/lineEdit';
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
  updateExtend,
} from '../../../services/lineEdit';
import { DrawingIndicator } from '../DrawingIndicator';
import { RouteShapesTab } from '../../routes/RouteShapesTab';


// Five vertices due north along lon -111, ~1.1 km apart.
const line = (lon: number, lat0: number, n = 5, step = 0.01): ShapePoint[] =>
  Array.from({ length: n }, (_, i) => ({
    shape_pt_lat: lat0 + i * step,
    shape_pt_lon: lon,
    shape_pt_sequence: i,
    shape_dist_traveled: i * 1112,
  }));
const pts = line(-111, 45);
// J starts exactly where SH ends (touching); G starts 0.005° (~390 m) east.
const J = line(-111, 45.04, 3);
const G = line(-110.995, 45.04, 3);

const shape: Shape = { shape_id: 'SH', _name: 'Outbound', points: pts } as Shape;
const other: Shape = { shape_id: 'OTHER', points: line(-112, 45) } as Shape;
const joinTouching: Shape = { shape_id: 'J', _route_id: 'R', points: J } as Shape;
const joinGap: Shape = { shape_id: 'G', _route_id: 'R', points: G } as Shape;

const stops: Stop[] = [0, 2, 4].map((i) => ({
  stop_id: `s${i}`, stop_name: `Stop ${i}`, stop_lat: pts[i].shape_pt_lat, stop_lon: pts[i].shape_pt_lon,
} as Stop));
const stopTimes: StopTime[] = [0, 2, 4].map((i, k) => ({
  trip_id: 'T1', stop_id: `s${i}`, stop_sequence: k + 1, arrival_time: `08:0${k}:00`, departure_time: `08:0${k}:00`,
  shape_dist_traveled: i * 1112,
} as StopTime));
const routeStops: RouteStop[] = [0, 2, 4].map((i, k) => ({
  route_id: 'R', stop_id: `s${i}`, direction_id: 1, stop_sequence: k, shape_id: 'SH',
} as RouteStop));

function seed() {
  resetStore({
    routes: [{ route_id: 'R', route_short_name: '10', route_long_name: 'Ten', route_type: 3, route_color: '274BAC' } as Route],
    shapes: [shape, other, joinTouching, joinGap],
    trips: [
      { trip_id: 'T1', route_id: 'R', service_id: 'WK', direction_id: 1, shape_id: 'SH', trip_headsign: 'North' } as Trip,
      { trip_id: 'TO', route_id: 'R2', service_id: 'WK', direction_id: 0, shape_id: 'OTHER' } as Trip,
    ],
    stops,
    stopTimes,
    routeStops,
    sidebarSection: 'routes',
    routeDetailTab: 'shapes',
    editingRouteId: 'R',
    selectedRouteId: 'R',
  });
  routing.fail = false;
  routing.calls = 0;
}

/** Serialize every persisted feed key — the "feed bytes". */
const feedBytes = () => {
  const st = store() as unknown as Record<string, unknown>;
  return JSON.stringify(DATA_KEYS.map((k) => [k, st[k]]));
};
const coords = (p: ShapePoint[]) => p.map((x) => [x.shape_pt_lon, x.shape_pt_lat]);
const shapeById = (id: string) => store().shapes.find((s) => s.shape_id === id);
const session = () => store().lineEdit!;

/** The preview's result line ('draft' → the target). */
function previewLines() {
  const draft = buildLineEditPreview(session()).features.find((x) => x.properties?.role === 'draft');
  return { draft: draft ? (draft.geometry as GeoJSON.LineString).coordinates : null };
}

/** The shared contract, for a tool and a way of driving it to a result. */
function feedProtectionContract(tool: LineEditTool, drive: () => Promise<void> | void) {
  describe(`${tool}: feed protection`, () => {
    beforeEach(seed);

    it('enter → preview → step back / forward → cancel leaves the feed byte-identical', async () => {
      const before = feedBytes();
      const depths = historyDepths();
      expect(startLineEdit(tool, 'SH')).toBe(true);
      await drive();
      undoLineEditStep();
      redoLineEditStep();
      expect(feedBytes()).toBe(before);
      cancelLineEdit();
      expect(store().lineEdit).toBeNull();
      expect(store().mapMode).toBe('select');
      expect(feedBytes()).toBe(before);
      expect(historyDepths()).toEqual(depths);
    });

    it('Done applies exactly the preview as ONE undo step; undo restores; unrelated data untouched', async () => {
      const before = feedBytes();
      const undoDepth = historyDepths().undo;
      startLineEdit(tool, 'SH');
      await drive();
      expect(lineEditBlocker(session(), store().shapes)).toBeNull();
      const preview = previewLines();

      expect(commitLineEdit().ok).toBe(true);
      expect(store().lineEdit).toBeNull();
      expect(historyDepths().undo).toBe(undoDepth + 1);
      expect(coords(shapeById('SH')!.points)).toEqual(preview.draft);
      // Unrelated: the other route's shape + trip, untouched by reference.
      expect(shapeById('OTHER')).toBe(other);
      expect(store().trips.find((t) => t.trip_id === 'TO')).toEqual({ trip_id: 'TO', route_id: 'R2', service_id: 'WK', direction_id: 0, shape_id: 'OTHER' });
      // Every resulting shape is sequenced 0..n-1 with non-decreasing distances.
      const p = shapeById('SH')!.points;
      expect(p.map((x) => x.shape_pt_sequence)).toEqual(p.map((_, i) => i));
      for (let i = 1; i < p.length; i++) expect(p[i].shape_dist_traveled).toBeGreaterThanOrEqual(p[i - 1].shape_dist_traveled);

      undo();
      expect(feedBytes()).toBe(before);
      redo();
      undo();
      expect(feedBytes()).toBe(before);
    });
  });
}

// ── Extend ───────────────────────────────────────────────────────────────────

feedProtectionContract('extend', () => {
  lineEditMapClick(-111, 45.05);
  lineEditMapClick(-110.99, 45.06);
});

describe('Extend', () => {
  beforeEach(seed);

  it('appends straight segments at the End; the preview marks the added path and waypoints', () => {
    startLineEdit('extend', 'SH');
    expect(lineEditBlocker(session(), store().shapes)).toBe('Nothing to apply yet.');
    lineEditMapClick(-111, 45.05);
    lineEditMapClick(-110.99, 45.06);
    expect(coords(session().draft!)).toEqual([...coords(pts), [-111, 45.05], [-110.99, 45.06]]);
    const roles = buildLineEditPreview(session()).features.map((f) => f.properties?.role);
    expect(roles).toContain('added');
    expect(roles.filter((r) => r === 'vertex')).toHaveLength(2);
    undoLineEditStep(); // ⌘Z removes the last click
    expect(session().draft).toHaveLength(6);
  });

  it('clicking the other end first switches to extending from the Start (prepended, in line order)', () => {
    startLineEdit('extend', 'SH');
    lineEditMapClick(-111, 45); // the Start vertex
    expect((session().params as ExtendParams).end).toBe('start');
    lineEditMapClick(-111, 44.99);
    expect(coords(session().draft!)).toEqual([[-111, 44.99], ...coords(pts)]);
  });

  it('snap: Done is blocked while routing, then applies the routed path the preview shows', async () => {
    startLineEdit('extend', 'SH');
    setLineEditParams<'extend'>(updateExtend(session().params as ExtendParams, { snap: true }));
    lineEditMapClick(-111, 45.06);
    expect((session().params as ExtendParams).snapState).toBe('pending');
    expect(lineEditBlocker(session(), store().shapes)).toBe('Snapping to roads…');
    await vi.waitFor(() => expect((session().params as ExtendParams).snapState).toBe('ok'));
    expect(session().draft).toHaveLength(pts.length + 2); // dog-leg midpoint + the click
    const preview = previewLines().draft;
    commitLineEdit();
    expect(coords(shapeById('SH')!.points)).toEqual(preview);
  });

  it('snap failure blocks Done (never silently applies straight)', async () => {
    routing.fail = true;
    startLineEdit('extend', 'SH');
    setLineEditParams<'extend'>(updateExtend(session().params as ExtendParams, { snap: true }));
    lineEditMapClick(-111, 45.06);
    await vi.waitFor(() => expect((session().params as ExtendParams).snapState).toBe('failed'));
    expect(lineEditBlocker(session(), store().shapes)).toMatch(/Couldn't snap/);
    expect(commitLineEdit().ok).toBe(false);
  });
});

// ── Reverse ──────────────────────────────────────────────────────────────────

feedProtectionContract('reverse', () => {});

describe('Reverse', () => {
  beforeEach(seed);

  it('previews the reversed line with swapped Start / End and warns about trips on it', async () => {
    startLineEdit('reverse', 'SH');
    expect(coords(session().draft!)).toEqual(coords(pts).reverse());
    const ends = buildLineEditPreview(session()).features.filter((f) => f.properties?.role === 'endpoint');
    expect((ends[0].geometry as GeoJSON.Point).coordinates).toEqual([-111, 45.04]);
    expect(ends[0].properties?.label).toBe('Start');
    render(<DrawingIndicator />);
    expect(screen.getByTestId('line-edit-impact')).toHaveTextContent(/1 trip use this shape.*Duplicate with Reverse/);
  });
});

// ── Simplify ─────────────────────────────────────────────────────────────────

// A zig-zag Heavy reduces to its ends.
const zig = Array.from({ length: 9 }, (_, i) => ({
  shape_pt_lat: 45 + i * 0.001, shape_pt_lon: -111 + (i % 2) * 0.00006, shape_pt_sequence: i, shape_dist_traveled: i * 111,
}));

describe('Simplify', () => {
  beforeEach(() => {
    seed();
    store().setShapes([{ ...shape, points: zig }, other, joinTouching, joinGap]);
  });

  it('tolerance drives the preview; the banner shows before → after counts', async () => {
    const user = userEvent.setup();
    const before = feedBytes();
    startLineEdit('simplify', 'SH');
    render(<DrawingIndicator />);
    await user.click(screen.getByRole('radio', { name: 'Light' }));
    expect(session().draft).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Heavy' }));
    expect(session().draft).toHaveLength(2);
    expect(screen.getByTestId('simplify-counts')).toHaveTextContent('9 → 2 points');
    const roles = buildLineEditPreview(session()).features.map((f) => f.properties?.role);
    expect(roles[0]).toBe('original'); // the before-line under the after-line
    expect(feedBytes()).toBe(before);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(shapeById('SH')!.points).toHaveLength(2);
    undo();
    expect(feedBytes()).toBe(before);
  });
});

feedProtectionContract('simplify', () => setLineEditParams<'simplify'>({ toleranceM: 50 }));

// ── Routes › Shapes entry points ─────────────────────────────────────────────

describe('Routes › Shapes line tools row', () => {
  beforeEach(seed);

  it.each([
    ['Extend', 'extend'], ['Trim', 'trim'], ['Reverse', 'reverse'], ['Simplify', 'simplify'],
  ])('%s opens the %s tool on that shape, without touching the feed', async (label, tool) => {
    const user = userEvent.setup();
    const before = feedBytes();
    render(<RouteShapesTab />);
    const row = within(screen.getAllByTestId('line-tools')[0]);
    await user.click(row.getByRole('button', { name: label }));
    expect(store().lineEdit?.tool).toBe(tool);
    expect(store().lineEdit?.target).toMatchObject({ shapeId: 'SH', routeId: 'R' });
    expect(feedBytes()).toBe(before);
  });
});
