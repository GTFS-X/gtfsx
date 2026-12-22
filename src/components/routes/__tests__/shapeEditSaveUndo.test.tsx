// @vitest-environment jsdom
// Route › Shapes › Edit Shape runs the vertex editor inside a line-edit
// session (tool 'vertices'): drags, inserts, deletes and Redraw segment edit
// the session DRAFT, never the feed. Save / Done commits it as ONE undo step;
// Cancel drops it with the feed byte-identical and no history entry; ⌘Z while
// editing steps the draft and the draw buffer follows.
//
// (Before: every drag was committed to the feed as it happened and Cancel
// wrote the original back — two writes and an undo entry for "nothing".)
//
// Rendered end to end: RouteShapesTab drives the edit session (Edit Shape,
// Save, Cancel) and MapView owns the draw buffer and the save/discard path. Only the
// map canvas and the mapbox-gl-draw control are faked: the draw stub keeps
// the feature MapView loads into it and reports it back on getAll(), as the
// real control does.
import '../../../test-utils/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { resetStore, store } from '../../../test-utils/store';
import { historyDepths, undo, resetHistory } from '../../../store/history';
import { DATA_KEYS } from '../../../store/persistedKeys';
import { undoLineEditStep } from '../../../services/lineEdit';
import type { Route, Shape, ShapePoint, Trip } from '../../../types/gtfs';

type Feature = GeoJSON.Feature<GeoJSON.LineString>;
const draw = vi.hoisted(() => ({
  features: [] as unknown[],
  onUpdate: null as null | ((e: { features: unknown[] }) => void),
}));

vi.mock('react-map-gl/mapbox', async () => {
  const { Children, isValidElement, createElement, Fragment } = await import('react');
  const { DrawControl } = await import('../../map/DrawControl');
  return {
    // Render only the (faked) draw control out of the map's children.
    default: (props: { children?: ReactNode }) =>
      createElement(Fragment, null, ...Children.toArray(props.children).filter(
        (c) => isValidElement(c) && c.type === DrawControl,
      )),
    NavigationControl: () => null,
  };
});
vi.mock('../../map/DrawControl', () => ({
  DrawControl: (props: {
    drawRef?: { current: unknown };
    onUpdate?: (e: { features: unknown[] }) => void;
  }) => {
    draw.onUpdate = props.onUpdate ?? null;
    if (props.drawRef) {
      props.drawRef.current = {
        add: (f: Feature) => { draw.features = [{ ...f, id: 'f1' }]; return ['f1']; },
        getAll: () => ({ type: 'FeatureCollection', features: draw.features }),
        deleteAll: () => { draw.features = []; },
        changeMode: () => {},
        trash: () => {},
      };
    }
    return null;
  },
}));

import { RouteShapesTab } from '../RouteShapesTab';
import { MapView } from '../../map/MapView';

const ORIGINAL: ShapePoint[] = Array.from({ length: 9 }, (_, i) => ({
  shape_pt_lat: 45 + i * 0.001,
  shape_pt_lon: -111 + (i % 2) * 0.00001,
  shape_pt_sequence: i,
  shape_dist_traveled: i * 111,
}));

const points = () => store().shapes.find((s) => s.shape_id === 'SH')!.points;
const coords = (pts: ShapePoint[]) => pts.map((p) => [p.shape_pt_lon, p.shape_pt_lat]);
const feedBytes = () => {
  const st = store() as unknown as Record<string, unknown>;
  return JSON.stringify(DATA_KEYS.map((k) => [k, st[k]]));
};
const bufferCoords = () => (draw.features[0] as Feature).geometry.coordinates;

beforeEach(() => {
  draw.features = [];
  resetStore({
    routes: [{ route_id: 'R', route_short_name: '1', route_long_name: 'One', route_type: 3, route_color: '336699' } as Route],
    shapes: [{ shape_id: 'SH', points: ORIGINAL } as Shape],
    trips: [{ trip_id: 'T1', route_id: 'R', service_id: 'WK', direction_id: 0, shape_id: 'SH' } as Trip],
    selectedRouteId: 'R',
    editingRouteId: 'R',
  });
});
afterEach(() => { vi.useRealTimers(); });

// MapView has its own Cancel/Done banner while editing; drive the tab's buttons.
const tab = () => within(screen.getByRole('region', { name: 'shapes tab' }));

function renderEditor() {
  render(<><MapView /><section aria-label="shapes tab"><RouteShapesTab /></section></>);
}

/** The draw control reports a drag of vertex i by dLon. */
function drag(i: number, dLon: number) {
  const moved = coords(ORIGINAL).map((c, k) => (k === i ? [c[0] + dLon, c[1]] : c));
  draw.features = [{ ...(draw.features[0] as Feature), geometry: { type: 'LineString', coordinates: moved } }];
  act(() => draw.onUpdate!({ features: draw.features }));
  return moved;
}

describe('Route › Shapes vertex editor works in a line-edit draft', () => {
  it('Edit Shape opens a vertices session on the shape and loads it into the draw buffer', async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    expect(store().mapMode).toBe('edit_shape');
    expect(store().lineEdit?.tool).toBe('vertices');
    expect(store().lineEdit?.target.shapeId).toBe('SH');
    expect(bufferCoords()).toEqual(coords(ORIGINAL));
    expect(screen.getByTestId('line-edit-title')).toHaveTextContent('Edit shape: 1 ·');
  });

  it('a drag changes only the draft; Save is ONE undo step; undo restores the original', async () => {
    const user = userEvent.setup();
    renderEditor();
    const before = feedBytes();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    drag(4, 0.0005);
    expect(feedBytes()).toBe(before); // previewing never writes
    expect(historyDepths().undo).toBe(0);
    expect(store().lineEdit?.draft?.[4].shape_pt_lon).toBeCloseTo(ORIGINAL[4].shape_pt_lon + 0.0005, 9);

    await user.click(tab().getByRole('button', { name: 'Save' }));
    expect(store().mapMode).toBe('select');
    expect(store().lineEdit).toBeNull();
    expect(points()[4].shape_pt_lon).toBeCloseTo(ORIGINAL[4].shape_pt_lon + 0.0005, 9);
    expect(historyDepths().undo).toBe(1);

    act(() => { undo(); });
    expect(feedBytes()).toBe(before);
  });

  it('acceptance: move a vertex, undo, cancel — the feed is unchanged and nothing entered history', async () => {
    const user = userEvent.setup();
    renderEditor();
    const before = feedBytes();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    drag(2, 0.001);
    act(() => { undoLineEditStep(); }); // ⌘Z while editing steps the draft
    expect(store().lineEdit?.draft).toBeNull();
    expect(bufferCoords()).toEqual(coords(ORIGINAL)); // the draw buffer follows
    drag(6, -0.001);

    await user.click(tab().getByRole('button', { name: 'Cancel' }));
    expect(store().mapMode).toBe('select');
    expect(store().editingShapeId).toBeNull();
    expect(feedBytes()).toBe(before);
    expect(historyDepths().undo).toBe(0);
  });

  it('the map banner Cancel also discards; Done with no edit closes without a history entry', async () => {
    const user = userEvent.setup();
    renderEditor();
    const before = feedBytes();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    drag(3, 0.001);
    const banner = within(screen.getByTestId('line-edit-banner'));
    await user.click(banner.getByRole('button', { name: 'Cancel' }));
    expect(feedBytes()).toBe(before);

    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    await user.click(within(screen.getByTestId('line-edit-banner')).getByRole('button', { name: 'Done' }));
    expect(store().mapMode).toBe('select');
    expect(feedBytes()).toBe(before);
    expect(historyDepths().undo).toBe(0);
  });

  it('Save still commits a buffer edit the session never saw', async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    // An edit with no draw.update: Save must pick it up from the buffer.
    const moved = coords(ORIGINAL).map((c, i) => (i === 0 ? [c[0], c[1] - 0.001] : c));
    draw.features = [{ ...(draw.features[0] as Feature), geometry: { type: 'LineString', coordinates: moved } }];
    await user.click(tab().getByRole('button', { name: 'Save' }));
    expect(points()[0].shape_pt_lat).toBeCloseTo(ORIGINAL[0].shape_pt_lat - 0.001, 9);
    act(() => { undo(); });
    expect(points()).toEqual(ORIGINAL);
  });

  it('stop distances: untouched while dragging, re-measured on Save, exactly the feed values after Cancel', async () => {
    const original = [0, 333.3, 888.8];
    act(() => {
      store().setStops([
        { stop_id: 'a', stop_name: 'a', stop_lat: ORIGINAL[0].shape_pt_lat, stop_lon: ORIGINAL[0].shape_pt_lon },
        { stop_id: 'b', stop_name: 'b', stop_lat: ORIGINAL[3].shape_pt_lat, stop_lon: ORIGINAL[3].shape_pt_lon },
        { stop_id: 'c', stop_name: 'c', stop_lat: ORIGINAL[8].shape_pt_lat, stop_lon: ORIGINAL[8].shape_pt_lon },
      ] as never);
      store().setStopTimes(['a', 'b', 'c'].map((id, i) => ({
        trip_id: 'T1', stop_id: id, stop_sequence: i + 1, arrival_time: '', departure_time: '', shape_dist_traveled: original[i],
      })) as never);
    });
    resetHistory();
    const dists = () => store().stopTimes.map((r) => r.shape_dist_traveled);
    const user = userEvent.setup();
    renderEditor();

    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    const dragged = coords(ORIGINAL).map((c, i) => (i === 0 ? [c[0], c[1] - 0.002] : c));
    draw.features = [{ ...(draw.features[0] as Feature), geometry: { type: 'LineString', coordinates: dragged } }];
    act(() => draw.onUpdate!({ features: draw.features }));
    expect(dists()).toEqual(original);
    await user.click(tab().getByRole('button', { name: 'Cancel' }));
    expect(dists()).toEqual(original);
    expect(points()).toEqual(ORIGINAL);

    // Same drag, then Save: the first vertex moved 0.002° south, so every stop
    // distance grows by ~222 m.
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    draw.features = [{ ...(draw.features[0] as Feature), geometry: { type: 'LineString', coordinates: dragged } }];
    act(() => draw.onUpdate!({ features: draw.features }));
    await user.click(tab().getByRole('button', { name: 'Save' }));
    expect(dists()[0]!).toBeGreaterThan(200);
    expect(historyDepths().undo).toBe(1);
    act(() => { undo(); });
    expect(dists()).toEqual(original);
  });

  it('"Simplify First" on a dense shape opens the Simplify tool instead of committing anything', async () => {
    const dense: ShapePoint[] = Array.from({ length: 120 }, (_, i) => ({
      shape_pt_lat: 45 + i * 0.0001, shape_pt_lon: -111 + (i % 2) * 0.000001, shape_pt_sequence: i, shape_dist_traveled: i * 11,
    }));
    act(() => { store().setShapes([{ shape_id: 'SH', points: dense } as Shape]); });
    resetHistory();
    const before = feedBytes();
    const user = userEvent.setup();
    renderEditor();
    await user.click(tab().getByRole('button', { name: 'Edit Shape' }));
    await user.click(tab().getByRole('button', { name: 'Simplify First' }));
    expect(store().lineEdit?.tool).toBe('simplify');
    expect(store().lineEdit!.draft!.length).toBeLessThan(dense.length);
    expect(feedBytes()).toBe(before);
  });
});
