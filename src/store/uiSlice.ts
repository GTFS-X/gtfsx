import type { StateCreator } from 'zustand';
import type { SidebarSection, BottomPanelTab, MapMode, StopPlacementMode, RouteDetailTab, StopDetailTab, CalendarDetailTab, StopAnalysisOverlay } from '../types/ui';
import type { ProIntentAction } from '../services/proIntent';
import type { LineEditSession } from '../types/lineEdit';

/** Map mode a line-edit session runs in: the vertex editor reuses edit_shape
 *  (mapbox-gl-draw's shapeEditMode drives it); every other tool is line_edit. */
export const lineEditMapMode = (s: Pick<LineEditSession, 'tool'>): MapMode =>
  s.tool === 'vertices' ? 'edit_shape' : 'line_edit';

/** How per-trip actions (interpolate / estimate / duplicate / apply-to-all /
 *  delete) present in the timetable grid's actions column. */
/** A route's selected direction, plus the exact pattern (shape) when one was
 *  picked. shapeId null = "whichever pattern is first in this direction". */
export interface RouteDirectionPick {
  directionId: 0 | 1;
  shapeId: string | null;
}

export type TimetableRowActionStyle = 'menu' | 'strip' | 'flyout';

export interface UISlice {
  sidebarSection: SidebarSection | null;
  bottomPanelOpen: boolean;
  /** When true, the bottom panel expands to fill the whole editor area (the map
   *  row collapses) so the timetable / blocking Gantt gets full height. Toggled
   *  by the maximize button on the panel header. */
  bottomPanelMaximized: boolean;
  bottomPanelTab: BottomPanelTab;
  mapMode: MapMode;
  stopPlacementMode: StopPlacementMode;
  stopPlacementDirection: 0 | 1;
  // Shape the next placed stop attaches to (per-shape route stops). null = let
  // snap-to-route pick the nearest shape, or fall back to direction.
  stopPlacementShapeId: string | null;
  // The shape selected in the Stops sub-panel (store-backed so "Edit Stops" on
  // a shape row can focus it, even for same-direction branches). Stale ids fall
  // back to the first pattern.
  stopsPanelShapeId: string | null;
  /** Optional override name for the NEXT stop placed via the Add Stop tool.
   * Cleared after a single placement so each stop can have its own name (or
   * fall back to the auto-suggested intersection name). */
  nextStopName: string | null;
  timetableDirectionId: 0 | 1;
  /** Calendar (service pattern) currently selected in the timetable's service
   *  dropdown. Lives in the store rather than local component state so cross-
   *  panel handlers (e.g. Calendars > Routes > "View timetable") can switch
   *  the timetable to the calendar the user just clicked from. null = fall
   *  back to the first calendar in the feed. */
  timetableServiceId: string | null;
  /** Trip-pattern (shape_id) currently selected in the timetable. When set,
   *  the timetable filters trips to those with this shape — used for routes
   *  with 3+ patterns where the legacy direction-only toggle can't tell
   *  same-direction patterns apart. null = filter by direction only (the
   *  ≤2-pattern path). */
  timetableShapeId: string | null;
  /** stop_ids whose timetable column authors separate arrival & departure times
   *  (dwell). Now a per-column choice (was a single global toggle), set from the
   *  column ▾ config menu; shared across the main and companion panes. A column
   *  in this set renders two stacked inputs (arrival mirrors to departure until
   *  both are set independently). */
  timetableArrDepStops: string[];
  /** How the per-trip actions column presents — a compact wrench Menu (default),
   *  an always-visible Icon strip, or a Hover flyout. In-memory UI pref, so the
   *  planner's choice sticks across tab switches within a session. */
  timetableRowActions: TimetableRowActionStyle;
  /** Headway hints in the Trip column — the interval since the previous trip,
   *  with intervals that differ from the pattern's usual one flagged. Off by
   *  default (product owner undecided; shipped behind this toggle). */
  timetableHeadwayHints: boolean;
  /** When true, the timetable shows a second, read-only pane alongside the main
   *  one that mirrors the current route + service with the direction flipped —
   *  so outbound and inbound trips can be read side by side to line up
   *  arrival/departure times. The companion pane is fully derived from the main
   *  pane's selection; it has no scoping controls of its own. */
  timetableOppositeOpen: boolean;
  /** Left-pane width fraction (0–1) of the split view's draggable divider. 0.5 =
   *  even; clamped so neither pane collapses. In-memory UI pref like the others. */
  timetableSplitRatio: number;
  /** The direction (and, for routes with several same-direction patterns, the
   *  shape) the user last picked for each route — from the Timetable toggle,
   *  the Routes › Stops Direction select, or a click on the route's line on the
   *  map. The single source the rails sync from: services/routeDirection.ts
   *  writes it and mirrors it into the per-surface fields (timetableDirectionId
   *  / timetableShapeId and stopPlacementDirection / stopsPanelShapeId) for the
   *  selected route, and restores it when the user comes back to a route.
   *  UI state only — never persisted, never in history. */
  routeDirections: Record<string, RouteDirectionPick>;
  selectedRouteId: string | null;
  selectedStopId: string | null;
  selectedTripId: string | null;
  drawingRouteId: string | null;
  // When true, the in-progress draw creates a new route on finish (the default
  // from the Draw Route tool). When false, the shape attaches to drawingRouteId.
  drawingNewRoute: boolean;
  editingRouteId: string | null;
  editingShapeId: string | null;
  /** Active line-edit session (types/lineEdit.ts). Non-null only while
   *  mapMode is the session's mode — 'line_edit', or 'edit_shape' for the
   *  vertex editor (lineEditMapMode) — setMapMode (and every other path that
   *  leaves the mode) clears it. UI state only: never in history or persistence, so
   *  a session can't change the feed until services/lineEdit commits it. */
  lineEdit: LineEditSession | null;
  editingFlexZoneId: string | null;
  // Flex zone whose detail sub-panel is open in the right rail. Distinct from
  // editingFlexZoneId, which is the zone whose SHAPE is being edited on the
  // map — the rail unmounts during shape editing, so the two must not share a
  // key or the open sub-panel would be lost on every map round-trip.
  flexZoneDetailId: string | null;
  editingStopId: string | null;
  // service_id of the calendar (service pattern) currently in the detail
  // view. Mirrors editingRouteId — when set + the Calendars section is
  // active, the right rail renders the detail form with a breadcrumb back
  // to the list.
  editingCalendarServiceId: string | null;
  // When true, RightRail renders the CreateStopPanel sub-panel instead of
  // the section body. Origin is implied by sidebarSection + editingRouteId.
  creatingStop: boolean;
  // When the Stops panel narrows the list, the map fades non-matching stops
  // so the user can see the filter result in context without losing the rest
  // of the system. null = no filter active (all stops render normally).
  mapStopFilter: { matched: string[] } | null;
  snapToRoad: boolean;
  hiddenRouteIds: string[];
  hiddenStopIds: string[];
  // route_type values toggled OFF in the Routes panel's type filter. Empty =
  // no filter (all types shown). Routes of a hidden type are dimmed on the map.
  hiddenRouteTypes: number[];
  hiddenShapeIds: string[];
  leftRailWidth: number;
  rightRailOpen: boolean;
  rightRailWidth: number;
  routeDetailTab: RouteDetailTab;
  stopDetailTab: StopDetailTab;
  calendarDetailTab: CalendarDetailTab;
  /** Contextual map overlay set by the Stop Analysis panel; cleared when the
   *  user leaves the Stop Analysis section. */
  stopAnalysisOverlay: StopAnalysisOverlay | null;
  /** Shape id the user wants to enter edit mode on, set by a component
   *  outside RouteShapesTab (e.g. the RoutePopup "Edit Shape" button).
   *  RouteShapesTab watches this on mount / change, dispatches its
   *  existing handleEditShape (which runs the dense-shape warning), then
   *  clears it. */
  pendingShapeEditId: string | null;
  /** Holiday names checked in the Calendars > Exceptions "Add US holidays"
   *  picker. Persisted in-memory across calendars within a session so the
   *  user doesn't re-check the same boxes per calendar — defaults to the
   *  six big federal holidays transit typically skips. Resets on page
   *  reload (intentionally session-scoped, not durable). */
  selectedHolidayNames: string[];
  routeDeleteConfirmId: string | null;
  /** Cross-component request to open the top-bar Import dialog on a specific
   *  source tab. The dialog lives in TopBar with local open state that other
   *  panels (e.g. the Routes panel's "Import from another feed" button) can't
   *  reach, so they set this flag and TopBar opens + renders the dialog seeded
   *  to this source, clearing the flag on close. null = no request pending. */
  importDialogSource: 'upload' | 'myfeeds' | null;
  requestImportDialog: (source: 'upload' | 'myfeeds') => void;
  clearImportDialogRequest: () => void;
  /** Cross-component request to open the frequency→trips converter (issue #65).
   *  The app-level FrequencyConvertDialog owns the confirm + undo flow; the
   *  timetable row action and the Blocks notice both set the template trip_ids
   *  to convert here, and the dialog clears it on confirm/cancel. null = no
   *  request pending. */
  frequencyConvertTripIds: string[] | null;
  /** One-shot request to open a timetable tool (Route › Trips opens the
   *  schedule builder). The timetable consumes and clears it. */
  timetableToolRequest: 'build' | null;
  requestTimetableTool: (tool: 'build' | null) => void;
  requestFrequencyConversion: (tripIds: string[]) => void;
  clearFrequencyConversionRequest: () => void;
  /** Active publish/hosting-intent upgrade toast (nudge "a"). Set when a
   *  logged-in free user exports a feed; rendered by ProUpgradeToast in the
   *  editor shell. Survives the ExportDialog closing because it lives here, not
   *  in the dialog. null = no toast. */
  proNudgeToast: { action: ProIntentAction } | null;
  setProNudgeToast: (toast: { action: ProIntentAction } | null) => void;
  toggleRouteVisibility: (routeId: string) => void;
  setHiddenRouteIds: (ids: string[]) => void;
  toggleStopVisibility: (stopId: string) => void;
  setHiddenStopIds: (ids: string[]) => void;
  toggleRouteType: (routeType: number) => void;
  toggleShapeVisibility: (shapeId: string) => void;
  setSidebarSection: (section: SidebarSection | null) => void;
  setBottomPanelOpen: (open: boolean) => void;
  setBottomPanelMaximized: (v: boolean) => void;
  toggleBottomPanelMaximized: () => void;
  toggleBottomPanel: () => void;
  setBottomPanelTab: (tab: BottomPanelTab) => void;
  setMapMode: (mode: MapMode) => void;
  /** Low-level session write — use services/lineEdit, not this, from UI.
   *  A session also sets mapMode 'line_edit'; null drops back to 'select'. */
  setLineEdit: (session: LineEditSession | null) => void;
  setStopPlacementMode: (mode: StopPlacementMode) => void;
  setStopPlacementDirection: (dir: 0 | 1) => void;
  setStopPlacementShapeId: (id: string | null) => void;
  setStopsPanelShapeId: (id: string | null) => void;
  setNextStopName: (name: string | null) => void;
  setTimetableDirectionId: (dir: 0 | 1) => void;
  setTimetableServiceId: (id: string | null) => void;
  setTimetableShapeId: (id: string | null) => void;
  /** Turn separate arrival & departure on/off for one stop's column. */
  setTimetableArrDep: (stopId: string, on: boolean) => void;
  setTimetableRowActions: (v: TimetableRowActionStyle) => void;
  setTimetableHeadwayHints: (v: boolean) => void;
  setTimetableOppositeOpen: (v: boolean) => void;
  setTimetableSplitRatio: (v: number) => void;
  /** Low-level write of one route's remembered pick — use
   *  services/routeDirection.setRouteDirection from UI so the rails sync. */
  rememberRouteDirection: (routeId: string, pick: RouteDirectionPick) => void;
  selectRoute: (id: string | null) => void;
  selectStop: (id: string | null) => void;
  selectTrip: (id: string | null) => void;
  setDrawingRouteId: (id: string | null) => void;
  setDrawingNewRoute: (v: boolean) => void;
  setEditingRouteId: (id: string | null) => void;
  setEditingShapeId: (id: string | null) => void;
  setEditingFlexZoneId: (id: string | null) => void;
  setFlexZoneDetailId: (id: string | null) => void;
  setEditingStopId: (id: string | null) => void;
  setEditingCalendarServiceId: (id: string | null) => void;
  setCreatingStop: (creating: boolean) => void;
  setMapStopFilter: (filter: { matched: string[] } | null) => void;
  setSnapToRoad: (v: boolean) => void;
  setLeftRailWidth: (w: number) => void;
  setRightRailOpen: (open: boolean) => void;
  setRightRailWidth: (w: number) => void;
  setRouteDetailTab: (tab: RouteDetailTab) => void;
  setStopDetailTab: (tab: StopDetailTab) => void;
  setCalendarDetailTab: (tab: CalendarDetailTab) => void;
  setStopAnalysisOverlay: (overlay: StopAnalysisOverlay | null) => void;
  setPendingShapeEditId: (id: string | null) => void;
  setSelectedHolidayNames: (names: string[]) => void;
  setRouteDeleteConfirmId: (id: string | null) => void;
}

export const createUISlice: StateCreator<UISlice, [['zustand/immer', never]], [], UISlice> = (set) => ({
  sidebarSection: null,
  bottomPanelOpen: false,
  bottomPanelMaximized: false,
  bottomPanelTab: 'timetable',
  mapMode: 'select',
  stopPlacementMode: 'snap_to_route',
  stopPlacementDirection: 0,
  stopPlacementShapeId: null,
  stopsPanelShapeId: null,
  nextStopName: null,
  timetableDirectionId: 0,
  timetableServiceId: null,
  timetableShapeId: null,
  timetableArrDepStops: [],
  timetableRowActions: 'menu',
  timetableHeadwayHints: false,
  timetableOppositeOpen: false,
  timetableSplitRatio: 0.5,
  routeDirections: {},
  selectedRouteId: null,
  selectedStopId: null,
  selectedTripId: null,
  drawingRouteId: null,
  drawingNewRoute: false,
  editingRouteId: null,
  editingShapeId: null,
  lineEdit: null,
  editingFlexZoneId: null,
  flexZoneDetailId: null,
  editingStopId: null,
  editingCalendarServiceId: null,
  creatingStop: false,
  mapStopFilter: null,
  snapToRoad: true,
  hiddenRouteIds: [],
  hiddenStopIds: [],
  hiddenRouteTypes: [],
  hiddenShapeIds: [],
  // Default width is set responsively in App init based on viewport — 96 for
  // medium screens, 260 for wide ones. The store falls back to 96 if it loads
  // before the responsive init runs.
  leftRailWidth: 96,
  rightRailOpen: false,
  rightRailWidth: 460,
  routeDetailTab: 'details',
  stopDetailTab: 'details',
  calendarDetailTab: 'details',
  stopAnalysisOverlay: null,
  pendingShapeEditId: null,
  // Six federal holidays transit typically suspends service on — kept in sync
  // with the US_HOLIDAYS catalog names in CalendarEditor.tsx.
  selectedHolidayNames: [
    "New Year's Day",
    'Memorial Day',
    'Independence Day',
    'Labor Day',
    'Thanksgiving',
    'Christmas Day',
  ],
  routeDeleteConfirmId: null,
  importDialogSource: null,
  requestImportDialog: (source) => set((state) => { state.importDialogSource = source; }),
  clearImportDialogRequest: () => set((state) => { state.importDialogSource = null; }),
  frequencyConvertTripIds: null,
  timetableToolRequest: null,
  requestTimetableTool: (tool) => set((state) => { state.timetableToolRequest = tool; }),
  requestFrequencyConversion: (tripIds) => set((state) => { state.frequencyConvertTripIds = tripIds; }),
  clearFrequencyConversionRequest: () => set((state) => { state.frequencyConvertTripIds = null; }),
  proNudgeToast: null,
  setProNudgeToast: (toast) => set((state) => { state.proNudgeToast = toast; }),
  toggleRouteVisibility: (routeId) => set((state) => {
    const idx = state.hiddenRouteIds.indexOf(routeId);
    if (idx === -1) state.hiddenRouteIds.push(routeId);
    else state.hiddenRouteIds.splice(idx, 1);
  }),
  setHiddenRouteIds: (ids) => set((state) => { state.hiddenRouteIds = ids; }),
  toggleStopVisibility: (stopId) => set((state) => {
    const idx = state.hiddenStopIds.indexOf(stopId);
    if (idx === -1) state.hiddenStopIds.push(stopId);
    else state.hiddenStopIds.splice(idx, 1);
  }),
  setHiddenStopIds: (ids) => set((state) => { state.hiddenStopIds = ids; }),
  toggleRouteType: (routeType) => set((state) => {
    const idx = state.hiddenRouteTypes.indexOf(routeType);
    if (idx === -1) state.hiddenRouteTypes.push(routeType);
    else state.hiddenRouteTypes.splice(idx, 1);
  }),
  toggleShapeVisibility: (shapeId) => set((state) => {
    const idx = state.hiddenShapeIds.indexOf(shapeId);
    if (idx === -1) state.hiddenShapeIds.push(shapeId);
    else state.hiddenShapeIds.splice(idx, 1);
  }),
  setSidebarSection: (section) => set((state) => {
    state.sidebarSection = section;
    // Selecting a section is the user's intent to edit it — open the right rail.
    // Clearing the section closes it.
    state.rightRailOpen = section !== null;
    // "Place Stops on Map" and "Move Stop" only make sense while the Stops
    // panel is active — auto-exit when the user navigates away so the map
    // doesn't keep capturing clicks for a mode whose UI is no longer visible.
    if (section !== 'stops' && (state.mapMode === 'place_stop' || state.mapMode === 'move_stop')) {
      state.mapMode = 'select';
    }
    // A line-edit session is cancelled (nothing was applied, so nothing is
    // lost but the preview) when its Routes panel goes away.
    if (section !== 'routes' && state.mapMode === 'line_edit') {
      state.mapMode = 'select';
      state.lineEdit = null;
    }
    // edit_shape DELIBERATELY survives rail/section changes — Save / Cancel
    // are anchored on the map (MapView, next to the Editing banner) so the
    // user can close the rail, switch tabs, then come back. The earlier
    // "auto-discard on leave" + "queue confirm dialog" pendingNav scheme
    // was punishing the user for normal navigation.
    // The stop edit / create sub-panels are contextual to the user's current
    // flow — switching nav sections discards them so the new section's body
    // renders.
    state.editingStopId = null;
    // Same logic as editingStopId: leaving Calendars discards the open detail.
    if (section !== 'calendar') state.editingCalendarServiceId = null;
    // Same for the Flex Zones detail sub-panel.
    if (section !== 'flex') state.flexZoneDetailId = null;
    state.creatingStop = false;
    // Filter overlay on the map is only relevant while the Stops panel is
    // active; clear it when navigating elsewhere so other sections see the
    // full feed unmuted.
    if (section !== 'stops') state.mapStopFilter = null;
    // The Stop Analysis map overlay is scoped to its section — drop it on the
    // way out so balancing/intensity/accessibility highlights don't linger.
    if (section !== 'stop-analysis') state.stopAnalysisOverlay = null;
  }),
  setBottomPanelOpen: (open) => set((state) => { state.bottomPanelOpen = open; }),
  setBottomPanelMaximized: (v) => set((state) => { state.bottomPanelMaximized = v; }),
  toggleBottomPanelMaximized: () => set((state) => {
    state.bottomPanelMaximized = !state.bottomPanelMaximized;
    // Maximizing only makes sense with the panel open.
    if (state.bottomPanelMaximized) state.bottomPanelOpen = true;
  }),
  toggleBottomPanel: () => set((state) => { state.bottomPanelOpen = !state.bottomPanelOpen; }),
  setBottomPanelTab: (tab) => set((state) => { state.bottomPanelTab = tab; }),
  setMapMode: (mode) => set((state) => {
    state.mapMode = mode;
    if (state.lineEdit && mode !== lineEditMapMode(state.lineEdit)) {
      if (state.lineEdit.tool === 'vertices') state.editingShapeId = null;
      state.lineEdit = null;
    }
  }),
  setLineEdit: (session) => set((state) => {
    const prev = state.lineEdit;
    state.lineEdit = session;
    if (session) {
      state.mapMode = lineEditMapMode(session);
      // The vertex editor runs the edit_shape draw machinery, which keys off
      // editingShapeId.
      if (session.tool === 'vertices') state.editingShapeId = session.target.shapeId;
      else if (prev?.tool === 'vertices') state.editingShapeId = null;
    } else if (prev) {
      if (state.mapMode === lineEditMapMode(prev)) state.mapMode = 'select';
      if (prev.tool === 'vertices') state.editingShapeId = null;
    }
  }),
  setStopPlacementMode: (mode) => set((state) => { state.stopPlacementMode = mode; }),
  setStopPlacementDirection: (dir) => set((state) => { state.stopPlacementDirection = dir; }),
  setStopPlacementShapeId: (id) => set((state) => { state.stopPlacementShapeId = id; }),
  setStopsPanelShapeId: (id) => set((state) => { state.stopsPanelShapeId = id; }),
  setNextStopName: (name) => set((state) => { state.nextStopName = name; }),
  setTimetableDirectionId: (dir) => set((state) => { state.timetableDirectionId = dir; }),
  setTimetableServiceId: (id) => set((state) => { state.timetableServiceId = id; }),
  setTimetableShapeId: (id) => set((state) => { state.timetableShapeId = id; }),
  setTimetableArrDep: (stopId, on) => set((state) => {
    const has = state.timetableArrDepStops.includes(stopId);
    if (on && !has) state.timetableArrDepStops.push(stopId);
    else if (!on && has) state.timetableArrDepStops = state.timetableArrDepStops.filter((id) => id !== stopId);
  }),
  setTimetableRowActions: (v) => set((state) => { state.timetableRowActions = v; }),
  setTimetableHeadwayHints: (v) => set((state) => { state.timetableHeadwayHints = v; }),
  setTimetableSplitRatio: (v) => set((state) => { state.timetableSplitRatio = v; }),
  setTimetableOppositeOpen: (v) => set((state) => { state.timetableOppositeOpen = v; }),
  rememberRouteDirection: (routeId, pick) => set((state) => { state.routeDirections[routeId] = pick; }),
  selectRoute: (id) => set((state) => { state.selectedRouteId = id; }),
  selectStop: (id) => set((state) => { state.selectedStopId = id; }),
  selectTrip: (id) => set((state) => { state.selectedTripId = id; }),
  setDrawingRouteId: (id) => set((state) => { state.drawingRouteId = id; }),
  setDrawingNewRoute: (v) => set((state) => { state.drawingNewRoute = v; }),
  setEditingRouteId: (id) => set((state) => { state.editingRouteId = id; }),
  setEditingShapeId: (id) => set((state) => { state.editingShapeId = id; }),
  setEditingFlexZoneId: (id) => set((state) => { state.editingFlexZoneId = id; }),
  setFlexZoneDetailId: (id) => set((state) => { state.flexZoneDetailId = id; }),
  setEditingStopId: (id) => set((state) => {
    state.editingStopId = id;
    // Open each stop on its Details tab rather than wherever the last one left off.
    if (id) state.stopDetailTab = 'details';
  }),
  setEditingCalendarServiceId: (id) => set((state) => {
    state.editingCalendarServiceId = id;
    // Open each calendar on its Details tab rather than wherever the last one left off.
    if (id) state.calendarDetailTab = 'details';
  }),
  setCreatingStop: (creating) => set((state) => {
    state.creatingStop = creating;
    // Entering creating mode clears any open edit-stop sub-panel so the
    // user sees a fresh placement form, not someone else's properties.
    if (creating) state.editingStopId = null;
  }),
  setMapStopFilter: (filter) => set((state) => { state.mapStopFilter = filter; }),
  setSnapToRoad: (v) => set((state) => { state.snapToRoad = v; }),
  setLeftRailWidth: (w) => set((state) => { state.leftRailWidth = w; }),
  setRightRailOpen: (open) => set((state) => { state.rightRailOpen = open; }),
  setRightRailWidth: (w) => set((state) => { state.rightRailWidth = w; }),
  setRouteDetailTab: (tab) => set((state) => {
    state.routeDetailTab = tab;
    // A line-edit session is cancelled on tab change (its draft was never
    // applied). edit_shape stays alive across tab changes because Save /
    // Cancel are anchored on the map; the user can switch tabs freely.
    if (tab !== 'shapes' && state.mapMode === 'line_edit') {
      state.mapMode = 'select';
      state.lineEdit = null;
    }
  }),
  setPendingShapeEditId: (id) => set((state) => { state.pendingShapeEditId = id; }),
  setStopDetailTab: (tab) => set((state) => { state.stopDetailTab = tab; }),
  setCalendarDetailTab: (tab) => set((state) => { state.calendarDetailTab = tab; }),
  setStopAnalysisOverlay: (overlay) => set((state) => { state.stopAnalysisOverlay = overlay; }),
  setSelectedHolidayNames: (names) => set((state) => { state.selectedHolidayNames = names; }),
  setRouteDeleteConfirmId: (id) => set((state) => { state.routeDeleteConfirmId = id; }),
});
