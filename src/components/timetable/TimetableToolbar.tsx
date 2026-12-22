import { useRef, useState } from 'react';
import type { Route, Shape } from '../../types/gtfs';
import { directionName } from '../../utils/constants';
import { type ShapePattern, twoPatternLabels } from '../ui/shapePatterns';
import { PatternSelector } from '../ui/ShapePatternSelector';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import type { ServiceOption } from '../../services/serviceIds';
import { Segmented } from '../ui/Segmented';
import { useDismiss } from './timetableGridHelpers';

export type ToolId = 'build' | 'copy' | 'shift' | 'runtime' | 'daytype' | 'delete' | 'removeall';

interface ToolbarProps {
  route: Route;
  routes: Route[];
  shapes: Shape[];
  /** Service picker options: calendar.txt ∪ calendar_dates.txt (serviceOptions). */
  services: ServiceOption[];
  selectedRouteId: string | null;
  activeServiceId: string | null;
  patterns: ShapePattern[];
  effectiveShapeId: string | null;
  directionId: 0 | 1;
  tripCount: number;
  /** Honest departure build-out note ("· K freq → M departures") shown after the
   *  trip count when a frequency template is in scope; null otherwise (item #8). */
  departureNote?: string | null;
  /** Trips the danger "Remove all trips" would clear — both directions when the
   *  Both split is open, so a companion-only direction isn't trapped. */
  removeAllCount: number;
  oppositeOpen: boolean;
  onSelectRoute: (id: string | null) => void;
  onSelectService: (id: string) => void;
  onSelectPattern: (p: ShapePattern) => void;
  onSelectDirection: (d: 0 | 1) => void;
  onSetOpposite: (v: boolean) => void;
  /** Route-level flip of every trip's direction_id (0↔1). Disabled with no trips. */
  canSwapDirections: boolean;
  onSwapDirections: () => void;
  onEditStops: () => void;
  onTool: (id: ToolId) => void;
  /** Trips ticked in the grid (either pane). Every trip tool acts on them, or
   *  on all trips in view (`scopeCount`) when none are ticked (F11). */
  selectedCount: number;
  scopeCount: number;
  onClearSelection: () => void;
  /** Route totals for this day type: buses (at the minimum layover), revenue
   *  hours per day, annual cost of the whole route (F22). */
  summary?: { vehicles: number; revHoursPerDay: number; annualCost: number } | null;
}

/** Cell-semantics popover behind the "?" in the trip count — replaces the
 *  always-on legend sentence (HANDOFF §1). */
function HintPopover() {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  useDismiss(popRef, () => setOpen(false), '[data-hint-trigger]');
  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left - 150, window.innerWidth - 356)) });
    }
    setOpen((v) => !v);
  };
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-hint-trigger
        onClick={toggle}
        title="How cells work"
        aria-label="How cells work"
        className="w-[17px] h-[17px] flex items-center justify-center rounded-full border border-sand bg-white text-warm-gray text-[10px] font-bold hover:border-coral hover:text-[#d4603a]"
      >
        ?
      </button>
      {open && (
        <div
          ref={popRef}
          className="fixed z-[70] w-[340px] max-w-[calc(100vw-24px)] p-4 bg-white border border-sand rounded-xl shadow-[0_8px_28px_rgba(61,46,34,0.18)] text-[12.5px] leading-relaxed text-brown"
          style={{ top: pos.top, left: pos.left }}
        >
          <div className="flex items-start gap-2.5">
            <code className="shrink-0 min-w-[38px] text-center font-mono text-[11px] bg-cream px-1.5 py-px rounded">07:46</code>
            <span>Type a time to set it — <b>Enter</b> or <b>Tab</b> commits.</span>
          </div>
          <div className="flex items-start gap-2.5 mt-2">
            <code className="shrink-0 min-w-[38px] text-center font-mono text-[11px] bg-cream px-1.5 py-px rounded">·</code>
            <span>Leave a served stop <b>blank</b> for &ldquo;served, time interpolated.&rdquo;</span>
          </div>
          <div className="flex items-start gap-2.5 mt-2">
            <code className="shrink-0 min-w-[38px] text-center font-mono text-[11px] bg-cream px-1.5 py-px rounded">SKIP</code>
            <span>Hover a cell and click <span className="text-red-500">×</span> to skip the stop; click the chip to restore it.</span>
          </div>
          <div className="flex items-start gap-2.5 mt-2">
            <span className="shrink-0 min-w-[38px] text-center text-coral">◆</span>
            <span>Coral columns are <b>timepoints</b> (published times).</span>
          </div>
        </div>
      )}
    </>
  );
}

/** Direction / trip-pattern control — pure SELECTION now that split is its own
 *  button (HANDOFF §3, revised): 3+ patterns → dropdown; 2 → segmented
 *  [dir | dir]; 1 → static label; 0 → the shapeless direction toggle. Choosing a
 *  direction never touches the split. */
function DirectionControl({
  route, shapes, patterns, effectiveShapeId, directionId,
  onSelectPattern, onSelectDirection,
}: Pick<ToolbarProps,
  'route' | 'shapes' | 'patterns' | 'effectiveShapeId' | 'directionId' |
  'onSelectPattern' | 'onSelectDirection'>) {
  if (patterns.length >= 3) {
    return (
      <PatternSelector
        patterns={patterns}
        selectedShapeId={effectiveShapeId}
        route={route}
        shapes={shapes}
        onChange={onSelectPattern}
        className="appearance-none h-[30px] pl-2.5 pr-7 rounded-md border border-sand bg-white shadow-sm font-heading font-bold text-xs text-dark-brown cursor-pointer hover:border-coral focus:outline-none focus:border-coral max-w-[200px] shrink-0"
      />
    );
  }

  if (patterns.length === 2) {
    const selectedIdx = Math.max(0, patterns.findIndex((p) => p.shapeId === effectiveShapeId));
    // Two shapes in the SAME direction (a branch / variant) would both read as
    // the direction name, so twoPatternLabels names them by shape instead.
    const labels = twoPatternLabels(patterns, route, shapes);
    return (
      <Segmented
        value={selectedIdx}
        options={labels}
        aria-label="Direction"
        onChange={(i) => onSelectPattern(patterns[i])}
      />
    );
  }

  if (patterns.length === 1) {
    return (
      <span className="text-xs font-semibold text-brown whitespace-nowrap shrink-0">
        {directionName(route, patterns[0].directionId)}
      </span>
    );
  }

  // Shapeless in-progress route (0 patterns) — direction-only toggle.
  return (
    <Select
      value={String(directionId)}
      onChange={(v) => onSelectDirection(Number(v) as 0 | 1)}
      options={[
        { id: '0', name: directionName(route, 0) },
        { id: '1', name: directionName(route, 1) },
      ]}
      aria-label="Direction"
    />
  );
}

/** Standalone split-view toggle (HANDOFF §3, revised): opens/closes the
 *  side-by-side companion pane. Enabled only when the route has ≥2 patterns to
 *  compare; otherwise shown DISABLED (not hidden) with a teaching tooltip. */
function SplitViewButton({
  patterns, oppositeOpen, onSetOpposite,
}: Pick<ToolbarProps, 'patterns' | 'oppositeOpen' | 'onSetOpposite'>) {
  const canSplit = patterns.length >= 2;
  return (
    <button
      type="button"
      disabled={!canSplit}
      onClick={() => onSetOpposite(!oppositeOpen)}
      aria-pressed={canSplit && oppositeOpen}
      title={canSplit
        ? 'Split view — compare two directions side by side'
        : 'This route has only one direction — add another to compare'}
      className={`shrink-0 inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-md border font-heading font-bold text-xs ${
        !canSplit
          ? 'bg-white border-sand text-warm-gray/40 cursor-not-allowed'
          : oppositeOpen
            ? 'bg-coral-light border-coral text-[#d4603a]'
            : 'bg-white border-sand text-warm-gray hover:border-coral hover:text-[#d4603a]'
      }`}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="1.5" />
        <line x1="12" y1="4" x2="12" y2="20" />
      </svg>
      Split View
    </button>
  );
}

/** Overflow ⋯ menu for the rare, destructive "Remove all trips". */
function MoreMenu({ removeAllCount, onRemoveAll }: { removeAllCount: number; onRemoveAll: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  useDismiss(ref, () => setOpen(false), '[data-more-trigger]');
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-more-trigger
        aria-label="More trip tools"
        title="More trip tools"
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          if (r) setPos({ top: r.bottom + 4, left: Math.max(8, r.right - 200) });
          setOpen((v) => !v);
        }}
        className="shrink-0 h-[30px] w-[30px] rounded-md border border-sand bg-white text-warm-gray hover:border-coral hover:text-[#d4603a]"
      >
        ⋯
      </button>
      {open && (
        <div ref={ref} role="menu" className="fixed z-[80] w-[200px] p-1.5 bg-white border border-sand rounded-xl shadow-[0_8px_28px_rgba(61,46,34,0.18)]" style={pos}>
          <button
            type="button"
            role="menuitem"
            disabled={removeAllCount === 0}
            onClick={() => { setOpen(false); onRemoveAll(); }}
            className="w-full text-left px-2.5 py-2 rounded-md text-xs text-red-500 hover:bg-red-50 disabled:opacity-45"
          >
            Remove all trips{removeAllCount ? ` (${removeAllCount})` : ''}…
          </button>
        </div>
      )}
    </>
  );
}

/** Two-row timetable header (HANDOFF §1): row 1 is context + view (route,
 *  service, direction/split, trip count + "?", Edit Stops); row 2 is "Trip
 *  tools" (Build schedule, then Copy / Shift / Run time / Day type / Delete on the selection, and Remove
 *  all trips). Both rows scroll horizontally on narrow viewports so every
 *  control stays reachable at 390px. */
export function TimetableToolbar(props: ToolbarProps) {
  const {
    route, routes, shapes, services, activeServiceId, patterns, effectiveShapeId,
    directionId, tripCount, departureNote, removeAllCount, oppositeOpen,
    onSelectRoute, onSelectService, onSelectPattern, onSelectDirection, onSetOpposite,
    canSwapDirections, onSwapDirections, onEditStops, onTool, selectedCount, scopeCount, onClearSelection, summary,
  } = props;
  const n = selectedCount > 0 ? selectedCount : scopeCount;
  const scopeWord = selectedCount > 0 ? `${n} trip${n === 1 ? '' : 's'}` : n === 1 ? 'the trip' : `all ${n} trips`;
  const money = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000)}k`);

  return (
    <div className="shrink-0">
      {/* Row 1 — context & view */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-sand overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Select
          value={route.route_id}
          onChange={(v) => onSelectRoute(v || null)}
          options={routes.map((r) => ({ id: r.route_id, name: r.route_short_name || r.route_long_name || r.route_id }))}
          aria-label="Route"
        />
        {services.length > 0 && (
          <Select
            value={activeServiceId || ''}
            onChange={onSelectService}
            options={services.map((o) => ({ id: o.serviceId, name: o.label }))}
            aria-label="Service pattern"
          />
        )}
        <DirectionControl
          route={route}
          shapes={shapes}
          patterns={patterns}
          effectiveShapeId={effectiveShapeId}
          directionId={directionId}
          onSelectPattern={onSelectPattern}
          onSelectDirection={onSelectDirection}
        />
        <SplitViewButton
          patterns={patterns}
          oppositeOpen={oppositeOpen}
          onSetOpposite={onSetOpposite}
        />
        <button
          type="button"
          onClick={onSwapDirections}
          disabled={!canSwapDirections}
          title="Swap inbound/outbound — flips every trip's direction on this route"
          aria-label="Swap directions"
          className={`shrink-0 inline-flex items-center justify-center h-[30px] w-[34px] rounded-md border ${
            canSwapDirections ? 'bg-white border-sand text-warm-gray hover:border-coral hover:text-[#d4603a]' : 'bg-white border-sand text-warm-gray/40 cursor-not-allowed'
          }`}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 4v16M8 4L5 7M8 4l3 3M16 20V4M16 20l-3-3M16 20l3-3" />
          </svg>
        </button>
        <span className="inline-flex items-center gap-1.5 text-[12.5px] text-warm-gray whitespace-nowrap">
          {tripCount} trips{departureNote ? ` ${departureNote}` : ''}
          {summary && (
            <span title="This route on this day type: buses needed at the minimum layover, revenue hours, and the whole route's annual cost (Costs panel model)">
              · {summary.vehicles} bus{summary.vehicles === 1 ? '' : 'es'} · {summary.revHoursPerDay.toFixed(1)} rev h/day · {money(summary.annualCost)}/yr
            </span>
          )}
          <HintPopover />
        </span>
        <span className="flex-1 min-w-[12px]" />
        <Button variant="ghost" onClick={onEditStops} title="Add or reorder this route's stops">
          <span>Edit Stops</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={3.25}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 6h12v12" />
            <path d="M6 18 18 6" />
          </svg>
        </Button>
      </div>

      {/* Row 2 — Trip tools. One selection model (F11): every tool acts on
          the ticked trips, or on all trips in view when none are ticked, and
          its label says which. Delete needs a selection (select-all is one
          checkbox away); Remove all lives in the overflow menu. */}
      <div className="flex items-center gap-2 px-3 py-[7px] border-b border-sand bg-cream overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Button variant="primary" icon="✨" title="Lay out trips from a first departure, headway and end; re-run to add or replace trips in a time window" onClick={() => onTool('build')}>
          Build schedule…
        </Button>
        <span className="w-px h-[18px] bg-sand shrink-0" aria-hidden="true" />
        <span className="font-body text-[11.5px] text-warm-gray whitespace-nowrap">
          {selectedCount > 0 ? `${selectedCount} selected` : scopeCount > 0 ? 'None selected: tools act on every trip in view' : 'No trips yet'}
        </span>
        {selectedCount > 0 && (
          <button
            type="button"
            onClick={onClearSelection}
            title="Clear the trip selection"
            className="shrink-0 font-heading font-bold text-[11.5px] text-warm-gray underline underline-offset-2 hover:text-[#d4603a] whitespace-nowrap"
          >
            Clear
          </button>
        )}
        <Button variant="secondary" icon="⧉" disabled={n === 0} title="Copy trips at an interval (count and minutes)" onClick={() => onTool('copy')}>
          Copy {scopeWord}…
        </Button>
        <Button variant="secondary" icon="⇆" disabled={n === 0} title="Move every stop time earlier or later" onClick={() => onTool('shift')}>
          Shift {scopeWord}…
        </Button>
        <Button variant="secondary" icon="⏱" disabled={n === 0} title="Road network, total minutes or average speed; start times stay put" onClick={() => onTool('runtime')}>
          Run time: {scopeWord}…
        </Button>
        <Button variant="secondary" icon="📅" disabled={n === 0} title="Copy or move to another day type" onClick={() => onTool('daytype')}>
          Day type…
        </Button>
        <Button
          variant="ghost"
          danger
          disabled={selectedCount === 0}
          title={selectedCount > 0 ? 'Delete the ticked trips (Undo is right after)' : 'Tick trips to delete them; the header box selects every trip in the pane'}
          onClick={() => onTool('delete')}
        >
          {selectedCount > 0 ? `Delete ${selectedCount} trip${selectedCount === 1 ? '' : 's'}` : 'Delete…'}
        </Button>
        <span className="flex-1 min-w-[8px]" />
        <MoreMenu removeAllCount={removeAllCount} onRemoveAll={() => onTool('removeall')} />
      </div>
    </div>
  );
}
