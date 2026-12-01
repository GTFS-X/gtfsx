// One-time, on-open migration: flex routes from route_type 715 to 3 (Bus).
//
// Flex zones used to create their route as the extended route_type 715 (Demand
// and Response Bus Service). The MobilityData validator reports 715 as out of
// range and NTD/RTAP reviewers asked agencies to change it, so new zones now get
// 3 (FLEX_DEFAULT_ROUTE_TYPE). This brings existing feeds in line, once, when the
// feed is opened in the editor.
//
// Scope is deliberately narrow. A route is migrated only when it is 715 AND
// flex-only: exactly one flex zone points at it (FlexZone.routeId, the linkage
// the Routes panel's Flex section uses) and no regular trip runs on it
// (isFlexOnlyRoute). A 715 that carries fixed trips, or is shared by several
// zones, is a real route the user typed on purpose, and stays.
//
// Run-once bookkeeping:
//   - The feed records FLEX_ROUTE_TYPE_MIGRATION in `dataMigrations`, a persisted
//     key that is NOT undoable. It is stamped whether or not anything changed,
//     so a 715 the user picks AFTER the migration is never rewritten.
//   - When nothing changes, the stamp is written without marking the feed dirty
//     (it rides along with the next real save). When routes do change, the feed
//     is dirty, exactly as the route_stop repair on open (repairRouteStops)
//     leaves it: Save is offered, nothing is written behind the user's back.
//   - All route changes are ONE undo step. Undoing it keeps the stamp, so saving
//     afterwards persists "ran, and the user kept 715". If they undo and leave
//     WITHOUT saving, the server never saw the stamp, so this browser also
//     remembers the undo in localStorage and won't re-run for that project.
//   - Imported feeds are stamped at import (gtfsImport), so an imported 715 is
//     kept, and feeds with a variant layer are skipped (the change would only
//     reach the active variant).

import { create } from 'zustand';
import { useStore } from '../store';
import { historyTransaction, runWithoutHistory } from '../store/history';
import { flexOnlyRouteIds } from './flexRoutes';
import { FLEX_DEFAULT_ROUTE_TYPE } from '../components/flex/flexHelpers';

/** Marker id stored in the feed's `dataMigrations`. Never rename. */
export const FLEX_ROUTE_TYPE_MIGRATION = 'flex-route-type-715-to-3';

/** Every data migration a freshly imported feed counts as already having run. */
export const CURRENT_DATA_MIGRATIONS: readonly string[] = [FLEX_ROUTE_TYPE_MIGRATION];

/** Undo-step label (toast reads "Undo: update flex route types"). */
export const FLEX_ROUTE_TYPE_MIGRATION_LABEL = 'update flex route types';

const LEGACY_FLEX_ROUTE_TYPE = 715;
const UNDONE_STORAGE_KEY = 'gb_flex_route_type_migration_undone';

/** Route ids the migration would change: 715 and flex-only. */
export function flexRouteTypeMigrationCandidates(state: {
  routes: readonly { route_id: string; route_type: number }[];
  trips: readonly { route_id: string }[];
  flexZones: readonly { routeId?: string }[];
}): string[] {
  const flexOnly = flexOnlyRouteIds(state);
  return state.routes
    .filter((r) => r.route_type === LEGACY_FLEX_ROUTE_TYPE && flexOnly.has(r.route_id))
    .map((r) => r.route_id);
}

function readUndone(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(UNDONE_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeUndone(ids: string[]): void {
  try {
    globalThis.localStorage?.setItem(UNDONE_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage full or blocked: the persisted stamp still covers a saved undo.
  }
}

function rememberUndone(projectId: string, undone: boolean): void {
  const ids = readUndone().filter((id) => id !== projectId);
  if (undone) ids.push(projectId);
  writeUndone(ids);
}

/** Stamp the marker without recording history or changing the dirty flag. */
function stampMarker(): void {
  const st = useStore.getState();
  if (st.dataMigrations.includes(FLEX_ROUTE_TYPE_MIGRATION)) return;
  const wasDirty = st.isDirty;
  runWithoutHistory(() => st.setDataMigrations([...st.dataMigrations, FLEX_ROUTE_TYPE_MIGRATION]));
  // The store's write path marks any persisted-key change dirty. A bare stamp
  // is bookkeeping, not an edit, so put the flag back as it was.
  if (!wasDirty && useStore.getState().isDirty) useStore.setState({ isDirty: false });
}

export interface FlexRouteTypeNotice {
  count: number;
  /** The feed load this notice belongs to; a later load hides it. */
  feedLoadSeq: number;
}

/** The dismissible "Updated N flex route(s)" notice. Session-only UI state. */
export const useFlexRouteTypeNotice = create<{ notice: FlexRouteTypeNotice | null }>(() => ({
  notice: null,
}));

export function dismissFlexRouteTypeNotice(): void {
  useFlexRouteTypeNotice.setState({ notice: null });
}

/**
 * Run the migration against the feed currently in the store. Call once, right
 * after a saved feed is opened. Returns the number of routes changed (0 when it
 * already ran, was skipped, or found nothing).
 */
export function runFlexRouteTypeMigration(): number {
  const st = useStore.getState();
  if (st.dataMigrations.includes(FLEX_ROUTE_TYPE_MIGRATION)) return 0;
  // With variants, the live store is only the active variant; changing it alone
  // would leave the others on 715. Leave the whole feed for a later open.
  if (st.variants.length > 0) return 0;

  const projectId = st.projectId;
  const ids = new Set(flexRouteTypeMigrationCandidates(st));
  stampMarker();
  if (ids.size === 0) return 0;
  if (readUndone().includes(projectId)) return 0;

  historyTransaction(
    FLEX_ROUTE_TYPE_MIGRATION_LABEL,
    () => {
      const cur = useStore.getState();
      cur.setRoutes(
        cur.routes.map((r) => (ids.has(r.route_id) ? { ...r, route_type: FLEX_DEFAULT_ROUTE_TYPE } : r)),
      );
    },
    { onApply: (direction) => rememberUndone(projectId, direction === 'undo') },
  );

  useFlexRouteTypeNotice.setState({
    notice: { count: ids.size, feedLoadSeq: useStore.getState().feedLoadSeq },
  });
  return ids.size;
}
