import { setRouteDirection } from '../../services/routeDirection';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../store';
import { historyTransaction } from '../../store/history';
import { serviceOptions } from '../../services/serviceIds';
import { featureEnabled } from '../../store/featuresSlice';
import { gtfsTimeToSeconds, secondsToGtfsTime } from '../../utils/time';
import { directionName } from '../../utils/constants';
import type { Frequency, Route, RouteStop, StopTime, Translation, Trip } from '../../types/gtfs';
import { shapeLengthKm } from '../../services/timetableGen';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Toast, type ToastState } from '../ui/Toast';
import { type PaneScope, useTimetableData } from './useTimetableData';
import {
  planCascade, nextCompanionShapeId,
  clampSplitRatio, splitResizable, splitRatioFromPointer, SPLIT_MIN_PANE_PX, SPLIT_DEFAULT_RATIO,
  swapRouteDirections, cellEditUpdate, cascadePrevTime, applyTripSelection, tripStartSec,
  timepointSeqs as computeTimepointSeqs, type CellField,
} from './timetableGridHelpers';
import { TimetableGridPane } from './TimetableGridPane';
import { copyTripsToService, withContinuousOverride, planShiftTrips, newBlockOverlaps, shiftTrips } from './timetableBulkOps';
import { SplitDivider } from './timetableGridParts';
import { TimetableToolbar, type ToolId } from './TimetableToolbar';
import { FrequencyDrawer, ShiftDrawer, type ShiftPreview } from './TimetableDrawers';
import { ScheduleBuilder, type BuilderApply, type BuilderContext, type BuilderDirection } from './ScheduleBuilder';
import { CopyDrawer, DayTypeDrawer, RunTimeDrawer, type RunTimePreview } from './ScheduleToolDrawers';
import { FlexTimetablePanel } from './FlexTimetablePanel';
import { findFlexZoneForRoute, isFlexRoute } from './flexRouteMatch';
import { isNoShapeBucket, noShapeBucketId, type ShapePattern } from '../ui/shapePatterns';
import { tripIdPrefixForRoute } from '../../services/tripNaming';
import { windowDepartureCount, type FrequencyWindow } from '../../services/frequencyExpansion';
import { useStopTimesIndex } from '../../hooks/useStopTimesIndex';
import { withoutTranslationsFor } from '../../services/translations';
import {
  cumulativeStopDistanceM, detectSchedule, distanceProfile, planTotals, profileTotal, roadProfile,
  type ExistingTrip, type PatternStop,
} from '../../services/schedule/scheduleBuilder';
import {
  afterPlan, canAutoBlock, commitBuildPlan, routeRowsIndex, routeServiceMetrics,
} from '../../services/schedule/scheduleCommit';
import { planRunTime, tripRunSecs, withRunTimeRows, type RunTimeMethod, type RunTimePlan } from '../../services/schedule/runTimeTool';
import { computeTurnarounds, defaultCopyOffset, planCopy, shortestLayover, spanOf } from '../../services/schedule/tripTools';
import { defaultHeadsign, mintSchemeIds, resolveTripIdScheme } from '../../services/schedule/tripIdPattern';
import { resolveScheduleEncoding } from '../../services/schedule/scheduleEncoding';
import { cachedRoadEstimate } from '../../services/schedule/roadEstimateCache';

/** Feed arrays captured before a bulk op, for snapshot-based undo. Immer keeps
 *  replaced arrays immutable, so holding a reference is a valid point-in-time
 *  snapshot without cloning. */
/** Shared defaults for road-network time estimation — used by both the per-trip
 *  ◷ Estimate action and the Set run time drawer's Estimate mode. */
const ESTIMATE_DEFAULTS = { dwellSec: 18, speedFactor: 1.3 };

type Snap = { trips: Trip[]; stopTimes: StopTime[]; frequencies: Frequency[]; routeStops: RouteStop[]; routes: Route[]; translations: Translation[] };
function snapshotFeed(): Snap {
  const st = useStore.getState();
  // routeStops rides along so the Swap-directions edit (which flips route_stops
  // too) reverts in one Undo; routes and translations so the schedule builder
  // (remembered layover) and Delete (trip translations) do too. Ops that don't
  // touch them restore the same reference, a no-op.
  return { trips: st.trips, stopTimes: st.stopTimes, frequencies: st.frequencies, routeStops: st.routeStops, routes: st.routes, translations: st.translations };
}

type PaneId = 'main' | 'opp';
type CommitField = CellField;
type ModalState =
  | { type: 'applyall'; paneId: PaneId; tripId: string }
  | { type: 'removeall' }
  | { type: 'swapdir' }
  | null;
type CascadeState = { paneId: PaneId; seq: number; stopId: string; stopName: string; deltaMin: number; laterIds: string[] } | null;

/**
 * Timetable panel orchestrator. Owns the main pane's selection (proxying the
 * global `timetable*` store fields), the optional derived companion pane
 * (opposite direction / another pattern), the bulk-tool drawer, the per-trip
 * modals, and the shared toast + cascade UI. Both panes are presentational
 * `TimetableGridPane`s; every mutation flows through the handlers here, so the
 * two panes stay live and edits are consistent. Replaces the old monolithic
 * grid + the separate SplitTimetable wrapper.
 */
export function TimetableGrid() {
  // Field-level subscription: a whole-store useStore() re-rendered the grid on
  // every UI change (hover, panel toggles) anywhere in the app.
  const {
    routes, trips, stops, routeStops, calendars, calendarDates, shapes,
    setStopTime, addTrip, applyTripPattern, removeTrip,
    renameTripId, interpolateStopTimes, skipStop, seedTripStops,
  } = useStore(useShallow((s) => ({
    routes: s.routes, trips: s.trips, stops: s.stops, routeStops: s.routeStops, calendars: s.calendars, calendarDates: s.calendarDates, shapes: s.shapes,
    setStopTime: s.setStopTime, addTrip: s.addTrip, applyTripPattern: s.applyTripPattern,
    removeTrip: s.removeTrip, renameTripId: s.renameTripId,
    interpolateStopTimes: s.interpolateStopTimes, skipStop: s.skipStop, seedTripStops: s.seedTripStops,
  })));
  // stopTimes only feeds the run-time default below (the panes read it through
  // their own index).
  const stopTimes = useStore((s) => s.stopTimes);
  // Every service, including calendar_dates-only ones (C2-03).
  const services = useMemo(() => serviceOptions({ calendars, calendarDates }), [calendars, calendarDates]);
  const serviceLabel = (id: string | null | undefined) => services.find((o) => o.serviceId === id)?.label || id || '—';

  // Main-pane selection proxies the global timetable fields.
  const selectedRouteId = useStore((s) => s.selectedRouteId);
  const unitSystem = useStore((s) => s.unitSystem);
  const selectRoute = useStore((s) => s.selectRoute);
  const directionId = useStore((s) => s.timetableDirectionId);
  const selectedServiceId = useStore((s) => s.timetableServiceId);
  const setSelectedServiceId = useStore((s) => s.setTimetableServiceId);
  const selectedShapeId = useStore((s) => s.timetableShapeId);

  const oppositeOpen = useStore((s) => s.timetableOppositeOpen);
  const setOppositeOpen = useStore((s) => s.setTimetableOppositeOpen);
  const arrDepStops = useStore((s) => s.timetableArrDepStops);
  const setArrDep = useStore((s) => s.setTimetableArrDep);
  const rowActions = useStore((s) => s.timetableRowActions);
  const setRowActions = useStore((s) => s.setTimetableRowActions);
  const headwayHints = useStore((s) => s.timetableHeadwayHints);
  const setHeadwayHints = useStore((s) => s.setTimetableHeadwayHints);
  const requestFrequencyConversion = useStore((s) => s.requestFrequencyConversion);

  const showContinuous = useStore((s) => featureEnabled(s, 'continuousStops'));
  const demandResponseOn = useStore((s) => featureEnabled(s, 'demandResponse'));
  const flexZones = useStore((s) => s.flexZones);

  // frequencies.txt windows grouped by their template trip_id — drives the
  // read-only build-out rows in both panes (item #8). One map for the whole feed;
  // each pane only looks up the trip_ids it actually renders.
  const frequencies = useStore((s) => s.frequencies);
  const frequenciesByTrip = useMemo(() => {
    const m = new Map<string, FrequencyWindow[]>();
    for (const f of frequencies) {
      const w: FrequencyWindow = { start_time: f.start_time, end_time: f.end_time, headway_secs: f.headway_secs, exact_times: f.exact_times };
      const arr = m.get(f.trip_id);
      if (arr) arr.push(w); else m.set(f.trip_id, [w]);
    }
    return m;
  }, [frequencies]);

  /* ---------- pane data ---------- */
  const mainScope: PaneScope = { routeId: selectedRouteId, directionId, serviceId: selectedServiceId, shapeId: selectedShapeId };
  const mainData = useTimetableData(mainScope, true);
  const {
    route, patterns, activeServiceId, effectiveShapeId, orderedStops, routeTrips,
  } = mainData;

  // Companion scope — any pattern except the main pane's; defaults to the
  // opposite direction. `hasOpposite` gates rendering so a stale shape can't leak
  // the main direction into the companion.
  const oppDir: 0 | 1 = directionId === 0 ? 1 : 0;
  // The companion (right) pane's pattern. null = auto-derived (opposite of the
  // left); a shapeId = the user's explicit pick. A new route drops any choice; a
  // left-pattern change keeps an explicit right choice unless it now collides
  // with the left or is stale (item #7).
  const [companionShapeId, setCompanionShapeId] = useState<string | null>(null);
  useEffect(() => { setCompanionShapeId(null); }, [selectedRouteId]);
  useEffect(() => {
    setCompanionShapeId((prev) => nextCompanionShapeId(prev, effectiveShapeId, patterns.map((p) => p.shapeId)));
  }, [effectiveShapeId, patterns]);
  // Split is now toggled independently of direction selection (standalone Split
  // View button). Keep the state honest: a route with nothing to compare (<2
  // patterns) can't be split, so close it if it was left open.
  useEffect(() => {
    if (patterns.length < 2 && oppositeOpen) setOppositeOpen(false);
  }, [patterns.length, oppositeOpen, setOppositeOpen]);

  const companionPattern: ShapePattern | null = useMemo(() => {
    const chosen = companionShapeId && companionShapeId !== effectiveShapeId
      ? patterns.find((p) => p.shapeId === companionShapeId)
      : undefined;
    if (chosen) return chosen;
    return patterns.find((p) => p.directionId === oppDir && p.shapeId !== effectiveShapeId)
      ?? patterns.find((p) => p.shapeId !== effectiveShapeId)
      ?? null;
  }, [companionShapeId, effectiveShapeId, patterns, oppDir]);

  const companionDir: 0 | 1 = companionPattern ? companionPattern.directionId : oppDir;
  const companionScope: PaneScope = {
    routeId: selectedRouteId,
    directionId: companionDir,
    serviceId: selectedServiceId,
    shapeId: companionPattern ? companionPattern.shapeId : null,
  };
  const oppData = useTimetableData(companionScope, false);

  const hasOpposite = useMemo(() => {
    if (!selectedRouteId) return false;
    if (patterns.length === 0) {
      return trips.some((t) => t.route_id === selectedRouteId
        && (!activeServiceId || t.service_id === activeServiceId) && t.direction_id === oppDir);
    }
    return !!companionPattern && oppData.routeTrips.length > 0;
  }, [selectedRouteId, patterns.length, trips, activeServiceId, oppDir, companionPattern, oppData.routeTrips.length]);

  /* ---------- drawer / modal / toast / cascade state ---------- */
  const [drawer, setDrawer] = useState<'build' | 'copy' | 'runtime' | 'daytype' | 'frequency' | 'shift' | null>(null);
  const [freqEditTripId, setFreqEditTripId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [cascade, setCascade] = useState<CascadeState>(null);
  const [syncScroll, setSyncScroll] = useState(true);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cascadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const oppScrollRef = useRef<HTMLDivElement | null>(null);

  // Split-view divider: a persisted left-pane ratio, dragged imperatively (no
  // re-render per pointermove — set the left pane's flex-basis directly) and
  // committed to the store on drag-end.
  const splitRatio = useStore((s) => s.timetableSplitRatio);
  const setSplitRatio = useStore((s) => s.setTimetableSplitRatio);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPaneRef = useRef<HTMLDivElement | null>(null);
  const dragRatioRef = useRef<number | null>(null);
  const [splitContainerW, setSplitContainerW] = useState(0);
  useEffect(() => {
    const el = splitContainerRef.current;
    if (!el) return;
    setSplitContainerW(el.clientWidth);
    const ro = new ResizeObserver((entries) => setSplitContainerW(entries[0].contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const splitIsResizable = oppositeOpen && splitResizable(splitContainerW);
  const effectiveSplitRatio = splitIsResizable ? clampSplitRatio(splitRatio, splitContainerW) : SPLIT_DEFAULT_RATIO;
  const handleSplitDrag = useCallback((clientX: number) => {
    const box = splitContainerRef.current, left = leftPaneRef.current;
    if (!box || !left) return;
    const rect = box.getBoundingClientRect();
    const r = splitRatioFromPointer(clientX, rect.left, rect.width);
    dragRatioRef.current = r;
    left.style.flexBasis = `${r * 100}%`; // imperative during drag — smooth, no React churn
  }, []);
  const handleSplitDragEnd = useCallback(() => {
    if (dragRatioRef.current != null) setSplitRatio(dragRatioRef.current);
    dragRatioRef.current = null;
    window.dispatchEvent(new Event('resize')); // §8: grids re-measure sticky offsets + column math
  }, [setSplitRatio]);
  const handleSplitReset = useCallback(() => {
    dragRatioRef.current = null;
    setSplitRatio(SPLIT_DEFAULT_RATIO);
    window.dispatchEvent(new Event('resize'));
  }, [setSplitRatio]);

  const say = useCallback((message: string) => {
    setToast({ message });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  // Snapshot-based undo (HANDOFF §5). The app's history coalescing splits a
  // multi-entity bulk op into several undo steps, so a single global undo()
  // would only revert a sliver. Instead we snapshot the affected feed arrays
  // BEFORE the op and the Undo button restores them wholesale.
  const undoToast = useCallback((message: string, snap: Snap) => {
    setToast({
      message,
      onUndo: () => {
        const s = useStore.getState();
        s.setTrips(snap.trips);
        s.setStopTimes(snap.stopTimes);
        s.setFrequencies(snap.frequencies);
        s.setRouteStops(snap.routeStops);
        s.setRoutes(snap.routes);
        s.setTranslations(snap.translations);
        setToast({ message: 'Undone' });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 1800);
      },
    });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6500);
  }, []);
  // Snapshot, run the mutation, then show the Undo toast with the op's message.
  // The mutation also runs as ONE history transaction, so Ctrl+Z reverts the
  // whole bulk op rather than its last per-trip write.
  const withUndo = useCallback((run: () => string, label = 'edit timetable') => {
    const snap = snapshotFeed();
    undoToast(historyTransaction(label, run), snap);
  }, [undoToast]);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (cascadeTimer.current) clearTimeout(cascadeTimer.current);
  }, []);

  // No (valid) route selected: pick the first one. In an effect, not during
  // render — a store write while rendering trips React's cross-component
  // update warning.
  useEffect(() => {
    if (!route && routes.length > 0) selectRoute(routes[0].route_id);
  }, [route, routes, selectRoute]);

  // Reset transient UI when the route changes / the selection key changes.
  useEffect(() => { setDrawer(null); setFreqEditTripId(null); setCascade(null); }, [selectedRouteId]);
  useEffect(() => { setCascade(null); }, [effectiveShapeId, activeServiceId, directionId]);
  // Relayout the map/grid when the split toggles (§8 synthetic resize).
  useEffect(() => { window.dispatchEvent(new Event('resize')); }, [oppositeOpen]);

  // Split view: keep both panes' vertical scroll aligned (toggleable).
  useEffect(() => {
    const a = mainScrollRef.current;
    const b = oppScrollRef.current;
    if (!oppositeOpen || !syncScroll || !a || !b) return;
    let lock = false;
    const mk = (src: HTMLDivElement, dst: HTMLDivElement) => () => {
      if (lock) return;
      lock = true;
      dst.scrollTop = src.scrollTop;
      requestAnimationFrame(() => { lock = false; });
    };
    const fa = mk(a, b);
    const fb = mk(b, a);
    a.addEventListener('scroll', fa);
    b.addEventListener('scroll', fb);
    return () => { a.removeEventListener('scroll', fa); b.removeEventListener('scroll', fb); };
  }, [oppositeOpen, syncScroll, hasOpposite, selectedRouteId, effectiveShapeId]);

  const paneData = (id: PaneId) => (id === 'opp' ? oppData : mainData);
  const paneScopeOf = (id: PaneId) => (id === 'opp' ? companionScope : mainScope);

  /* ---------- trip selection (Shift trips…) ---------- */
  // Ticked trip ids, shared by both panes (trip ids are feed-unique). The
  // EFFECTIVE selection is intersected with the trips currently on screen, so
  // closing the split, switching direction or deleting a trip can never leave
  // an invisible trip quietly selected for a bulk shift.
  const [selectedTrips, setSelectedTrips] = useState<Set<string>>(() => new Set());
  useEffect(() => { setSelectedTrips(new Set()); }, [selectedRouteId, activeServiceId]);
  const visibleTripIds = useMemo(() => {
    const ids = new Set(routeTrips.map((t) => t.trip_id));
    if (oppositeOpen && hasOpposite) for (const t of oppData.routeTrips) ids.add(t.trip_id);
    return ids;
  }, [routeTrips, oppositeOpen, hasOpposite, oppData.routeTrips]);
  const effectiveSelection = useMemo(
    () => new Set([...selectedTrips].filter((id) => visibleTripIds.has(id))),
    [selectedTrips, visibleTripIds],
  );
  const onSelectTrips = useCallback((ids: string[], selected: boolean) => {
    setSelectedTrips((prev) => applyTripSelection(prev, ids, selected));
  }, []);

  /* ---------- cell + row mutations ---------- */
  const markHandEdited = (ids: readonly string[]) => {
    const want = new Set(ids);
    const st = useStore.getState();
    if (!st.trips.some((t) => want.has(t.trip_id) && !t._hand_edited)) return;
    st.setTrips(st.trips.map((t) => (want.has(t.trip_id) && !t._hand_edited ? { ...t, _hand_edited: true } : t)));
  };

  const onCell = useCallback((paneId: PaneId, tripId: string, seq: number, stopId: string, field: CommitField, normalized: string) => {
    const data = paneData(paneId);
    const st = data.findStopTime(tripId, seq);
    // Δ is measured on the field that was edited (a departure edit must not be
    // compared against the arrival).
    const prevTime = cascadePrevTime(st, field);
    const prevSec = prevTime ? gtfsTimeToSeconds(prevTime) : null;

    // A typed time marks the trip hand-edited (UI-only flag) in the same undo
    // step, so bulk tools can count it and keep it (F15).
    historyTransaction('edit stop time', () => {
      setStopTime(tripId, stopId, seq, cellEditUpdate(st, field, normalized));
      markHandEdited([tripId]);
    });

    // Cascade offer: an edited (previously-set) time changed by Δ, and later
    // trips have a time in this column → offer to shift them too.
    if (normalized) {
      const plan = planCascade({
        orderedTripIds: data.routeTrips.map((t) => t.trip_id),
        editedTripId: tripId,
        prevSec,
        newSec: gtfsTimeToSeconds(normalized),
        hasTimeAt: (id) => { const s2 = data.findStopTime(id, seq); return !!(s2 && (s2.arrival_time || s2.departure_time)); },
      });
      if (plan) {
        const stopName = data.orderedStops.find((c) => c.seq === seq && c.stop.stop_id === stopId)?.stop.stop_name ?? '';
        setCascade({ paneId, seq, stopId, stopName, deltaMin: plan.deltaMin, laterIds: plan.laterIds });
        if (cascadeTimer.current) clearTimeout(cascadeTimer.current);
        cascadeTimer.current = setTimeout(() => setCascade(null), 9000);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainData, oppData, route, activeServiceId, calendars, setStopTime, renameTripId]);

  const applyCascade = () => {
    if (!cascade) return;
    const c = cascade;
    setCascade(null);
    withUndo(() => {
      const data = paneData(c.paneId);
      const shift = c.deltaMin * 60;
      for (const tid of c.laterIds) {
        const st = data.findStopTime(tid, c.seq);
        if (!st) continue;
        setStopTime(tid, st.stop_id, c.seq, {
          arrival_time: st.arrival_time ? secondsToGtfsTime(gtfsTimeToSeconds(st.arrival_time) + shift) : st.arrival_time,
          departure_time: st.departure_time ? secondsToGtfsTime(gtfsTimeToSeconds(st.departure_time) + shift) : st.departure_time,
        });
      }
      markHandEdited(c.laterIds);
      const n = c.laterIds.length;
      return `Shifted ${n} later trip${n === 1 ? '' : 's'} by ${c.deltaMin > 0 ? '+' : ''}${c.deltaMin} min`;
    });
  };

  const onRename = (tripId: string, newId: string) => {
    const trimmed = newId.trim();
    if (!trimmed || trimmed === tripId) return;
    if (trips.some((t) => t.trip_id === trimmed)) return; // keep ids unique
    renameTripId(tripId, trimmed);
  };

  const onRowAction = (paneId: PaneId, action: string, tripId: string) => {
    if (action === 'delete') withUndo(() => { removeTrip(tripId); return `Deleted ${tripId}`; });
    else if (action === 'interpolate') withUndo(() => { interpolateStopTimes(tripId); return `Interpolated blank times on ${tripId}`; });
    // The row menu's Copy / Run time are the selection tools, scoped to the row.
    else if (action === 'duplicate' || action === 'estimate') {
      setSelectedTrips(new Set([tripId]));
      setDrawer(action === 'duplicate' ? 'copy' : 'runtime');
    }
    else if (action === 'applyall') setModal({ type: 'applyall', paneId, tripId });
    else if (action === 'editfreq') { setDrawer('frequency'); setFreqEditTripId(tripId); }
    else if (action === 'convert') requestFrequencyConversion([tripId]);
  };

  // Replace a frequency template's windows wholesale (the Edit frequency drawer).
  // Zero windows removes the frequency — the template becomes a plain trip. The
  // grid + visualization build-out re-derive live (both subscribe to
  // frequencies). One-step snapshot Undo.
  const applyFrequency = (tripId: string, windows: FrequencyWindow[]) => {
    setDrawer(null);
    setFreqEditTripId(null);
    withUndo(() => {
      const st = useStore.getState();
      const others = st.frequencies.filter((f) => f.trip_id !== tripId);
      const next = windows.map((w) => ({ trip_id: tripId, start_time: w.start_time, end_time: w.end_time, headway_secs: w.headway_secs, exact_times: w.exact_times }));
      st.setFrequencies([...others, ...next]);
      return windows.length === 0
        ? `Removed the frequency from ${tripId} — now a plain trip`
        : `Updated ${tripId}'s frequency (${windows.length} window${windows.length === 1 ? '' : 's'})`;
    });
  };

  const onAddTrip = (paneId: PaneId) => {
    const data = paneData(paneId);
    const scope = paneScopeOf(paneId);
    if (!scope.routeId) return;
    const shapeForNew = data.noShapeBucket
      ? undefined
      : data.effectiveShapeId ?? trips.find((t) => t.route_id === scope.routeId && t.direction_id === scope.directionId)?.shape_id;
    const [tripId] = mintSchemeIds(
      schemeFor({ route_id: scope.routeId, direction_id: scope.directionId, shape_id: shapeForNew }),
      1, new Set(trips.map((t) => t.trip_id)),
    );
    const sameDir = trips.filter((t) => t.route_id === scope.routeId && t.direction_id === scope.directionId);
    addTrip({
      trip_id: tripId,
      route_id: scope.routeId,
      service_id: data.activeServiceId || services[0]?.serviceId || '',
      direction_id: scope.directionId,
      // Headsign is the destination, never the route name.
      trip_headsign: defaultHeadsign(sameDir.map((t) => t.trip_headsign), data.orderedStops[data.orderedStops.length - 1]?.stop.stop_name) || '',
      shape_id: data.noShapeBucket
        ? undefined
        : data.effectiveShapeId ?? trips.find((t) => t.route_id === scope.routeId && t.direction_id === scope.directionId)?.shape_id,
    });
    seedTripStops(tripId, data.orderedStops.map((c) => ({ stop_id: c.stop.stop_id, stop_sequence: c.seq })));
    say('Added a blank trip — first and last served stops need times');
  };

  const onTimepoint = (paneId: PaneId, stopId: string, seq: number, on: boolean) => {
    const data = paneData(paneId);
    historyTransaction(on ? 'mark timepoint' : 'clear timepoint', () => {
      for (const t of data.routeTrips) {
        if (data.findStopTime(t.trip_id, seq)) setStopTime(t.trip_id, stopId, seq, { timepoint: on ? 1 : 0 });
      }
    });
    say(on ? 'Marked as key timepoint — published time' : 'Timepoint off — times interpolate through this stop');
  };

  const onArrDep = (stopId: string, on: boolean) => {
    setArrDep(stopId, on);
    say(on ? 'Column now takes separate arrival & departure times' : 'Back to one time per trip');
  };

  const onContinuous = (stopId: string, value: 'default' | 'none' | 'phone') => {
    if (!selectedRouteId) return;
    const enumVal: 0 | 1 | 2 | 3 | undefined = value === 'none' ? 1 : value === 'phone' ? 2 : undefined;
    // One pass over stop_times and one setStopTimes (one history step), instead
    // of a full-array find + setStopTime per route trip. Each trip's first visit
    // to the stop is patched, as before.
    const routeTripIds = new Set(trips.filter((tr) => tr.route_id === selectedRouteId).map((tr) => tr.trip_id));
    const st = useStore.getState();
    const { next, patched } = withContinuousOverride(st.stopTimes, routeTripIds, stopId, enumVal);
    if (patched > 0) historyTransaction('set continuous pickup', () => st.setStopTimes(next));
    say(value === 'default' ? 'Cleared pickup/drop-off override' : 'Continuous pickup override applied to all trips');
  };

  /* ---------- schedule tools ---------- */
  // Shared data for the builder, the trip tools and the grid's derived
  // columns: this route + day type's trips, their spans, and where each bus
  // turns next.
  const { byTrip } = useStopTimesIndex();
  const featureSettings = useStore((s) => s.featureSettings);
  const minLayoverSecs = (route?._min_layover_min ?? 5) * 60;
  const freqIdSet = useMemo(() => new Set(frequencies.map((f) => f.trip_id)), [frequencies]);
  const realShapeIds = mainData.realShapeIds;
  const keyOf = useCallback((t: Trip): string => {
    if (patterns.length === 0) return '';
    return t.shape_id && realShapeIds.has(t.shape_id) ? t.shape_id : noShapeBucketId(t.direction_id);
  }, [patterns.length, realShapeIds]);
  const svcTrips = useMemo(
    () => (selectedRouteId && activeServiceId ? trips.filter((t) => t.route_id === selectedRouteId && t.service_id === activeServiceId) : []),
    [trips, selectedRouteId, activeServiceId],
  );
  const svcSpans = useMemo(
    () => svcTrips.map((t) => ({ ...spanOf(t, byTrip.get(t.trip_id)), patternKey: keyOf(t) })),
    [svcTrips, byTrip, keyOf],
  );
  const turnarounds = useMemo(() => computeTurnarounds(svcSpans, minLayoverSecs), [svcSpans, minLayoverSecs]);
  const handEditedIds = useMemo(() => new Set(svcTrips.filter((t) => t._hand_edited).map((t) => t.trip_id)), [svcTrips]);
  const routeIdx = useMemo(
    () => (selectedRouteId ? routeRowsIndex(selectedRouteId, trips, stopTimes) : new Map<string, StopTime[]>()),
    [selectedRouteId, trips, stopTimes],
  );
  const routeTripsAll = useMemo(() => trips.filter((t) => t.route_id === selectedRouteId), [trips, selectedRouteId]);
  const metricsBefore = useMemo(() => (route && activeServiceId ? routeServiceMetrics({
    route, serviceId: activeServiceId, trips: routeTripsAll, byTrip: routeIdx, frequencies, stops, minLayoverSecs, calendars, calendarDates,
  }) : null), [route, activeServiceId, routeTripsAll, routeIdx, frequencies, stops, minLayoverSecs, calendars, calendarDates]);

  // Ordered stops of any pattern on this route (the builder's return leg, the
  // run-time tool's companion pattern), mirroring useTimetableData.
  const patternStopsFor = useCallback((dir: 0 | 1, key: string): PatternStop[] => {
    if (!selectedRouteId) return [];
    const list = key === ''
      ? routeStops.filter((rs) => rs.route_id === selectedRouteId && rs.direction_id === dir)
      : isNoShapeBucket(key)
        ? routeStops.filter((rs) => rs.route_id === selectedRouteId && rs.direction_id === dir && (!rs.shape_id || !realShapeIds.has(rs.shape_id)))
        : routeStops.filter((rs) => rs.route_id === selectedRouteId && rs.shape_id === key);
    const ordered = [...list].sort((a, b) => a.stop_sequence - b.stop_sequence);
    const seqs = ordered.map((rs) => rs.stop_sequence);
    const ids = trips.filter((t) => t.route_id === selectedRouteId && t.direction_id === dir && keyOf(t) === key).map((t) => t.trip_id);
    const tps = computeTimepointSeqs(seqs, ids, (id) => byTrip.get(id));
    const out: PatternStop[] = [];
    for (const rs of ordered) {
      const s = stops.find((x) => x.stop_id === rs.stop_id);
      if (s) out.push({ stopId: s.stop_id, seq: rs.stop_sequence, name: s.stop_name, lat: s.stop_lat, lon: s.stop_lon, timepoint: tps.has(rs.stop_sequence) });
    }
    return out;
  }, [selectedRouteId, routeStops, realShapeIds, trips, keyOf, byTrip, stops]);

  const lengthOf = useCallback((key: string, ps: PatternStop[]) => {
    const sh = key && !isNoShapeBucket(key) ? shapes.find((s) => s.shape_id === key) : undefined;
    const km = shapeLengthKm(sh);
    if (km > 0) return km * 1000;
    const cum = cumulativeStopDistanceM(ps);
    return cum[cum.length - 1] ?? 0;
  }, [shapes]);

  const schemeFor = useCallback((t: Pick<Trip, 'direction_id' | 'shape_id' | 'route_id'>) => {
    const key = keyOf(t as Trip);
    const routeAll = trips.filter((x) => x.route_id === t.route_id);
    const pat = routeAll.filter((x) => x.direction_id === t.direction_id && keyOf(x) === key);
    return resolveTripIdScheme(pat.map((x) => x.trip_id), routeAll.map((x) => x.trip_id), tripIdPrefixForRoute(route));
  }, [keyOf, trips, route]);

  const existingFor = (t: Trip): ExistingTrip => {
    const sp = spanOf(t, byTrip.get(t.trip_id));
    const windows = frequenciesByTrip.get(t.trip_id);
    return {
      tripId: t.trip_id,
      directionId: t.direction_id,
      patternKey: keyOf(t),
      startSec: sp.startSec,
      endSec: sp.endSec,
      handEdited: !!t._hand_edited,
      frequencyWindows: windows?.length
        ? windows.map((w) => ({ startSec: gtfsTimeToSeconds(w.start_time), endSec: gtfsTimeToSeconds(w.end_time) }))
        : undefined,
      rows: (byTrip.get(t.trip_id) ?? []).map((r) => ({ seq: r.stop_sequence, arr: r.arrival_time, dep: r.departure_time })),
    };
  };

  const builderDirection = (dir: 0 | 1, key: string, ps: PatternStop[]): BuilderDirection => {
    const patTrips = svcTrips.filter((t) => t.direction_id === dir && keyOf(t) === key);
    const allPat = trips.filter((t) => t.route_id === selectedRouteId && t.direction_id === dir && keyOf(t) === key);
    const realShape = key && !isNoShapeBucket(key) ? key : undefined;
    return {
      label: route ? directionName(route, dir) : `Direction ${dir}`,
      lengthM: lengthOf(key, ps),
      detected: detectSchedule(patTrips.filter((t) => !freqIdSet.has(t.trip_id)).map((t) => spanOf(t, byTrip.get(t.trip_id)))),
      pattern: {
        routeId: selectedRouteId || '',
        directionId: dir,
        patternKey: key,
        shapeId: realShape,
        serviceId: activeServiceId || '',
        stops: ps,
        headsign: defaultHeadsign(allPat.map((t) => t.trip_headsign), ps[ps.length - 1]?.name),
        idScheme: schemeFor({ route_id: selectedRouteId || '', direction_id: dir, shape_id: realShape ?? (isNoShapeBucket(key) ? undefined : undefined) }),
      },
    };
  };

  const builderContext: BuilderContext | null = useMemo(() => {
    if (drawer !== 'build' || !route || !selectedRouteId || !activeServiceId) return null;
    const mainKey = effectiveShapeId ?? '';
    const mainStops = patternStopsFor(directionId, mainKey);
    const primary = builderDirection(directionId, mainKey, mainStops);
    // The return leg: an opposite-direction pattern, preferring one that
    // starts where this one ends, then the busiest.
    const opp: 0 | 1 = directionId === 0 ? 1 : 0;
    let paired: BuilderDirection | null = null;
    let pairedUnavailable: string | undefined;
    const candidates = patterns.length === 0 ? [{ shapeId: '', directionId: opp }] : patterns.filter((p) => p.directionId === opp);
    const lastStop = mainStops[mainStops.length - 1]?.stopId;
    const ranked = candidates
      .map((p) => ({ p, ps: patternStopsFor(opp, p.shapeId), n: svcTrips.filter((t) => t.direction_id === opp && keyOf(t) === p.shapeId).length }))
      .filter((x) => x.ps.length >= 2)
      .sort((a, b) => Number(b.ps[0]?.stopId === lastStop) - Number(a.ps[0]?.stopId === lastStop) || b.n - a.n);
    if (ranked.length > 0) paired = builderDirection(opp, ranked[0].p.shapeId, ranked[0].ps);
    else pairedUnavailable = `No stops in the ${directionName(route, opp)} direction yet. Add them in Routes › Stops to build return trips.`;
    const enc = resolveScheduleEncoding(featureSettings.scheduleEncoding, trips, frequencies, selectedRouteId);
    const autoBlock = enc.encoding === 'frequency'
      ? { ok: false as const, reason: 'Frequency-based trips stand in for many departures and can\'t be blocked.' }
      : canAutoBlock(trips, selectedRouteId, activeServiceId);
    return {
      ctx: `${route.route_short_name || route.route_long_name || route.route_id} · ${directionName(route, directionId)} · ${serviceLabel(activeServiceId)}`,
      primary,
      paired,
      pairedUnavailable,
      existing: svcTrips.map(existingFor),
      allTripIds: new Set(trips.map((t) => t.trip_id)),
      encoding: enc.encoding,
      encodingFromSetting: enc.fromSetting,
      rememberedLayoverMin: route._min_layover_min,
      autoBlock,
      unitSystem,
      estimateDefaults: ESTIMATE_DEFAULTS,
      estimateRoad: (ps) => cachedRoadEstimate(ps.map((p) => [p.lon, p.lat] as [number, number])),
      metrics: (plan) => {
        const before = metricsBefore ?? { trips: 0, vehicles: 0, revHoursPerDay: 0, annualCost: 0 };
        if (!plan) return { before, after: null };
        const after = afterPlan(routeTripsAll, routeIdx, frequencies.filter((f) => routeIdx.has(f.trip_id)), plan);
        return {
          before,
          after: routeServiceMetrics({
            route, serviceId: activeServiceId, trips: after.trips, byTrip: after.byTrip, frequencies: after.frequencies,
            stops, minLayoverSecs: (route._min_layover_min ?? 5) * 60, calendars, calendarDates,
          }),
        };
      },
    };
    // Rebuilt only when the builder opens or the feed under it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawer, route, selectedRouteId, activeServiceId, effectiveShapeId, directionId, patterns, trips, byTrip, frequencies, featureSettings.scheduleEncoding, metricsBefore]);

  const applyBuild = ({ plan, autoBlockMinLayoverSecs, layoverMin }: BuilderApply) => {
    if (!selectedRouteId || !activeServiceId) return;
    const snap = snapshotFeed();
    const res = commitBuildPlan(plan, {
      routeId: selectedRouteId,
      serviceId: activeServiceId,
      autoBlock: autoBlockMinLayoverSecs == null ? null : { minLayoverSecs: autoBlockMinLayoverSecs },
      routePatch: route && route._min_layover_min !== layoverMin ? { _min_layover_min: layoverMin } : undefined,
    });
    setDrawer(null);
    const t = planTotals(plan);
    const parts = [`Added ${t.added} trip${t.added === 1 ? '' : 's'}`];
    if (t.removed) parts.push(`removed ${t.removed}`);
    if (t.retimed) parts.push(`re-timed ${t.retimed}`);
    if (t.protectedHandEdited) parts.push(`kept ${t.protectedHandEdited} hand-edited`);
    if (res.blocks != null) parts.push(`${res.blocks} bus${res.blocks === 1 ? '' : 'es'} blocked`);
    else if (res.autoBlockSkipped) parts.push('blocks kept (shared with another route)');
    undoToast(parts.join(' · '), snap);
  };

  // Open the builder when another panel asks (Route › Trips › Build schedule).
  const toolRequest = useStore((s) => s.timetableToolRequest);
  useEffect(() => {
    if (toolRequest !== 'build' || !route) return;
    useStore.getState().requestTimetableTool(null);
    setDrawer('build');
  }, [toolRequest, route]);

  /* ---------- the selection-or-view scope (F11) ---------- */
  const scopeIds = useMemo(
    () => (effectiveSelection.size > 0 ? new Set(effectiveSelection) : new Set(visibleTripIds)),
    [effectiveSelection, visibleTripIds],
  );
  const scopeTrips = useMemo(() => trips.filter((t) => scopeIds.has(t.trip_id)), [trips, scopeIds]);
  const scopeLabel = (() => {
    const n = scopeIds.size;
    if (!route) return `${n} trips`;
    if (effectiveSelection.size > 0) {
      if (n === 1) return [...scopeIds][0];
      return `${n} selected trips`;
    }
    const where = oppositeOpen && hasOpposite ? 'in view' : `${serviceLabel(activeServiceId)} ${directionName(route, directionId)}`;
    return n === 1 ? `the ${where} trip` : `all ${n} ${where} trips`;
  })();

  /* ---------- Copy ---------- */
  const copySources = useMemo(() => scopeTrips
    .map((t) => ({ trip: t, rows: byTrip.get(t.trip_id) ?? [], windows: frequencies.filter((f) => f.trip_id === t.trip_id) }))
    .sort((a, b) => (tripStartSec(a.rows) ?? 0) - (tripStartSec(b.rows) ?? 0)), [scopeTrips, byTrip, frequencies]);
  const mainDetectedHeadway = useMemo(
    () => detectSchedule(routeTrips.map((t) => spanOf(t, byTrip.get(t.trip_id)))).headwaySecs,
    [routeTrips, byTrip],
  );
  const copyPreview = useCallback((copies: number, offsetMin: number) => planCopy({
    sources: copySources, copies, offsetSecs: offsetMin * 60, existing: svcSpans.map((s) => ({ ...s, patternKey: s.patternKey })),
    schemeFor, allTripIds: new Set(trips.map((t) => t.trip_id)),
  }), [copySources, svcSpans, schemeFor, trips]);
  const applyCopy = (copies: number, offsetMin: number) => {
    const plan = copyPreview(copies, offsetMin);
    if (!plan.ok) return;
    setDrawer(null);
    withUndo(() => {
      const st = useStore.getState();
      st.setTrips([...st.trips, ...plan.trips]);
      st.setStopTimes([...st.stopTimes, ...plan.stopTimes]);
      if (plan.frequencies.length) st.setFrequencies([...st.frequencies, ...plan.frequencies]);
      return `Copied ${plan.trips.length} trip${plan.trips.length === 1 ? '' : 's'}`;
    }, 'copy trips');
  };

  /* ---------- Run time ---------- */
  // Pattern groups in scope (the main pattern, plus the companion's when the
  // split is open and nothing is ticked), each with its road estimate.
  const runGroups = useMemo(() => {
    const m = new Map<string, { dir: 0 | 1; key: string; tripIds: string[] }>();
    for (const t of scopeTrips) {
      const k = `${t.direction_id}\u0000${keyOf(t)}`;
      const g = m.get(k) ?? { dir: t.direction_id, key: keyOf(t), tripIds: [] };
      g.tripIds.push(t.trip_id);
      m.set(k, g);
    }
    return [...m.values()].map((g) => {
      const ps = patternStopsFor(g.dir, g.key);
      return { ...g, stops: ps, lengthM: lengthOf(g.key, ps) };
    });
  }, [scopeTrips, keyOf, patternStopsFor, lengthOf]);
  const [roadByKey, setRoadByKey] = useState<Record<string, number[] | null | 'loading'>>({});
  useEffect(() => {
    if (drawer !== 'runtime') return;
    for (const g of runGroups) {
      const k = g.stops.map((s) => `${s.lat},${s.lon}`).join(';');
      if (roadByKey[k] !== undefined || g.stops.length < 2) continue;
      setRoadByKey((r) => ({ ...r, [k]: 'loading' }));
      cachedRoadEstimate(g.stops.map((s) => [s.lon, s.lat] as [number, number]))
        .then((cum) => setRoadByKey((r) => ({ ...r, [k]: cum })))
        .catch(() => setRoadByKey((r) => ({ ...r, [k]: null })));
    }
  }, [drawer, runGroups, roadByKey]);
  const roadOf = (g: { stops: PatternStop[] }) => roadByKey[g.stops.map((s) => `${s.lat},${s.lon}`).join(';')];
  const roadReady = runGroups.length > 0 && runGroups.every((g) => Array.isArray(roadOf(g)));
  const roadFailed = runGroups.some((g) => roadOf(g) === null);
  const mainGroupRoad = runGroups[0] ? roadOf(runGroups[0]) : undefined;
  const roadMin = Array.isArray(mainGroupRoad)
    ? Math.round(profileTotal(roadProfile(mainGroupRoad, ESTIMATE_DEFAULTS.dwellSec, ESTIMATE_DEFAULTS.speedFactor)) / 60)
    : null;
  // Same-pattern trips on OTHER day types: opt-in scope widening (F19). Only
  // offered when nothing is ticked (a selection is already explicit).
  const otherDayTrips = useMemo(() => {
    if (effectiveSelection.size > 0 || !selectedRouteId) return [];
    const keys = new Set(runGroups.map((g) => `${g.dir}\u0000${g.key}`));
    return trips.filter((t) => t.route_id === selectedRouteId && t.service_id !== activeServiceId && keys.has(`${t.direction_id}\u0000${keyOf(t)}`));
  }, [effectiveSelection.size, selectedRouteId, runGroups, trips, activeServiceId, keyOf]);
  const otherDaysLabel = useMemo(() => {
    const ids = [...new Set(otherDayTrips.map((t) => t.service_id))];
    return ids.map((id) => serviceLabel(id)).join(', ') || 'other day types';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherDayTrips, services]);

  const scopeRunMedianMin = useMemo(() => {
    const xs = scopeTrips.map((t) => tripRunSecs(byTrip.get(t.trip_id) ?? [])).filter((x): x is number => x != null).sort((a, b) => a - b);
    return xs.length ? Math.round(xs[Math.floor(xs.length / 2)] / 60) : null;
  }, [scopeTrips, byTrip]);

  const runTimePlan = useCallback((args: { method: RunTimeMethod; targetSecs: number; overwrite: boolean; otherDays: boolean }): RunTimePlan => {
    const merged: RunTimePlan = { ok: true, rows: new Map(), changed: [], unchanged: [], skippedHandEdited: [], skippedNoTimes: [], oldRun: null, newRun: null };
    const olds: number[] = [];
    const news: number[] = [];
    for (const g of runGroups) {
      const ids = new Set(g.tripIds);
      if (args.otherDays) for (const t of otherDayTrips) if (t.direction_id === g.dir && keyOf(t) === g.key) ids.add(t.trip_id);
      const road = roadOf(g);
      const profile = Array.isArray(road)
        ? roadProfile(road, ESTIMATE_DEFAULTS.dwellSec, ESTIMATE_DEFAULTS.speedFactor)
        : distanceProfile(g.stops);
      // total/speed are full-pattern figures; a group of another length gets
      // the same average speed rather than the same minutes.
      const target = args.method === 'road' ? 0
        : g === runGroups[0] || runGroups[0].lengthM <= 0 ? args.targetSecs
        : Math.round((args.targetSecs * (g.lengthM / runGroups[0].lengthM)) / 60) * 60;
      const p = planRunTime({
        trips: [...ids].map((id) => ({ tripId: id, handEdited: !!trips.find((t) => t.trip_id === id)?._hand_edited, rows: byTrip.get(id) ?? [] })),
        patternSeqs: g.stops.map((s) => s.seq),
        profile,
        method: args.method,
        targetSecs: target,
        overwriteHandEdited: args.overwrite,
      });
      if (!p.ok) return { ...merged, ok: false, error: p.error };
      for (const [k, v] of p.rows) merged.rows.set(k, v);
      merged.changed.push(...p.changed);
      merged.unchanged.push(...p.unchanged);
      merged.skippedHandEdited.push(...p.skippedHandEdited);
      merged.skippedNoTimes.push(...p.skippedNoTimes);
      for (const id of ids) {
        const o = tripRunSecs(byTrip.get(id) ?? []);
        if (o != null) olds.push(o);
        const nRows = p.rows.get(id);
        const nr = nRows ? tripRunSecs(nRows) : o;
        if (nr != null && !p.skippedHandEdited.includes(id)) news.push(nr);
      }
    }
    const rng = (xs: number[]) => {
      if (!xs.length) return null;
      const s = [...xs].sort((a, b) => a - b);
      return { min: s[0], max: s[s.length - 1], median: s[Math.floor(s.length / 2)] };
    };
    merged.oldRun = rng(olds);
    merged.newRun = rng(news);
    return merged;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runGroups, otherDayTrips, roadByKey, trips, byTrip, keyOf]);

  const layoverAfter = (rows: Map<string, StopTime[]>) => {
    const spans = svcTrips.map((t) => ({ ...spanOf(t, rows.get(t.trip_id) ?? byTrip.get(t.trip_id)), patternKey: keyOf(t) }));
    return shortestLayover(computeTurnarounds(spans, minLayoverSecs));
  };

  const runTimePreview = useCallback((args: { method: RunTimeMethod; targetSecs: number; overwrite: boolean; otherDays: boolean }): RunTimePreview => {
    const plan = runTimePlan(args);
    const st = useStore.getState();
    const after = plan.ok && plan.rows.size > 0 ? withRunTimeRows(st.stopTimes, plan) : st.stopTimes;
    return {
      plan,
      newOverlaps: plan.ok && plan.rows.size > 0 ? newBlockOverlaps(st.trips, st.frequencies, st.stopTimes, after).length : 0,
      shortestLayoverBefore: shortestLayover(turnarounds),
      shortestLayoverAfter: plan.ok ? layoverAfter(plan.rows) : null,
      minLayoverSecs,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runTimePlan, turnarounds, minLayoverSecs, svcTrips]);

  const applyRunTime = (args: { method: RunTimeMethod; targetSecs: number; overwrite: boolean; otherDays: boolean }) => {
    const plan = runTimePlan(args);
    if (!plan.ok || plan.rows.size === 0) return;
    setDrawer(null);
    withUndo(() => {
      const st = useStore.getState();
      st.setStopTimes(withRunTimeRows(st.stopTimes, plan));
      if (args.overwrite) {
        const changed = new Set(plan.changed);
        st.setTrips(st.trips.map((t) => {
          if (!changed.has(t.trip_id) || !t._hand_edited) return t;
          const next = { ...t };
          delete next._hand_edited;
          return next;
        }));
      }
      const n = plan.changed.length;
      return `Re-timed ${n} trip${n === 1 ? '' : 's'}${plan.skippedHandEdited.length ? ` · kept ${plan.skippedHandEdited.length} hand-edited` : ''}`;
    }, 'set run time');
  };

  /* ---------- Day type (copy or move to another service) ---------- */
  const dayTypeClashes = useCallback((target: string) => {
    const starts = new Set<string>();
    for (const t of trips) {
      if (t.route_id !== selectedRouteId || t.service_id !== target) continue;
      const s = tripStartSec(byTrip.get(t.trip_id));
      if (s != null) starts.add(`${t.direction_id}\u0000${keyOf(t)}\u0000${s}`);
    }
    return scopeTrips.filter((t) => {
      const s = tripStartSec(byTrip.get(t.trip_id));
      return s != null && starts.has(`${t.direction_id}\u0000${keyOf(t)}\u0000${s}`);
    }).length;
  }, [trips, selectedRouteId, byTrip, keyOf, scopeTrips]);
  const applyDayType = (target: string, action: 'move' | 'copy') => {
    const ids = new Set(scopeIds);
    setDrawer(null);
    withUndo(() => {
      const st = useStore.getState();
      if (action === 'move') {
        // Blocks are per day type: a moved trip leaves its block behind.
        st.setTrips(st.trips.map((t) => {
          if (!ids.has(t.trip_id)) return t;
          const next = { ...t, service_id: target };
          delete next.block_id;
          return next;
        }));
        return `Moved ${ids.size} trip${ids.size === 1 ? '' : 's'} to ${serviceLabel(target)}`;
      }
      const plan = planCopy({
        sources: copySources, copies: 1, offsetSecs: 60, existing: [], schemeFor, allTripIds: new Set(st.trips.map((t) => t.trip_id)),
      });
      if (!plan.ok) return plan.error;
      // planCopy shifts copy k by k × offset; undo the 1-minute shift here so
      // the day-type copy keeps every time exactly.
      const back = (t: string) => (t ? secondsToGtfsTime(gtfsTimeToSeconds(t) - 60) : t);
      st.setTrips([...st.trips, ...plan.trips.map((t) => ({ ...t, service_id: target }))]);
      st.setStopTimes([...st.stopTimes, ...plan.stopTimes.map((r) => ({ ...r, arrival_time: back(r.arrival_time), departure_time: back(r.departure_time) }))]);
      if (plan.frequencies.length) {
        st.setFrequencies([...st.frequencies, ...plan.frequencies.map((f) => ({ ...f, start_time: back(f.start_time), end_time: back(f.end_time) }))]);
      }
      return `Copied ${plan.trips.length} trip${plan.trips.length === 1 ? '' : 's'} to ${serviceLabel(target)}`;
    }, action === 'move' ? 'move trips to day type' : 'copy trips to day type');
  };

  /* ---------- Delete (selection only) ---------- */
  const deleteSelected = () => {
    const ids = new Set(effectiveSelection);
    if (ids.size === 0) return;
    setSelectedTrips(new Set());
    withUndo(() => {
      const st = useStore.getState();
      st.setTrips(st.trips.filter((t) => !ids.has(t.trip_id)));
      st.setStopTimes(st.stopTimes.filter((r) => !ids.has(r.trip_id)));
      if (st.frequencies.some((f) => ids.has(f.trip_id))) st.setFrequencies(st.frequencies.filter((f) => !ids.has(f.trip_id)));
      const tr = withoutTranslationsFor(st.translations, 'trips', ids);
      if (tr !== st.translations) st.setTranslations(tr);
      return `Deleted ${ids.size} trip${ids.size === 1 ? '' : 's'}`;
    }, 'delete trips');
  };

  /* ---------- Shift ---------- */
  // Shift trips: preview on every keystroke from the live feed, then apply as
  // one withUndo step (snapshot toast Undo + one history transaction). Block
  // assignments are never touched; a shift that makes a block overlap is named
  // in the drawer and the toast, and the Blocks Gantt (which derives from the
  // same stop_times) re-flags it live. Acts on the selection, else every trip
  // in view.
  const shiftPreview = useCallback((deltaMin: number): ShiftPreview => {
    const st = useStore.getState();
    const plan = planShiftTrips(st.stopTimes, st.frequencies, scopeIds, deltaMin, visibleTripIds);
    const blockedTripCount = st.trips.filter((t) => t.block_id && scopeIds.has(t.trip_id)).length;
    if (!plan.ok) return { ok: false, error: plan.error, tripCount: scopeIds.size, windowCount: 0, blockedTripCount, newOverlaps: [] };
    const newOverlaps = blockedTripCount > 0 ? newBlockOverlaps(st.trips, st.frequencies, st.stopTimes, plan.stopTimes) : [];
    const shifted = new Map<string, StopTime[]>();
    for (const r of plan.stopTimes) {
      if (!scopeIds.has(r.trip_id)) continue;
      const a = shifted.get(r.trip_id);
      if (a) a.push(r); else shifted.set(r.trip_id, [r]);
    }
    return {
      ok: true, tripCount: plan.tripCount, windowCount: plan.windowCount, blockedTripCount, newOverlaps,
      shortestLayoverBefore: shortestLayover(turnarounds), shortestLayoverAfter: layoverAfter(shifted), minLayoverSecs,
    };
    // Reads the store directly; trips/stopTimes/frequencies are deps so the
    // drawer's memoized preview refreshes when the feed changes under it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeIds, visibleTripIds, trips, stopTimes, frequencies, turnarounds, minLayoverSecs]);

  const applyShift = (deltaMin: number) => {
    const ids = new Set(scopeIds);
    const preview = shiftPreview(deltaMin);
    if (!preview.ok) return;
    setDrawer(null);
    withUndo(() => {
      const plan = shiftTrips(ids, deltaMin);
      if (!plan.ok) return plan.error;
      const n = plan.tripCount;
      const conflicts = preview.newOverlaps.length;
      return `Shifted ${n} trip${n === 1 ? '' : 's'} by ${deltaMin > 0 ? '+' : ''}${deltaMin} min`
        + (conflicts > 0 ? ` · ${conflicts} block conflict${conflicts === 1 ? '' : 's'}, see Blocks` : '');
    }, 'shift trips');
  };

  const onTool = (id: ToolId) => {
    if (id === 'removeall') setModal({ type: 'removeall' });
    else if (id === 'delete') deleteSelected();
    else setDrawer((d) => (d === id ? null : id));
  };

  const handleCopyFromService = (sourceServiceId: string) => {
    if (!selectedRouteId || !activeServiceId) return;
    const prefix = tripIdPrefixForRoute(route);
    const existingIds = new Set(trips.map((t) => t.trip_id));
    const sourceTrips = trips.filter((t) => t.route_id === selectedRouteId && t.direction_id === directionId && t.service_id === sourceServiceId);
    const target = activeServiceId;
    // Snapshot Undo + one history step; frequency templates keep their windows.
    withUndo(() => {
      copyTripsToService(sourceTrips, target, prefix, existingIds);
      return `Copied ${sourceTrips.length} trip${sourceTrips.length === 1 ? '' : 's'}`;
    }, 'copy trips from service');
  };

  const onEditStops = () => {
    if (!selectedRouteId) return;
    const st = useStore.getState();
    st.setEditingRouteId(selectedRouteId);
    st.setRouteDetailTab('stops');
    st.setSidebarSection('routes');
    st.setRightRailOpen(true);
  };

  const applyTargets = useMemo(() => {
    if (modal?.type !== 'applyall') return [];
    return paneData(modal.paneId).routeTrips.filter((t) => t.trip_id !== modal.tripId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal, mainData, oppData]);

  const confirmApplyAll = () => {
    if (modal?.type !== 'applyall' || applyTargets.length === 0) { setModal(null); return; }
    const templateId = modal.tripId;
    const targetIds = applyTargets.map((t) => t.trip_id);
    setModal(null);
    withUndo(() => {
      applyTripPattern(templateId, targetIds);
      return `Applied ${templateId}'s pattern to ${targetIds.length} trip${targetIds.length === 1 ? '' : 's'}`;
    });
  };

  // In Both view, "Remove all trips" clears BOTH visible directions — otherwise
  // the companion (second) direction's trips are trapped with no way to remove
  // them. Single view is unchanged (the current direction only). The other bulk
  // tools stay main-pane-only by design (the companion is derived), which is
  // fine because they CREATE/retime trips rather than trapping existing ones.
  const removeAllAcrossBoth = oppositeOpen && hasOpposite && oppData.routeTrips.length > 0;
  const removeAllIds = removeAllAcrossBoth
    ? [...new Set([...routeTrips.map((t) => t.trip_id), ...oppData.routeTrips.map((t) => t.trip_id)])]
    : routeTrips.map((t) => t.trip_id);

  const confirmRemoveAll = () => {
    const doomed = removeAllIds;
    setModal(null);
    withUndo(() => {
      for (const id of doomed) removeTrip(id);
      return `Removed all ${doomed.length} trip${doomed.length === 1 ? '' : 's'}${removeAllAcrossBoth ? ' across both directions' : ''}`;
    });
  };

  // Swap inbound/outbound: flip direction_id (0↔1) on EVERY trip of the route and
  // its route_stops (so patterns re-derive consistently). Route-level, all
  // services. One-step Undo (the snapshot covers route_stops too).
  const routeDirCounts = useMemo(() => {
    let d0 = 0, d1 = 0;
    for (const t of trips) {
      if (t.route_id !== selectedRouteId) continue;
      if (t.direction_id === 1) d1 += 1; else d0 += 1;
    }
    return { d0, d1, total: d0 + d1 };
  }, [trips, selectedRouteId]);
  const confirmSwapDirections = () => {
    const rid = selectedRouteId;
    setModal(null);
    if (!rid) return;
    withUndo(() => {
      const st = useStore.getState();
      st.setTrips(swapRouteDirections(st.trips, rid));
      st.setRouteStops(swapRouteDirections(st.routeStops, rid));
      return `Swapped directions on ${route?.route_short_name || route?.route_long_name || rid} — flipped ${routeDirCounts.total} trip${routeDirCounts.total === 1 ? '' : 's'}`;
    });
  };

  /* ---------- render guards ---------- */
  if (!route) {
    return (
      <div className="flex items-center justify-center h-full text-warm-gray text-sm">
        {routes.length === 0 ? 'Create a route first' : 'Select a route to view its timetable'}
      </div>
    );
  }

  if (demandResponseOn && isFlexRoute(route, flexZones, routes)) {
    return (
      <div className="p-2 flex flex-col min-h-0 flex-1">
        <div className="shrink-0 mb-2 px-3">
          <Select
            value={route.route_id}
            onChange={(v) => selectRoute(v || null)}
            options={routes.map((r) => ({ id: r.route_id, name: r.route_short_name || r.route_long_name || r.route_id }))}
            aria-label="Route"
          />
        </div>
        <FlexTimetablePanel route={route} zone={findFlexZoneForRoute(route, flexZones, routes)} />
      </div>
    );
  }

  const allTripIds = trips.map((t) => t.trip_id);
  const ctxLabel = `${route.route_short_name || route.route_long_name || route.route_id} · ${directionName(route, directionId)} · ${serviceLabel(activeServiceId)}`;
  const siblingWithTrips = mainData.serviceIdsWithTrips.find((sid) => sid !== activeServiceId);
  const shiftCtx = `${scopeLabel} · ${route.route_short_name || route.route_long_name || route.route_id}`;

  const renderMainPane = () => {
    if (!mainData.hasStops) {
      return (
        <div className="flex-1 flex items-start justify-center pt-12 px-6 text-center text-sm text-warm-gray">
          Add stops to this route{directionId === 1 ? ' (inbound direction)' : ''} first.
        </div>
      );
    }
    if (routeTrips.length === 0) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center gap-1.5 px-8 py-8 text-center">
          <div className="w-[52px] h-[52px] rounded-2xl bg-coral-light flex items-center justify-center mb-2">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="var(--color-coral)" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7 v5 l3 3" /></svg>
          </div>
          <div className="font-heading font-extrabold text-base text-dark-brown">No trips yet</div>
          <div className="text-[13px] text-warm-gray max-w-[360px] leading-relaxed">
            Set the first departure and a headway; the road network fills in the run time and the return trips.
          </div>
          <div className="flex gap-2.5 mt-3.5 flex-wrap justify-center">
            <Button variant="primary" icon="✨" onClick={() => setDrawer('build')}>Build schedule</Button>
            <Button variant="secondary" icon="+" onClick={() => onAddTrip('main')}>Add a single trip</Button>
            {siblingWithTrips && (
              <Button variant="secondary" icon="⧉" onClick={() => handleCopyFromService(siblingWithTrips)}>
                Copy from {serviceLabel(siblingWithTrips)}
              </Button>
            )}
          </div>
        </div>
      );
    }
    return (
      <TimetableGridPane
        orderedStops={orderedStops}
        routeTrips={routeTrips}
        allTripIds={allTripIds}
        timepointSeqs={mainData.timepointSeqs}
        continuousOverrides={mainData.continuousOverrides}
        findStopTime={mainData.findStopTime}
        frequenciesByTrip={frequenciesByTrip}
        arrDepStops={arrDepStops}
        rowActions={rowActions}
        showHeadways={headwayHints}
        showColumnMenu
        showContinuous={showContinuous}
        scrollRef={mainScrollRef}
        onCell={(tripId, seq, stopId, field, v) => onCell('main', tripId, seq, stopId, field, v)}
        onSkip={(tripId, seq) => skipStop(tripId, seq)}
        onRestore={(tripId, seq, stopId) => setStopTime(tripId, stopId, seq, { arrival_time: '', departure_time: '' })}
        onRename={(tripId, id) => onRename(tripId, id)}
        onRowAction={(a, tripId) => onRowAction('main', a, tripId)}
        turnarounds={turnarounds}
        minLayoverSecs={minLayoverSecs}
        handEdited={handEditedIds}
        onAddTrip={() => onAddTrip('main')}
        onToggleRowActions={() => setRowActions(rowActions === 'strip' ? 'menu' : 'strip')}
        onToggleHeadways={() => setHeadwayHints(!headwayHints)}
        onTimepoint={(stopId, seq, on) => onTimepoint('main', stopId, seq, on)}
        onArrDep={onArrDep}
        onContinuous={onContinuous}
        selectedTripIds={effectiveSelection}
        onSelectTrips={onSelectTrips}
      />
    );
  };

  const renderCompanionPane = () => {
    if (!hasOpposite || !oppData.hasStops || oppData.routeTrips.length === 0) {
      return (
        <div className="flex-1 flex items-start justify-center pt-12 px-6 text-center text-sm text-warm-gray">
          No trips in the opposite direction for this service.
        </div>
      );
    }
    return (
      <TimetableGridPane
        orderedStops={oppData.orderedStops}
        routeTrips={oppData.routeTrips}
        allTripIds={allTripIds}
        timepointSeqs={oppData.timepointSeqs}
        continuousOverrides={oppData.continuousOverrides}
        findStopTime={oppData.findStopTime}
        frequenciesByTrip={frequenciesByTrip}
        arrDepStops={arrDepStops}
        rowActions={rowActions}
        showHeadways={headwayHints}
        showColumnMenu={false}
        showContinuous={showContinuous}
        scrollRef={oppScrollRef}
        onCell={(tripId, seq, stopId, field, v) => onCell('opp', tripId, seq, stopId, field, v)}
        onSkip={(tripId, seq) => skipStop(tripId, seq)}
        onRestore={(tripId, seq, stopId) => setStopTime(tripId, stopId, seq, { arrival_time: '', departure_time: '' })}
        onRename={(tripId, id) => onRename(tripId, id)}
        onRowAction={(a, tripId) => onRowAction('opp', a, tripId)}
        turnarounds={turnarounds}
        minLayoverSecs={minLayoverSecs}
        handEdited={handEditedIds}
        onAddTrip={() => onAddTrip('opp')}
        onToggleRowActions={() => setRowActions(rowActions === 'strip' ? 'menu' : 'strip')}
        onToggleHeadways={() => setHeadwayHints(!headwayHints)}
        onTimepoint={(stopId, seq, on) => onTimepoint('opp', stopId, seq, on)}
        onArrDep={onArrDep}
        onContinuous={onContinuous}
        selectedTripIds={effectiveSelection}
        onSelectTrips={onSelectTrips}
      />
    );
  };

  const companionOtherPatterns = patterns.filter((p) => p.shapeId !== effectiveShapeId);

  // Move the LEFT (main) pane onto a pattern — the shared action for the toolbar
  // direction control AND the left split header, so they stay in lockstep.
  // Goes through setRouteDirection so the Routes › Stops Direction select (and
  // the map highlight) follow — one selected direction per route.
  const handleSelectPattern = (p: ShapePattern) => {
    setRouteDirection(selectedRouteId, p.directionId, p.shapeId);
  };
  // ⇄ Swap the left and right pane selections in one click. The old left becomes
  // the explicit right pick; the old right becomes the left.
  const handleSwapPanes = () => {
    const oldLeft = effectiveShapeId;
    const target = companionPattern;
    if (!target) return;
    handleSelectPattern(target);
    setCompanionShapeId(oldLeft);
  };

  // Honest per-pane accounting when a frequency template is in scope: how many
  // template trips, and the true rider-facing departures they build out to
  // (item #8). null when there are no frequency-based trips.
  const departureSummary = (tripsArr: Trip[]) => {
    let templates = 0, departures = 0;
    for (const t of tripsArr) {
      const w = frequenciesByTrip.get(t.trip_id);
      if (w && w.length) { templates += 1; departures += windowDepartureCount(w); }
      else departures += 1;
    }
    return templates > 0 ? { templates, departures } : null;
  };
  const mainSummary = departureSummary(routeTrips);
  const oppSummary = departureSummary(oppData.routeTrips);
  const summaryNote = (s: { templates: number; departures: number } | null) =>
    s ? `· ${s.templates} freq → ${s.departures} departures` : null;

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <TimetableToolbar
        route={route}
        routes={routes}
        shapes={shapes}
        services={services}
        selectedRouteId={selectedRouteId}
        activeServiceId={activeServiceId}
        patterns={patterns}
        effectiveShapeId={effectiveShapeId}
        directionId={directionId}
        tripCount={routeTrips.length}
        departureNote={oppositeOpen ? null : summaryNote(mainSummary)}
        removeAllCount={removeAllIds.length}
        oppositeOpen={oppositeOpen}
        onSelectRoute={(id) => selectRoute(id)}
        onSelectService={(id) => setSelectedServiceId(id)}
        onSelectPattern={handleSelectPattern}
        onSelectDirection={(d) => setRouteDirection(selectedRouteId, d)}
        onSetOpposite={(v) => setOppositeOpen(v)}
        canSwapDirections={routeDirCounts.total > 0}
        onSwapDirections={() => setModal({ type: 'swapdir' })}
        onEditStops={onEditStops}
        onTool={onTool}
        selectedCount={effectiveSelection.size}
        scopeCount={visibleTripIds.size}
        onClearSelection={() => setSelectedTrips(new Set())}
        summary={metricsBefore && routeTrips.length + oppData.routeTrips.length > 0 ? metricsBefore : null}
      />

      {drawer === 'build' && builderContext && (
        <ScheduleBuilder c={builderContext} onApply={applyBuild} onCancel={() => setDrawer(null)} />
      )}
      {drawer === 'copy' && scopeIds.size > 0 && (
        <CopyDrawer
          key={[...scopeIds].join('|')}
          scopeLabel={scopeLabel}
          sourceCount={scopeIds.size}
          defaultOffsetMin={Math.round(defaultCopyOffset(scopeIds.size, mainDetectedHeadway) / 60)}
          detectedHeadwayMin={mainDetectedHeadway ? Math.round(mainDetectedHeadway / 60) : null}
          getPreview={copyPreview}
          onApply={applyCopy}
          onCancel={() => setDrawer(null)}
        />
      )}
      {drawer === 'runtime' && scopeIds.size > 0 && (
        <RunTimeDrawer
          key={[...scopeIds].join('|')}
          scopeLabel={scopeLabel}
          otherDaysCount={otherDayTrips.length}
          otherDaysLabel={otherDaysLabel}
          lengthM={runGroups[0]?.lengthM ?? 0}
          unitSystem={unitSystem}
          roadReady={roadReady}
          roadFailed={roadFailed}
          roadMin={roadMin}
          currentRunMin={scopeRunMedianMin}
          getPreview={runTimePreview}
          onApply={applyRunTime}
          onCancel={() => setDrawer(null)}
        />
      )}
      {drawer === 'daytype' && scopeIds.size > 0 && activeServiceId && (
        <DayTypeDrawer
          scopeLabel={scopeLabel}
          currentServiceId={activeServiceId}
          services={services}
          getClashes={dayTypeClashes}
          onApply={applyDayType}
          onCancel={() => setDrawer(null)}
        />
      )}
      {drawer === 'shift' && scopeIds.size > 0 && (
        <ShiftDrawer
          ctx={shiftCtx}
          getPreview={shiftPreview}
          onApply={applyShift}
          onCancel={() => setDrawer(null)}
        />
      )}
      {drawer === 'frequency' && freqEditTripId && (
        <FrequencyDrawer
          key={freqEditTripId}
          ctx={ctxLabel}
          tripId={freqEditTripId}
          initialWindows={frequenciesByTrip.get(freqEditTripId) ?? []}
          onApply={(windows) => applyFrequency(freqEditTripId, windows)}
          onCancel={() => { setDrawer(null); setFreqEditTripId(null); }}
        />
      )}

      <div ref={splitContainerRef} className="flex-1 min-h-0 flex">
        <div
          ref={leftPaneRef}
          className={`min-w-0 flex flex-col min-h-0 ${oppositeOpen ? 'grow-0 shrink-0' : 'flex-1'}`}
          style={oppositeOpen ? { flexBasis: `${effectiveSplitRatio * 100}%`, minWidth: splitIsResizable ? SPLIT_MIN_PANE_PX : undefined } : undefined}
        >
          {/* In split view the main (left) pane gets its own header — a pattern
              dropdown in lockstep with the toolbar direction control (item #7),
              or a static label for a single-pattern route. Same 47px container as
              the companion header so both grids' column rows line up. */}
          {oppositeOpen && (
            <div className="shrink-0 flex items-center gap-2 px-3.5 h-[47px] border-b border-sand bg-cream font-heading font-extrabold text-xs text-dark-brown">
              {patterns.length >= 2 ? (
                <Select
                  value={effectiveShapeId ?? patterns[0].shapeId}
                  onChange={(v) => { const p = patterns.find((pp) => pp.shapeId === v); if (p) handleSelectPattern(p); }}
                  options={patterns.map((p) => ({ id: p.shapeId, name: directionName(route, p.directionId) }))}
                  aria-label="Left pane pattern"
                />
              ) : (
                <span>Direction {directionId} · {directionName(route, directionId)}</span>
              )}
              <span className="font-body font-normal text-[12.5px] text-warm-gray">{routeTrips.length} trips {summaryNote(mainSummary)}</span>
            </div>
          )}
          {renderMainPane()}
        </div>
        {oppositeOpen && (
          <SplitDivider
            resizable={splitIsResizable}
            onDrag={handleSplitDrag}
            onDragEnd={handleSplitDragEnd}
            onReset={handleSplitReset}
          />
        )}
        {oppositeOpen && (
          <div
            className="flex-1 min-w-0 flex flex-col min-h-0"
            style={splitIsResizable ? { minWidth: SPLIT_MIN_PANE_PX } : undefined}
          >
            <div className="shrink-0 flex items-center gap-2 px-3.5 h-[47px] border-b border-sand bg-cream font-heading font-extrabold text-xs text-dark-brown">
              {companionOtherPatterns.length > 1 && companionPattern ? (
                <Select
                  value={companionPattern.shapeId}
                  onChange={(v) => setCompanionShapeId(v)}
                  options={companionOtherPatterns.map((p) => ({ id: p.shapeId, name: directionName(route, p.directionId) }))}
                  aria-label="Companion pattern"
                />
              ) : (
                <span>Direction {companionDir} · {directionName(route, companionDir)}</span>
              )}
              <span className="font-body font-normal text-[12.5px] text-warm-gray">{oppData.routeTrips.length} trips {summaryNote(oppSummary)}</span>
              <div className="ml-auto flex items-center gap-2">
                {companionPattern && patterns.length >= 2 && (
                  <button
                    type="button"
                    onClick={handleSwapPanes}
                    title="Swap the left and right panes"
                    aria-label="Swap panes"
                    className="h-[22px] px-1.5 rounded-md border bg-white border-sand text-warm-gray hover:border-coral hover:text-[#d4603a] flex items-center justify-center"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 4L3 8l4 4M3 8h13M17 20l4-4-4-4M21 16H8" /></svg>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSyncScroll((v) => !v)}
                  title="Keep both panes' vertical scroll aligned, trip-for-trip"
                  className={`h-[22px] px-2.5 rounded-md border font-heading font-bold text-[11px] ${
                    syncScroll ? 'bg-coral-light border-coral text-[#d4603a]' : 'bg-white border-sand text-warm-gray'
                  }`}
                >
                  ⇅ Synced
                </button>
                {companionShapeId === null && (
                  <span className="font-mono text-[10px] uppercase tracking-wide text-warm-gray bg-white border border-sand px-1.5 py-0.5 rounded" title="Auto-derived — the opposite of the left pane; pick a pattern here to choose it explicitly">derived</span>
                )}
              </div>
            </div>
            {renderCompanionPane()}
          </div>
        )}
      </div>

      {/* Modals */}
      {modal?.type === 'applyall' && (
        <ConfirmDialog
          title={`Apply ${modal.tripId} to all trips?`}
          body={<>Pushes <b>{modal.tripId}</b>&rsquo;s stop pattern and relative timing to the other <b>{applyTargets.length} trip{applyTargets.length === 1 ? '' : 's'}</b>. Each keeps its own start time.</>}
          confirmLabel={`Apply to ${applyTargets.length}`}
          confirmDisabled={applyTargets.length === 0}
          onConfirm={confirmApplyAll}
          onCancel={() => setModal(null)}
        />
      )}

      {modal?.type === 'removeall' && (
        <ConfirmDialog
          danger
          title={removeAllAcrossBoth ? 'Remove all trips across both directions?' : 'Remove all trips?'}
          body={removeAllAcrossBoth
            ? <>Deletes all <b>{removeAllIds.length} trip{removeAllIds.length === 1 ? '' : 's'}</b> on {route.route_short_name || route.route_long_name || route.route_id} — both {directionName(route, directionId).toLowerCase()} and {directionName(route, companionDir).toLowerCase()}. Stops and shapes are kept, so you can add fresh trips and replicate them.</>
            : <>Deletes all <b>{removeAllIds.length} trip{removeAllIds.length === 1 ? '' : 's'}</b> on {ctxLabel}. Stops and shape are kept, so you can add a fresh trip and replicate it.</>}
          confirmLabel={`Remove ${removeAllIds.length} trip${removeAllIds.length === 1 ? '' : 's'}`}
          onConfirm={confirmRemoveAll}
          onCancel={() => setModal(null)}
        />
      )}

      {modal?.type === 'swapdir' && (
        <ConfirmDialog
          title="Swap inbound and outbound?"
          body={<>Flips the direction of every trip on {route.route_short_name || route.route_long_name || route.route_id}: <b>{routeDirCounts.d0} {directionName(route, 0).toLowerCase()}</b> ↔ <b>{routeDirCounts.d1} {directionName(route, 1).toLowerCase()}</b>. Use this when the feed labels the directions the wrong way round. One Undo puts it back.</>}
          confirmLabel={`Swap ${routeDirCounts.total} trip${routeDirCounts.total === 1 ? '' : 's'}`}
          onConfirm={confirmSwapDirections}
          onCancel={() => setModal(null)}
        />
      )}

      {toast && <Toast toast={toast} />}
      {cascade && (
        <div className="fixed bottom-[18px] left-1/2 -translate-x-1/2 z-[210] flex items-center gap-2.5 pl-[18px] pr-2 py-[7px] bg-white border border-sand rounded-full shadow-[0_8px_28px_rgba(61,46,34,0.18)] text-[13px] text-brown whitespace-nowrap">
          <span>Shift the <b>{cascade.laterIds.length} later trip{cascade.laterIds.length === 1 ? '' : 's'}</b> at {cascade.stopName} by <b>{cascade.deltaMin > 0 ? '+' : ''}{cascade.deltaMin} min</b> too?</span>
          <Button variant="primary" onClick={applyCascade}>Shift</Button>
          <Button variant="ghost" onClick={() => setCascade(null)}>Dismiss</Button>
        </div>
      )}
    </div>
  );
}
