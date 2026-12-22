import { useMemo, useState, type ReactElement } from 'react';
import { useStore } from '../../../store';
import type {
  CombineParams,
  DuplicateParams,
  ExtendParams,
  LineEditSession,
  SimplifyParams,
  SplitParams,
  TrimParams,
} from '../../../types/lineEdit';
import {
  addCombinePart,
  cancelLineEdit,
  combineCandidates,
  combineGaps,
  commitLineEdit,
  flipCombinePart,
  getLineEditTool,
  JOIN_TOLERANCE_M,
  lineEditBlocker,
  lineEditImpact,
  lineEditIsStale,
  moveCombinePart,
  removeCombinePart,
  setCombineGapMode,
  setLineEditParams,
  SIMPLIFY_MAX_M,
  SIMPLIFY_PRESETS_M,
  updateExtend,
} from '../../../services/lineEdit';
import { deriveRouteShapeIds } from '../../../services/routeShapes';
import { formatShortDistance } from '../../../utils/units';
import { Segmented } from '../../ui/Segmented';
import { shapeEditLabel } from '../shapeEditLabel';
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
  const hasOutput = !!session.draft || session.created.length > 0 || session.removed.length > 0;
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

function SplitControls({ session }: { session: LineEditSession }) {
  const p = session.params as SplitParams;
  return (
    <div className="flex items-center gap-2">
      <Label>Shape id + trips stay on</Label>
      <Segmented
        aria-label="Part that keeps the shape id and its trips"
        value={p.originalKeeps === 'first' ? 0 : 1}
        onChange={(i) => setLineEditParams<'split'>({ ...p, originalKeeps: i === 0 ? 'first' : 'second' })}
        options={['Part 1', 'Part 2']}
      />
    </div>
  );
}

function DuplicateControls({ session }: { session: LineEditSession }) {
  const p = session.params as DuplicateParams;
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-dark-brown">
      <label className="flex items-center gap-1.5 cursor-pointer select-none">
        <input
          type="checkbox"
          className="accent-coral"
          checked={p.reverse}
          onChange={(e) => setLineEditParams<'duplicate'>({ ...p, reverse: e.target.checked })}
        />
        Reverse the copy (trip direction unchanged)
      </label>
      <label className={`flex items-center gap-1.5 select-none ${p.stopCount === 0 ? 'opacity-50' : 'cursor-pointer'}`}>
        <input
          type="checkbox"
          className="accent-coral"
          checked={p.copyStops && p.stopCount > 0}
          disabled={p.stopCount === 0}
          onChange={(e) => setLineEditParams<'duplicate'>({ ...p, copyStops: e.target.checked })}
        />
        Copy stops{p.stopCount > 0 ? ` (${p.stopCount})` : ' (none)'}
      </label>
    </div>
  );
}

function CombineControls({ session }: { session: LineEditSession }) {
  const p = session.params as CombineParams;
  const shapes = useStore((s) => s.shapes);
  const trips = useStore((s) => s.trips);
  const routes = useStore((s) => s.routes);
  const routeStops = useStore((s) => s.routeStops);
  const unitSystem = useStore((s) => s.unitSystem);
  const gaps = combineGaps(p.parts);
  const open = gaps.map((g, i) => ({ g, i })).filter((x) => x.g > JOIN_TOLERANCE_M);
  const routeShapeIds = useMemo(
    () => (session.target.routeId
      ? deriveRouteShapeIds(session.target.routeId, trips, routeStops, shapes)
      : shapes.map((s) => s.shape_id)),
    [session.target.routeId, trips, routeStops, shapes],
  );
  const candidates = combineCandidates(shapes, p, routeShapeIds);
  const removable = p.parts.filter((x) => x.shapeId !== session.target.shapeId && x.refs === 0).length;
  const name = (id: string) => shapeEditLabel(id, shapes, trips, routes) ?? id;
  const set = (next: CombineParams) => setLineEditParams<'combine'>(next);

  return (
    <div className="flex flex-col items-stretch gap-1.5 w-full text-[11px] text-dark-brown">
      <ol className="flex flex-col gap-1" data-testid="combine-parts">
        {p.parts.map((part, i) => (
          <li key={part.shapeId} className="flex items-center gap-1.5 bg-cream rounded px-2 py-1">
            <span className="font-bold w-4 text-center">{i + 1}</span>
            <span className="flex-1 truncate" title={part.shapeId}>
              {name(part.shapeId)}{part.shapeId === session.target.shapeId ? ' (result)' : ''}{part.flip ? ' · reversed' : ''}
            </span>
            {i > 0 && gaps[i - 1] > JOIN_TOLERANCE_M && (
              <span className="text-amber-800" title="Gap from the previous line's end">
                gap {formatShortDistance(gaps[i - 1], unitSystem)}
              </span>
            )}
            <button className={smallBtn} aria-label={`Move line ${i + 1} up`} disabled={i === 0} onClick={() => set(moveCombinePart(p, i, -1))}>↑</button>
            <button className={smallBtn} aria-label={`Move line ${i + 1} down`} disabled={i === p.parts.length - 1} onClick={() => set(moveCombinePart(p, i, 1))}>↓</button>
            <button className={smallBtn} aria-label={`Reverse line ${i + 1}`} title="Join this line the other way round" onClick={() => set(flipCombinePart(p, i))}>⇄</button>
            {part.shapeId !== session.target.shapeId && (
              <button className={smallBtn} aria-label={`Remove line ${i + 1}`} onClick={() => set(removeCombinePart(p, part.shapeId))}>×</button>
            )}
          </li>
        ))}
      </ol>
      {candidates.length > 0 && (
        <select
          aria-label="Add a line"
          value=""
          onChange={(e) => {
            const sh = shapes.find((s) => s.shape_id === e.target.value);
            if (sh) set(addCombinePart(p, sh, { trips, routeStops }));
          }}
          className="border border-sand rounded px-2 py-1 bg-white"
        >
          <option value="">Add a line from this route…</option>
          {candidates.map((s) => <option key={s.shape_id} value={s.shape_id}>{name(s.shape_id)}</option>)}
        </select>
      )}
      {open.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Label>{`Bridge ${open.length === 1 ? 'the gap' : `${open.length} gaps`}`}</Label>
          <Segmented
            aria-label="Bridge gaps with"
            value={p.gapMode === 'straight' ? 0 : p.gapMode === 'snap' ? 1 : -1}
            onChange={(i) => set(setCombineGapMode(p, i === 0 ? 'straight' : 'snap'))}
            options={['Straight connector', 'Snap to roads']}
          />
        </div>
      )}
      {removable > 0 && (
        <label className="flex items-center justify-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            className="accent-coral"
            checked={p.removeJoined}
            onChange={(e) => set({ ...p, removeJoined: e.target.checked })}
          />
          Delete the {removable === 1 ? 'joined line' : `${removable} joined lines`} nothing else uses
        </label>
      )}
    </div>
  );
}

const TOOL_CONTROLS: Partial<Record<LineEditSession['tool'], (p: { session: LineEditSession }) => ReactElement>> = {
  trim: TrimControls,
  extend: ExtendControls,
  simplify: SimplifyControls,
  split: SplitControls,
  duplicate: DuplicateControls,
  combine: CombineControls,
};
