import { useMemo, useState, type ReactElement } from 'react';
import { useStore } from '../../../store';
import type {
  ExtendParams,
  LineEditSession,
  SimplifyParams,
  TrimParams,
} from '../../../types/lineEdit';
import {
  cancelLineEdit,
  commitLineEdit,
  getLineEditTool,
  lineEditBlocker,
  lineEditImpact,
  lineEditIsStale,
  setLineEditParams,
  SIMPLIFY_MAX_M,
  SIMPLIFY_PRESETS_M,
  updateExtend,
} from '../../../services/lineEdit';
import { formatShortDistance } from '../../../utils/units';
import { Segmented } from '../../ui/Segmented';
import { lineEditTargetLabel } from './lineEditLabel';

/**
 * Shared top-of-map banner for every line-edit tool: names the tool and the
 * target shape, gives the tool's one-line instruction, and offers Cancel /
 * Done (Esc cancels, handled in MapView). Tool-specific inputs render in the
 * card underneath via TOOL_CONTROLS, followed by what Done will do to trips
 * and stops (lineEditImpact) — reported up front, never applied silently.
 */
export function LineEditBanner({ session }: { session: LineEditSession }) {
  const shapes = useStore((s) => s.shapes);
  const trips = useStore((s) => s.trips);
  const routes = useStore((s) => s.routes);
  const routeStops = useStore((s) => s.routeStops);
  const [error, setError] = useState<string | null>(null);

  const def = getLineEditTool(session.tool);
  const label = useMemo(
    () => lineEditTargetLabel(session.target, shapes, trips, routes),
    [session.target, shapes, trips, routes],
  );
  const blocker = lineEditBlocker(session, shapes);
  const stale = lineEditIsStale(session, shapes);
  const hasOutput = !!session.draft;
  // routeStops/trips are read so the impact text follows feed changes.
  const impact = useMemo(
    () => (hasOutput && !stale ? lineEditImpact(session) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, hasOutput, stale, trips, routeStops],
  );
  const Controls = TOOL_CONTROLS[session.tool];

  const onDone = () => {
    const r = commitLineEdit();
    setError(r.ok ? null : r.error);
  };

  return (
    <div
      className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-2 w-[min(92vw,600px)]"
      data-testid="line-edit-banner"
      // Clicks on the banner must never reach the map (a click there edits).
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <div className="bg-coral text-white px-4 py-2 rounded-full text-[13px] font-heading font-semibold shadow-md flex items-center gap-2 text-center">
          <div className="w-2 h-2 bg-white rounded-full animate-pulse shrink-0" />
          <span data-testid="line-edit-title">{def.name}: {label}</span>
        </div>
        <button
          onClick={cancelLineEdit}
          title="Leave without changing the feed (Esc)"
          className="px-4 py-2 bg-white text-warm-gray rounded-full text-[13px] font-heading font-bold shadow-md hover:bg-sand transition-colors border border-sand"
        >
          Cancel
        </button>
        <button
          onClick={onDone}
          disabled={blocker !== null}
          title={blocker ?? `Apply the ${def.name.toLowerCase()} (undo with ⌘Z afterwards)`}
          className="px-4 py-2 bg-coral text-white rounded-full text-[13px] font-heading font-bold shadow-md hover:bg-[#d4603a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-coral"
        >
          Done
        </button>
      </div>
      <div className="bg-white rounded-xl shadow-lg border border-sand px-3 py-2 flex flex-col items-center gap-2 max-w-full">
        <p className="text-xs text-dark-brown text-center" data-testid="line-edit-instructions">
          {stale ? blocker : def.instructions(session as never)}
        </p>
        {Controls && !stale && <Controls session={session} />}
        {blocker && !stale && hasOutput && (
          <p className="text-[11px] text-amber-800 text-center" data-testid="line-edit-blocker">{blocker}</p>
        )}
        {impact.length > 0 && (
          <ul className="text-[11px] text-brown bg-gold-light rounded-lg px-3 py-1.5 list-disc pl-6 space-y-0.5 max-w-full" data-testid="line-edit-impact">
            {impact.map((t, i) => <li key={i}>{t}</li>)}
          </ul>
        )}
        {error && <p role="alert" className="text-xs text-red-600 text-center">{error}</p>}
        <p className="text-[10px] text-warm-gray">
          <kbd className="px-1 py-0.5 bg-cream rounded">Esc</kbd> cancels · <kbd className="px-1 py-0.5 bg-cream rounded">⌘Z</kbd> steps back · nothing changes until Done
        </p>
      </div>
    </div>
  );
}

const Label = ({ children }: { children: string }) => (
  <span className="text-[10px] font-semibold text-warm-gray uppercase tracking-wide">{children}</span>
);

const smallBtn = 'px-2 py-1 bg-sand text-brown rounded text-[11px] font-semibold hover:bg-coral-light hover:text-coral transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

function TrimControls({ session }: { session: LineEditSession }) {
  const params = session.params as TrimParams;
  return (
    <div className="flex items-center gap-2">
      <Label>Keep</Label>
      <Segmented
        aria-label="Side to keep"
        value={params.keep === 'start' ? 0 : 1}
        onChange={(i) => setLineEditParams<'trim'>({ ...params, keep: i === 0 ? 'start' : 'end' })}
        options={['Start side', 'End side']}
      />
    </div>
  );
}

function ExtendControls({ session }: { session: LineEditSession }) {
  const p = session.params as ExtendParams;
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Label>From</Label>
      <Segmented
        aria-label="End to extend"
        value={p.end === 'start' ? 0 : 1}
        onChange={(i) => setLineEditParams<'extend'>(updateExtend(p, { end: i === 0 ? 'start' : 'end' }))}
        options={['Start', 'End']}
      />
      <Segmented
        aria-label="New segments"
        value={p.snap ? 1 : 0}
        onChange={(i) => setLineEditParams<'extend'>(updateExtend(p, { snap: i === 1 }))}
        options={['Straight', 'Snap to roads']}
      />
      <button
        className={smallBtn}
        disabled={p.waypoints.length === 0}
        onClick={() => setLineEditParams<'extend'>(updateExtend(p, { waypoints: p.waypoints.slice(0, -1) }))}
      >
        Remove last point
      </button>
    </div>
  );
}

function SimplifyControls({ session }: { session: LineEditSession }) {
  const p = session.params as SimplifyParams;
  const unitSystem = useStore((s) => s.unitSystem);
  const preset = SIMPLIFY_PRESETS_M.findIndex((x) => x.metres === p.toleranceM);
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Segmented
        aria-label="Simplify level"
        value={preset}
        onChange={(i) => setLineEditParams<'simplify'>({ toleranceM: SIMPLIFY_PRESETS_M[i].metres })}
        options={SIMPLIFY_PRESETS_M.map((x) => x.label)}
      />
      <label className="flex items-center gap-2 text-[11px] text-dark-brown">
        <Label>Tolerance</Label>
        <input
          type="range"
          min={1}
          max={SIMPLIFY_MAX_M}
          step={1}
          value={p.toleranceM}
          aria-label="Tolerance"
          onChange={(e) => setLineEditParams<'simplify'>({ toleranceM: Number(e.target.value) })}
          className="accent-coral w-28"
        />
        <span data-testid="simplify-tolerance">~{formatShortDistance(p.toleranceM, unitSystem)}</span>
      </label>
      <span className="text-[11px] text-warm-gray" data-testid="simplify-counts">
        {session.base.length} → {session.draft?.length ?? session.base.length} points
      </span>
    </div>
  );
}

const TOOL_CONTROLS: Partial<Record<LineEditSession['tool'], (p: { session: LineEditSession }) => ReactElement>> = {
  trim: TrimControls,
  extend: ExtendControls,
  simplify: SimplifyControls,
};
