// @vitest-environment jsdom
// One-time on-open migration: a 715 flex-only route (exactly one zone, no
// regular trips) becomes route_type 3; every other route is left alone. One undo
// step, a persisted run-once marker, and an undo is never followed by a re-run.
import '../../test-utils/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { resetStore, store } from '../../test-utils/store';
import { canUndo, historyDepths, redo, undo } from '../../store/history';
import { applySnapshotToStore, buildSnapshot } from '../../db/serverPersistence';
import { loadImportIntoStore } from '../gtfsImport';
import type { Route, Trip } from '../../types/gtfs';
import type { FlexZone } from '../../store/flexSlice';
import {
  FLEX_ROUTE_TYPE_MIGRATION,
  FLEX_ROUTE_TYPE_MIGRATION_LABEL,
  flexRouteTypeMigrationCandidates,
  runFlexRouteTypeMigration,
  useFlexRouteTypeNotice,
} from '../flexRouteTypeMigration';
import { FlexRouteTypeNotice } from '../../components/flex/FlexRouteTypeNotice';

const route = (route_id: string, route_type: number): Route =>
  ({ route_id, route_short_name: '', route_long_name: route_id, route_type, route_color: '336699' }) as Route;
const zone = (id: string, routeId: string): FlexZone =>
  ({ id, name: id, bufferMiles: 0, routeId }) as unknown as FlexZone;
const trip = (route_id: string): Trip =>
  ({ trip_id: `t-${route_id}`, route_id, service_id: 'wk' }) as Trip;

// Node's own (non-functional) localStorage shadows jsdom's, so stub a working
// one, as the other localStorage tests do.
function stubLocalStorage() {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  });
}

const typeOf = (id: string) => store().routes.find((r) => r.route_id === id)!.route_type;

/** A feed covering every case: only SOLO should change. */
function seedMixedFeed(projectId = 'proj-1') {
  resetStore({
    projectId,
    routes: [
      route('SOLO', 715), // one zone, no trips → migrates
      route('MIXED', 715), // one zone but runs fixed trips → stays
      route('SHARED', 715), // two zones → stays
      route('LOOSE', 715), // no zone at all → stays
      route('BUS3', 3), // zone-linked, already 3 → stays
      route('DAR1551', 1551), // zone-linked, other extended type → stays
      route('FIXED', 3), // ordinary fixed route → stays
    ],
    trips: [trip('MIXED'), trip('FIXED')],
    flexZones: [
      zone('z-solo', 'SOLO'),
      zone('z-mixed', 'MIXED'),
      zone('z-shared-a', 'SHARED'),
      zone('z-shared-b', 'SHARED'),
      zone('z-bus3', 'BUS3'),
      zone('z-1551', 'DAR1551'),
    ],
  });
  // resetStore replaces feed keys, which the store's write path marks dirty;
  // an opened feed starts clean.
  store().markSaved();
  useFlexRouteTypeNotice.setState({ notice: null });
}

describe('flex route_type 715 → 3 on-open migration', () => {
  beforeEach(() => {
    stubLocalStorage();
    seedMixedFeed();
  });

  it('picks only the 715 route that belongs to exactly one zone and has no regular trips', () => {
    expect(flexRouteTypeMigrationCandidates(store())).toEqual(['SOLO']);
  });

  it('migrates the single-zone 715 route and leaves every other route alone', () => {
    expect(runFlexRouteTypeMigration()).toBe(1);
    expect(typeOf('SOLO')).toBe(3);
    expect(typeOf('MIXED')).toBe(715);
    expect(typeOf('SHARED')).toBe(715);
    expect(typeOf('LOOSE')).toBe(715);
    expect(typeOf('BUS3')).toBe(3);
    expect(typeOf('DAR1551')).toBe(1551);
    expect(typeOf('FIXED')).toBe(3);
  });

  it('records the change as ONE undo step, marks the feed dirty, and persists the marker', () => {
    resetStore({
      ...store(),
      routes: [...store().routes, route('SOLO2', 715)],
      flexZones: [...store().flexZones, zone('z-solo2', 'SOLO2')],
    });
    expect(runFlexRouteTypeMigration()).toBe(2);
    expect(historyDepths()).toEqual({ undo: 1, redo: 0 });
    expect(store().isDirty).toBe(true);
    expect(store().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(buildSnapshot().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(useFlexRouteTypeNotice.getState().notice?.count).toBe(2);
  });

  it('is idempotent: a second run changes nothing and records nothing', () => {
    runFlexRouteTypeMigration();
    const routesAfterFirst = store().routes;
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(store().routes).toBe(routesAfterFirst);
    expect(historyDepths().undo).toBe(1);
  });

  it('never re-runs on a feed whose saved snapshot carries the marker', () => {
    resetStore({ ...store(), dataMigrations: [FLEX_ROUTE_TYPE_MIGRATION] });
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
  });

  it('undo restores 715 in one step and the migration does not run again', () => {
    runFlexRouteTypeMigration();
    undo();
    expect(typeOf('SOLO')).toBe(715);
    expect(canUndo()).toBe(false);
    // The marker is not undoable, so a save after the undo persists "ran".
    expect(store().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
  });

  it('undo then reopen WITHOUT saving (marker lost) still does not re-migrate in this browser', () => {
    runFlexRouteTypeMigration();
    undo();
    // Reopen: the server copy never got the marker, so the snapshot has none.
    seedMixedFeed('proj-1');
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
    // A different project is unaffected.
    seedMixedFeed('proj-2');
    expect(runFlexRouteTypeMigration()).toBe(1);
  });

  it('redo after undo re-applies the change and clears the undone record', () => {
    runFlexRouteTypeMigration();
    undo();
    redo();
    expect(typeOf('SOLO')).toBe(3);
    seedMixedFeed('proj-1');
    expect(runFlexRouteTypeMigration()).toBe(1);
  });

  it('with nothing to change, stamps the marker without marking the feed dirty', () => {
    resetStore({ projectId: 'p', routes: [route('FIXED', 3)], trips: [], flexZones: [] });
    store().markSaved();
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(store().isDirty).toBe(false);
    expect(store().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(historyDepths().undo).toBe(0);
    expect(useFlexRouteTypeNotice.getState().notice).toBeNull();
    // A 715 the user picks later is never rewritten by a later open.
    resetStore({ ...store(), routes: [route('SOLO', 715)], flexZones: [zone('z', 'SOLO')] });
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
  });

  it('round-trips the marker through the server load path', () => {
    runFlexRouteTypeMigration();
    undo();
    const saved = buildSnapshot();
    stubLocalStorage(); // a different browser: only the saved marker protects it
    applySnapshotToStore(saved);
    expect(store().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
    // A snapshot saved before the key existed loads with nothing run.
    applySnapshotToStore({ ...saved, dataMigrations: undefined });
    expect(store().dataMigrations).toEqual([]);
    expect(runFlexRouteTypeMigration()).toBe(1);
  });

  it('skips a feed with a variant layer', () => {
    resetStore({ ...store(), variants: [{ id: 'v' } as never] });
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
    expect(store().dataMigrations).toEqual([]);
  });

  it('an imported feed counts as already migrated (imported 715 is kept)', () => {
    loadImportIntoStore({
      agencies: [], calendars: [], calendarDates: [], routes: [route('SOLO', 715)], shapes: [],
      stops: [], trips: [], stopTimes: [], feedInfo: null, routeStops: [], fareAttributes: [],
      fareRules: [], transfers: [], frequencies: [], levels: [], pathways: [], fareAreas: [],
      stopAreas: [], fareNetworks: [], routeNetworks: [], timeframes: [], riderCategories: [],
      fareMedia: [], fareProducts: [], fareLegRules: [], fareTransferRules: [],
      flexZones: [zone('z', 'SOLO')], translations: [], passthroughFiles: [],
    } as never);
    expect(store().dataMigrations).toContain(FLEX_ROUTE_TYPE_MIGRATION);
    expect(runFlexRouteTypeMigration()).toBe(0);
    expect(typeOf('SOLO')).toBe(715);
  });
});

describe('FlexRouteTypeNotice', () => {
  beforeEach(() => {
    stubLocalStorage();
    seedMixedFeed();
  });

  it('renders the count and undoes the migration from its Undo button', () => {
    runFlexRouteTypeMigration();
    render(<FlexRouteTypeNotice />);
    expect(
      screen.getByText('Updated 1 flex route to route type Bus (3) for GTFS validator compatibility.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(typeOf('SOLO')).toBe(715);
    expect(screen.queryByText(/Updated 1 flex route/)).not.toBeInTheDocument();
  });

  it('hides Undo once a later edit is on top of the undo stack', () => {
    runFlexRouteTypeMigration();
    store().updateRoute('FIXED', { route_long_name: 'Renamed' });
    render(<FlexRouteTypeNotice />);
    expect(screen.getByText(/Updated 1 flex route/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('dismisses', () => {
    runFlexRouteTypeMigration();
    render(<FlexRouteTypeNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/Updated 1 flex route/)).not.toBeInTheDocument();
  });

  it('label constant matches the undo step', () => {
    runFlexRouteTypeMigration();
    expect(FLEX_ROUTE_TYPE_MIGRATION_LABEL).toBe('update flex route types');
  });
});
