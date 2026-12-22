// @vitest-environment jsdom
// Phase 2 line-edit tools on the shared session layer: Extend, Reverse,
// Simplify (one shape) and Split, Duplicate, Join (several shapes). Every
// tool gets the same feed-protection contract as Trim (lineEditMode.test):
//   - enter → preview → step back → cancel leaves the feed byte-identical
//     and the undo stack untouched
//   - Done applies EXACTLY what the preview drew, as ONE undo step
//   - undo restores the feed byte-identically
//   - unrelated shapes (and everything else) are untouched
// plus each tool's own behaviour, the trip handling of Split / Join, and an
// export → re-import round trip of the real fixture feed after a split and
// a join.
import '../../../test-utils/dom';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import JSZip from 'jszip';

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
import type {
  CombineParams,
  DuplicateParams,
  ExtendParams,
  LineEditTool,
  SplitParams,
} from '../../../types/lineEdit';
import {
  addCombinePart,
  buildLineEditPreview,
  cancelLineEdit,
  commitLineEdit,
  lineEditBlocker,
  lineEditMapClick,
  redoLineEditStep,
  setCombineGapMode,
  setLineEditParams,
  startLineEdit,
  undoLineEditStep,
  updateExtend,
} from '../../../services/lineEdit';
import { exportGtfsZip } from '../../../services/gtfsExport';
import { importGtfsZip } from '../../../services/gtfsParse';
import { loadImportIntoStore } from '../../../services/gtfsImport';
import { runValidation } from '../../../services/validation';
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

/** The preview's result lines: 'draft' → the target, 'created' → by label. */
function previewLines() {
  const f = buildLineEditPreview(session()).features;
  const draft = f.find((x) => x.properties?.role === 'draft');
  const created = f.filter((x) => x.properties?.role === 'created');
  return {
    draft: draft ? (draft.geometry as GeoJSON.LineString).coordinates : null,
    created: created.map((x) => (x.geometry as GeoJSON.LineString).coordinates),
  };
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
      const createdIds = session().created.map((c) => c.shapeId);
      const removedIds = session().removed;

      expect(commitLineEdit().ok).toBe(true);
      expect(store().lineEdit).toBeNull();
      expect(historyDepths().undo).toBe(undoDepth + 1);
      if (preview.draft) expect(coords(shapeById('SH')!.points)).toEqual(preview.draft);
      else expect(shapeById('SH')!.points).toBe(pts); // target untouched (Duplicate)
      createdIds.forEach((id, i) => expect(coords(shapeById(id)!.points)).toEqual(preview.created[i]));
      for (const id of removedIds) expect(shapeById(id)).toBeUndefined();
      // Unrelated: the other route's shape + trip, untouched by reference.
      expect(shapeById('OTHER')).toBe(other);
      expect(store().trips.find((t) => t.trip_id === 'TO')).toEqual({ trip_id: 'TO', route_id: 'R2', service_id: 'WK', direction_id: 0, shape_id: 'OTHER' });
      // Every resulting shape is sequenced 0..n-1 with non-decreasing distances.
      for (const id of ['SH', ...createdIds]) {
        const p = shapeById(id)!.points;
        expect(p.map((x) => x.shape_pt_sequence)).toEqual(p.map((_, i) => i));
        for (let i = 1; i < p.length; i++) expect(p[i].shape_dist_traveled).toBeGreaterThanOrEqual(p[i - 1].shape_dist_traveled);
      }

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

// ── Split ────────────────────────────────────────────────────────────────────

feedProtectionContract('split', () => { lineEditMapClick(-111, 45.025); });

describe('Split', () => {
  beforeEach(seed);

  it('a click between vertices inserts the cut point; previews two ordered parts', () => {
    startLineEdit('split', 'SH');
    expect(lineEditBlocker(session(), store().shapes)).toBe('Nothing to apply yet.');
    lineEditMapClick(-110.9999, 45.025);
    const s = session();
    expect(coords(s.draft!)).toEqual([...coords(pts.slice(0, 3)), [-111, 45.025]]);
    expect(coords(s.created[0].points)).toEqual([[-111, 45.025], ...coords(pts.slice(3))]);
    expect(s.created[0].label).toBe('Part 2');
    const labels = buildLineEditPreview(s).features.filter((f) => f.properties?.role === 'label').map((f) => f.properties?.label);
    expect(labels).toEqual(['Part 1', 'Part 2']);
  });

  it('a click on an end vertex is not a split', () => {
    startLineEdit('split', 'SH');
    lineEditMapClick(-111, 45);
    expect(session().draft).toBeNull();
    expect(session().created).toHaveLength(0);
  });

  it('trips and stops stay on the part that keeps the shape id — never re-pointed — and dropped distances are reported', () => {
    startLineEdit('split', 'SH');
    lineEditMapClick(-111, 45.02); // on vertex 2: stops s0, s2 on part 1; s4 on part 2
    const s = session();
    const newId = (s.params as SplitParams).newShapeId;
    const r = commitLineEdit();
    expect(r.ok).toBe(true);
    // Nothing re-pointed: the trip and route stops still reference SH.
    expect(store().trips.find((t) => t.trip_id === 'T1')!.shape_id).toBe('SH');
    expect(store().routeStops.every((rs) => rs.shape_id === 'SH')).toBe(true);
    expect(store().trips.some((t) => t.shape_id === newId)).toBe(false);
    // The new part is listed with the route via _route_id and named.
    expect(shapeById(newId)).toMatchObject({ _route_id: 'R', _name: 'Outbound (part 2)' });
    // Reported: what stayed where, and the trip whose last stop fell off.
    expect(r.ok && r.notices?.join(' ')).toMatch(/Part 1 keeps the shape id, so its 1 trip and 3 route stops stay on it/);
    const t1 = store().stopTimes.filter((x) => x.trip_id === 'T1');
    // s4 now lies ~2 km beyond Part 1's end: T1's stop distances can't be
    // measured on it, so they are cleared (not left stale) and reported.
    expect(t1.every((x) => x.shape_dist_traveled === undefined)).toBe(true);
    expect(r.ok && r.notices?.join(' ')).toMatch(/Couldn't place the stops of 1 trip/);
  });

  it('"Part 2" keeps the id: the original id gets the second part, the new shape the first', async () => {
    const user = userEvent.setup();
    startLineEdit('split', 'SH');
    render(<DrawingIndicator />);
    lineEditMapClick(-111, 45.02);
    await user.click(await screen.findByRole('radio', { name: 'Part 2' }));
    const newId = (session().params as SplitParams).newShapeId;
    expect(screen.getByTestId('line-edit-impact')).toHaveTextContent(/Part 2 keeps the shape id/);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(coords(shapeById('SH')!.points)).toEqual(coords(pts.slice(2)));
    expect(coords(shapeById(newId)!.points)).toEqual(coords(pts.slice(0, 3)));
    expect(shapeById(newId)!._name).toBe('Outbound (part 1)');
  });
});

// ── Duplicate ────────────────────────────────────────────────────────────────

feedProtectionContract('duplicate', () => setLineEditParams<'duplicate'>({ ...(session().params as DuplicateParams), reverse: true }));

describe('Duplicate', () => {
  beforeEach(seed);

  it('adds an independent copy (+ placeholder trip + stops, as the old button did); the source is untouched', () => {
    startLineEdit('duplicate', 'SH', { routeId: 'R' });
    const p = session().params as DuplicateParams;
    expect(session().draft).toBeNull();
    commitLineEdit();
    expect(shapeById('SH')!.points).toBe(pts); // source preserved, by reference
    const copy = shapeById(p.newShapeId)!;
    expect(coords(copy.points)).toEqual(coords(pts));
    expect(copy._name).toBe('Outbound (copy)');
    expect(copy._route_id).toBeUndefined(); // linked by its trip
    expect(store().trips.find((t) => t.trip_id === p.newTripId)).toMatchObject({ shape_id: p.newShapeId, trip_headsign: 'North (copy)', direction_id: 1 });
    expect(store().routeStops.filter((rs) => rs.shape_id === p.newShapeId)).toHaveLength(3);
    // Independent: editing the copy leaves the source alone.
    store().updateShapePoints(p.newShapeId, copy.points.slice(0, 2));
    expect(shapeById('SH')!.points).toBe(pts);
  });

  it('reverse flips the copy and its copied stop order', () => {
    startLineEdit('duplicate', 'SH', { routeId: 'R' });
    setLineEditParams<'duplicate'>({ ...(session().params as DuplicateParams), reverse: true });
    const p = session().params as DuplicateParams;
    commitLineEdit();
    expect(coords(shapeById(p.newShapeId)!.points)).toEqual(coords(pts).reverse());
    const copied = store().routeStops.filter((rs) => rs.shape_id === p.newShapeId).sort((a, b) => a.stop_sequence - b.stop_sequence);
    expect(copied.map((rs) => rs.stop_id)).toEqual(['s4', 's2', 's0']);
  });
});

// ── Join / combine ───────────────────────────────────────────────────────────

feedProtectionContract('combine', () => { lineEditMapClick(-111, 45.05); });

describe('Join', () => {
  beforeEach(seed);

  it('touching lines join end to start with the shared point once', () => {
    startLineEdit('combine', 'SH');
    expect(lineEditBlocker(session(), store().shapes)).toBe('Pick at least one more line to join.');
    lineEditMapClick(-111, 45.05); // on J
    expect(coords(session().draft!)).toEqual([...coords(pts), ...coords(J.slice(1))]);
  });

  it('a line is auto-oriented to the smallest gap, and can be flipped / reordered', () => {
    startLineEdit('combine', 'SH');
    // J reversed: its END touches SH's end, so it is added flipped.
    const reversedJ: Shape = { shape_id: 'JR', points: J.slice().reverse() } as Shape;
    setLineEditParams<'combine'>(addCombinePart(session().params as CombineParams, reversedJ, { trips: [], routeStops: [] }));
    const p = session().params as CombineParams;
    expect(p.parts.map((x) => [x.shapeId, x.flip])).toEqual([['SH', false], ['JR', true]]);
    expect(coords(session().draft!)).toEqual([...coords(pts), ...coords(J.slice(1))]);
  });

  it('a gap must be bridged explicitly: blocked until chosen; straight vs snapped connectors', async () => {
    const before = feedBytes();
    startLineEdit('combine', 'SH');
    lineEditMapClick(-110.995, 45.05); // on G
    expect(lineEditBlocker(session(), store().shapes)).toMatch(/don't meet \(1 gap\)/);
    expect(commitLineEdit().ok).toBe(false);
    // The intended connector is previewed before a choice is made.
    expect(buildLineEditPreview(session()).features.some((f) => f.properties?.role === 'connector')).toBe(true);

    setLineEditParams<'combine'>(setCombineGapMode(session().params as CombineParams, 'straight'));
    expect(lineEditBlocker(session(), store().shapes)).toBeNull();
    expect(coords(session().draft!)).toEqual([...coords(pts), ...coords(G)]);

    setLineEditParams<'combine'>(setCombineGapMode(session().params as CombineParams, 'snap'));
    expect(lineEditBlocker(session(), store().shapes)).toMatch(/Snapping/);
    await vi.waitFor(() => expect((session().params as CombineParams).snapState).toBe('ok'));
    const draft = coords(session().draft!);
    expect(draft).toHaveLength(pts.length + 1 + G.length); // + the routed midpoint
    expect(feedBytes()).toBe(before);
    const preview = previewLines().draft;
    commitLineEdit();
    expect(coords(shapeById('SH')!.points)).toEqual(preview);
  });

  it('keeps the other lines by default; deletes only unreferenced ones on request; never re-points trips', async () => {
    const user = userEvent.setup();
    startLineEdit('combine', 'SH');
    render(<DrawingIndicator />);
    act(() => { lineEditMapClick(-111, 45.05); }); // J: unreferenced (draft _route_id only)
    // Add OTHER (used by trip TO) from the map too.
    act(() => { lineEditMapClick(-112, 45.02); });
    expect((session().params as CombineParams).parts.map((x) => x.shapeId)).toContain('OTHER');
    await user.click(screen.getByRole('checkbox', { name: /Delete the joined line nothing else uses/ }));
    expect(session().removed).toEqual(['J']);
    expect(screen.getByTestId('line-edit-impact')).toHaveTextContent(/Keeps the other 1 line unchanged \(1 still used/);
    // OTHER has a gap → bridge straight.
    await user.click(screen.getByRole('radio', { name: 'Straight connector' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(shapeById('J')).toBeUndefined();
    expect(shapeById('OTHER')).toBe(other);
    expect(store().trips.find((t) => t.trip_id === 'TO')!.shape_id).toBe('OTHER');
    expect(store().trips.find((t) => t.trip_id === 'T1')!.shape_id).toBe('SH');
  });

  it('refuses to commit if a joined line changed underneath the session', () => {
    startLineEdit('combine', 'SH');
    lineEditMapClick(-111, 45.05);
    store().updateShapePoints('J', J.slice(0, 2));
    const r = commitLineEdit();
    expect(r.ok).toBe(false);
    expect(coords(shapeById('SH')!.points)).toEqual(coords(pts));
  });
});

// ── Routes › Shapes entry points ─────────────────────────────────────────────

describe('Routes › Shapes line tools row', () => {
  beforeEach(seed);

  it.each([
    ['Extend', 'extend'], ['Trim', 'trim'], ['Split', 'split'], ['Join', 'combine'],
    ['Reverse', 'reverse'], ['Simplify', 'simplify'], ['Duplicate', 'duplicate'],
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

// ── Export round trip on the fixture feed ────────────────────────────────────

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/sample-gtfs-feed');

async function loadFixture() {
  const zip = new JSZip();
  for (const f of readdirSync(FIXTURE).filter((x) => x.endsWith('.txt'))) zip.file(f, readFileSync(join(FIXTURE, f)));
  const data = await importGtfsZip((await zip.generateAsync({ type: 'uint8array' })) as unknown as File);
  resetStore();
  loadImportIntoStore(data);
}

async function roundTrip() {
  const bytes = new Uint8Array(await (await exportGtfsZip()).arrayBuffer());
  const data = await importGtfsZip(bytes as unknown as File);
  return data;
}

const errorsOf = () => new Set(runValidation(store()).filter((m) => m.severity === 'error').map((m) => m.message));
const strip = (rows: unknown[]) => JSON.stringify(rows);

describe('export round trip after split and join (fixture feed)', () => {
  const A = 'a-downtown-all-day-s0';
  const B = 'a-outbound-all-day-s0';

  it('split: save/export gives a valid feed; reopening keeps both parts and every unrelated row', async () => {
    await loadFixture();
    const errorsBefore = errorsOf();
    const original = store();
    const aPts = shapeById(A)!.points;
    const mid = aPts[Math.floor(aPts.length / 2)];
    expect(startLineEdit('split', A)).toBe(true);
    lineEditMapClick(mid.shape_pt_lon, mid.shape_pt_lat);
    const newId = (session().params as SplitParams).newShapeId;
    const [part1, part2] = [session().draft!, session().created[0].points];
    expect(commitLineEdit().ok).toBe(true);

    const back = await roundTrip();
    const shapeOf = (id: string) => back.shapes.find((s) => s.shape_id === id)!;
    expect(coords(shapeOf(A).points)).toEqual(coords(part1));
    expect(coords(shapeOf(newId).points)).toEqual(coords(part2));
    expect(coords(shapeOf(B).points)).toEqual(coords(original.shapes.find((s) => s.shape_id === B)!.points));
    // Unrelated tables survive unchanged; no trip was re-pointed or dropped.
    expect(strip(back.trips.map((t) => [t.trip_id, t.shape_id]))).toBe(strip(original.trips.map((t) => [t.trip_id, t.shape_id])));
    expect(back.stops).toHaveLength(original.stops.length);
    expect(back.stopTimes).toHaveLength(original.stopTimes.length);
    expect(back.routes.map((r) => r.route_id)).toEqual(original.routes.map((r) => r.route_id));

    // Reopened feed: no NEW validation errors.
    loadImportIntoStore(back);
    for (const e of errorsOf()) expect(errorsBefore).toContain(e);
  });

  it('join: the joined line re-exports and re-imports; the other shape and its trip are intact', async () => {
    await loadFixture();
    const errorsBefore = errorsOf();
    const original = store();
    // Split A, then join the two parts back together — touching ends, no gap.
    startLineEdit('split', A);
    const aPts = shapeById(A)!.points;
    lineEditMapClick(aPts[100].shape_pt_lon, aPts[100].shape_pt_lat);
    const newId = (session().params as SplitParams).newShapeId;
    commitLineEdit();
    startLineEdit('combine', A);
    setLineEditParams<'combine'>(addCombinePart(session().params as CombineParams, shapeById(newId)!, store()));
    setLineEditParams<'combine'>({ ...(session().params as CombineParams), removeJoined: true });
    const joined = session().draft!;
    expect(session().removed).toEqual([newId]);
    expect(commitLineEdit().ok).toBe(true);
    expect(coords(joined)).toEqual(coords(aPts));

    const back = await roundTrip();
    expect(back.shapes.map((s) => s.shape_id).sort()).toEqual([A, B].sort());
    expect(coords(back.shapes.find((s) => s.shape_id === A)!.points)).toEqual(coords(aPts));
    expect(coords(back.shapes.find((s) => s.shape_id === B)!.points)).toEqual(coords(original.shapes.find((s) => s.shape_id === B)!.points));
    expect(strip(back.trips)).toBe(strip(original.trips));
    loadImportIntoStore(back);
    for (const e of errorsOf()) expect(errorsBefore).toContain(e);
  });
});
