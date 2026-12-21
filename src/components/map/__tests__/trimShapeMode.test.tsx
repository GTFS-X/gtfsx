// @vitest-environment jsdom
// Trim-shape mode: Esc and a visible Cancel exit it without changing the shape,
// and the banner names the shape being cut. (Bug: trim mode had no Esc branch,
// no exit button, and a generic "Trimming Shape" banner — the only way out was
// to click the map, which applied a trim.)
import '../../../test-utils/dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetStore, store } from '../../../test-utils/store';
import type { Route, Shape, Trip } from '../../../types/gtfs';
import { DrawingIndicator } from '../DrawingIndicator';
import { RouteShapesTab } from '../../routes/RouteShapesTab';

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(join(here, '..', f), 'utf8');

const shape: Shape = {
  shape_id: 'SH',
  _name: 'Outbound loop',
  points: [
    { shape_pt_lat: 45, shape_pt_lon: -111, shape_pt_sequence: 0 },
    { shape_pt_lat: 45.05, shape_pt_lon: -111, shape_pt_sequence: 1 },
    { shape_pt_lat: 45.1, shape_pt_lon: -111, shape_pt_sequence: 2 },
  ],
} as Shape;

function seed() {
  resetStore({
    routes: [{ route_id: 'R', route_short_name: '10', route_long_name: 'Ten', route_type: 3 } as Route],
    shapes: [shape],
    trips: [{ trip_id: 'T1', route_id: 'R', service_id: 'WK', direction_id: 0, shape_id: 'SH' } as Trip],
    sidebarSection: 'routes',
    routeDetailTab: 'shapes',
    editingRouteId: 'R',
    selectedRouteId: 'R',
  });
}

describe('trim_shape store lifecycle', () => {
  beforeEach(seed);

  it('startTrimShape arms the mode with its target', () => {
    store().startTrimShape('SH', 'end');
    expect(store().mapMode).toBe('trim_shape');
    expect(store().trimTarget).toEqual({ shapeId: 'SH', side: 'end' });
  });

  it('leaving the mode by any path clears the target', () => {
    store().startTrimShape('SH', 'start');
    store().setMapMode('select');
    expect(store().trimTarget).toBeNull();

    store().startTrimShape('SH', 'start');
    store().setRouteDetailTab('details');
    expect(store().mapMode).toBe('select');
    expect(store().trimTarget).toBeNull();

    store().setRouteDetailTab('shapes');
    store().startTrimShape('SH', 'start');
    store().setSidebarSection('agency');
    expect(store().mapMode).toBe('select');
    expect(store().trimTarget).toBeNull();
  });
});

describe('trim_shape banner', () => {
  beforeEach(seed);

  it('names the route and shape, hints Esc, and Cancel exits with the shape untouched', async () => {
    const user = userEvent.setup();
    store().startTrimShape('SH', 'end');
    render(<DrawingIndicator />);

    const banner = screen.getByTestId('trim-shape-banner');
    expect(banner).toHaveTextContent('Trimming 10 · Outbound loop');
    expect(banner).toHaveTextContent(/where its end should be cut/);
    expect(banner).toHaveTextContent(/Esc to cancel/);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store().mapMode).toBe('select');
    expect(store().trimTarget).toBeNull();
    expect(store().shapes[0].points).toHaveLength(3);
    expect(screen.queryByTestId('trim-shape-banner')).not.toBeInTheDocument();
  });
});

describe('Routes › Shapes Trim flow', () => {
  beforeEach(seed);

  it('Trim → Trim from start arms the target; the row shows a Cancel that exits', async () => {
    const user = userEvent.setup();
    render(<RouteShapesTab />);

    await user.click(screen.getByRole('button', { name: 'Trim' }));
    await user.click(screen.getByRole('button', { name: 'Trim from start' }));
    expect(store().mapMode).toBe('trim_shape');
    expect(store().trimTarget).toEqual({ shapeId: 'SH', side: 'start' });

    const note = screen.getByTestId('trim-active-note');
    expect(note).toHaveTextContent(/Trimming from start/);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(store().mapMode).toBe('select');
    expect(store().trimTarget).toBeNull();
    expect(screen.queryByTestId('trim-active-note')).not.toBeInTheDocument();
  });
});

describe('MapView wiring (source contracts — MapView needs a live Mapbox map)', () => {
  it('the Esc handler has a trim_shape branch that exits to select', () => {
    expect(src('MapView.tsx')).toMatch(
      /if \(currentMode === 'trim_shape'\) \{[\s\S]{0,400}?setMapMode\('select'\)/,
    );
  });

  it('the click handler reads the store trim target, not window globals', () => {
    const text = src('MapView.tsx');
    expect(text).toContain('currentState.trimTarget');
    expect(text).not.toContain('__trimShapeId');
  });

  it('RouteLayer spotlights the trim target', () => {
    const text = src('RouteLayer.tsx');
    expect(text).toContain("id: 'route-trim-casing'");
    expect(text).toMatch(/'line-opacity': \['case',\s*\['get', 'isTrimTarget'\], 1,/);
  });
});
