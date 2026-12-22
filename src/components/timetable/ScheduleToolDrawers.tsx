import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Drawer } from '../ui/Drawer';
import { formatTimeShort, secondsToGtfsTime } from '../../utils/time';
import { speedUnit, type UnitSystem } from '../../utils/units';
import type { CopyPlan } from '../../services/schedule/tripTools';
import type { RunTimeMethod, RunTimePlan } from '../../services/schedule/runTimeTool';

const TIN = 'h-[30px] rounded-md border border-sand bg-white font-mono text-[12.5px] text-dark-brown px-2 text-center focus:outline-none focus:border-coral';
const TIN_NUM = `${TIN} w-[58px]`;
const BAD = 'border-red-400 focus:border-red-500';
const fmt = (sec: number) => formatTimeShort(secondsToGtfsTime(sec));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const minLabel = (s: number) => `${Math.round(s / 60)} min`;

/* ---------- ⧉ Copy (Duplicate + Repeat last trip, merged) ---------- */
export function CopyDrawer({
  scopeLabel, sourceCount, defaultOffsetMin, detectedHeadwayMin, getPreview, onApply, onCancel,
}: {
  /** "PURPLE-A-12" / "4 selected trips" / "all 17 Westbound trips". */
  scopeLabel: string;
  sourceCount: number;
  defaultOffsetMin: number;
  detectedHeadwayMin: number | null;
  getPreview: (copies: number, offsetMin: number) => CopyPlan;
  onApply: (copies: number, offsetMin: number) => void;
  onCancel: () => void;
}) {
  const [copiesText, setCopiesText] = useState('1');
  const [offsetText, setOffsetText] = useState(String(defaultOffsetMin));
  const copies = Number(copiesText);
  const offset = Number(offsetText);
  const preview = useMemo(() => getPreview(copies, offset), [getPreview, copies, offset]);
  const made = preview.ok ? preview.trips.length : 0;

  let count: ReactNode;
  if (!preview.ok) count = <span className="text-red-500">{preview.error}</span>;
  else {
    const s = preview.starts;
    count = `Adds ${plural(made, 'trip')} · ${s.length > 4 ? `${fmt(s[0])}, ${fmt(s[1])} … ${fmt(s[s.length - 1])}` : s.map(fmt).join(', ')}`;
  }
  return (
    <Drawer
      icon="⧉"
      iconClassName="bg-coral-light text-coral"
      title={`Copy ${scopeLabel}`}
      sub={sourceCount > 1
        ? 'Each copy repeats the whole set, shifted later by the interval. Copies are new, unblocked trips.'
        : 'Each copy is shifted later by the interval. Copies are new, unblocked trips.'}
      count={count}
      applyLabel={preview.ok ? `Add ${plural(made, 'trip')}` : 'Copy'}
      canApply={preview.ok}
      onApply={() => onApply(copies, offset)}
      onCancel={onCancel}
    >
      <input aria-label="Copies" autoFocus className={`${TIN_NUM} ${Number.isInteger(copies) && copies >= 1 ? '' : BAD}`} type="number" min={1} value={copiesText} onChange={(e) => setCopiesText(e.target.value)} />
      <span>{copies === 1 ? 'copy' : 'copies'}, each</span>
      <input aria-label="Interval (minutes)" className={`${TIN_NUM} ${offset > 0 ? '' : BAD}`} type="number" min={1} value={offsetText} onChange={(e) => setOffsetText(e.target.value)} />
      <span>min after the last</span>
      {detectedHeadwayMin != null && (
        <span className="text-warm-gray">(this pattern mostly runs every {detectedHeadwayMin} min)</span>
      )}
    </Drawer>
  );
}

/* ---------- ⏱ Run time (one tool, three methods) ---------- */

export interface RunTimePreview {
  plan: RunTimePlan;
  /** Block overlaps the change would create. */
  newOverlaps: number;
  shortestLayoverBefore: number | null;
  shortestLayoverAfter: number | null;
  minLayoverSecs: number;
}

export function RunTimeDrawer({
  scopeLabel, otherDaysCount, otherDaysLabel, lengthM, unitSystem, roadReady, roadFailed, roadMin,
  getPreview, onApply, onCancel,
}: {
  /** "12 Weekday Westbound trips" / "4 selected trips". */
  scopeLabel: string;
  /** Same-pattern trips on other day types (opt-in). 0 hides the option. */
  otherDaysCount: number;
  otherDaysLabel: string;
  lengthM: number;
  unitSystem: UnitSystem;
  roadReady: boolean;
  roadFailed: boolean;
  /** The road-network end-to-end estimate for the full pattern, minutes. */
  roadMin: number | null;
  getPreview: (args: { method: RunTimeMethod; targetSecs: number; overwrite: boolean; otherDays: boolean }) => RunTimePreview;
  onApply: (args: { method: RunTimeMethod; targetSecs: number; overwrite: boolean; otherDays: boolean }) => void;
  onCancel: () => void;
}) {
  const [method, setMethod] = useState<RunTimeMethod>('road');
  const [minText, setMinText] = useState('');
  const [speedText, setSpeedText] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [otherDays, setOtherDays] = useState(false);

  const minutes = Number(minText);
  const speed = Number(speedText);
  const targetSecs = method === 'total'
    ? (Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) * 60 : 0)
    : method === 'speed'
      ? (speed > 0 && lengthM > 0 ? Math.max(60, Math.round(((lengthM / (unitSystem === 'metric' ? 1000 : 1609.344)) / speed) * 60) * 60) : 0)
      : 0;
  const args = { method, targetSecs, overwrite, otherDays };
  const preview = useMemo(
    () => (method === 'road' && !roadReady ? null : getPreview(args)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [method, targetSecs, overwrite, otherDays, roadReady, getPreview],
  );
  // Seed the minutes field from the current median the first time it is known.
  useEffect(() => {
    if (minText === '' && preview?.plan.oldRun) setMinText(String(Math.round(preview.plan.oldRun.median / 60)));
  }, [preview, minText]);

  const plan = preview?.plan;
  const n = plan ? plan.changed.length : 0;
  let count: ReactNode;
  if (method === 'road' && roadFailed) count = <span className="text-red-500">Couldn&rsquo;t reach the road network. Try again, or use total minutes.</span>;
  else if (!preview) count = 'Estimating from the road network…';
  else if (!plan!.ok) count = <span className="text-red-500">{plan!.error}</span>;
  else {
    const o = plan!.oldRun, nw = plan!.newRun;
    const span = (r: { min: number; max: number; median: number }) => (r.min === r.max ? minLabel(r.median) : `${minLabel(r.median)} (${Math.round(r.min / 60)}–${Math.round(r.max / 60)})`);
    count = `Run time ${o ? span(o) : '—'} → ${nw ? span(nw) : '—'} · re-times ${plural(n, 'trip')}`;
  }
  const notes: ReactNode[] = [];
  if (plan?.ok) {
    if (plan.skippedHandEdited.length) notes.push(<span key="h" className="text-amber-800">{plural(plan.skippedHandEdited.length, 'hand-edited trip')} kept as typed.</span>);
    if (plan.skippedNoTimes.length) notes.push(<span key="t">{plural(plan.skippedNoTimes.length, 'trip')} {plan.skippedNoTimes.length === 1 ? 'has' : 'have'} no run time to scale; use Road network for {plan.skippedNoTimes.length === 1 ? 'it' : 'them'}.</span>);
    if (plan.unchanged.length) notes.push(<span key="u">{plural(plan.unchanged.length, 'trip')} already at this run time.</span>);
    if (preview!.newOverlaps > 0) notes.push(<span key="o" className="text-red-600">⚠ Creates {plural(preview!.newOverlaps, 'block conflict')}; blocks are kept as they are (see Blocks).</span>);
    const a = preview!.shortestLayoverAfter, b = preview!.shortestLayoverBefore;
    if (a != null && a !== b) {
      notes.push(<span key="l" className={a < preview!.minLayoverSecs ? 'text-red-600' : ''}>Shortest layover {b != null ? `${minLabel(b)} → ` : 'becomes '}{minLabel(a)}.</span>);
    }
  }

  const label = otherDays ? `${scopeLabel} + ${otherDaysCount} on ${otherDaysLabel}` : scopeLabel;
  return (
    <Drawer
      icon="⏱"
      iconClassName="bg-teal-light text-teal"
      title={`Run time: ${label}`}
      sub="Start times never move; each trip's end (and the stops between) follow. Total and speed keep each trip's own spacing between stops."
      count={count}
      applyLabel={plan?.ok && n > 0 ? `Re-time ${plural(n, 'trip')}` : 'Re-time'}
      canApply={!!plan?.ok && n > 0}
      onApply={() => onApply(args)}
      onCancel={onCancel}
    >
      {(['road', 'total', 'speed'] as RunTimeMethod[]).map((m) => (
        <label key={m} className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="radio" className="accent-coral" checked={method === m} onChange={() => setMethod(m)} />
          {m === 'road' ? `Road network${roadMin != null ? ` (${roadMin} min)` : ''}` : m === 'total' ? 'Total minutes' : 'Average speed'}
        </label>
      ))}
      {method === 'total' && (
        <>
          <input aria-label="Run time (minutes)" className={`${TIN_NUM} ${targetSecs > 0 ? '' : BAD}`} type="number" min={1} value={minText} onChange={(e) => setMinText(e.target.value)} />
          <span>min end to end</span>
        </>
      )}
      {method === 'speed' && (
        <>
          <input aria-label="Average speed" className={`${TIN_NUM} ${targetSecs > 0 ? '' : BAD}`} type="number" min={1} step="any" value={speedText} onChange={(e) => setSpeedText(e.target.value)} />
          <span>{speedUnit(unitSystem)}{targetSecs > 0 ? ` → ${minLabel(targetSecs)}` : ''}</span>
        </>
      )}
      <span className="basis-full h-0" />
      {otherDaysCount > 0 && (
        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[12.5px]">
          <input type="checkbox" className="accent-coral" checked={otherDays} onChange={(e) => setOtherDays(e.target.checked)} />
          Also {otherDaysLabel} ({plural(otherDaysCount, 'trip')} on this pattern)
        </label>
      )}
      {(plan?.skippedHandEdited.length || (overwrite && plan?.ok)) ? (
        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[12.5px]">
          <input type="checkbox" className="accent-coral" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          Overwrite hand-edited trips too
        </label>
      ) : null}
      {notes.length > 0 && <span className="basis-full flex flex-wrap gap-x-3 text-[11.5px] text-warm-gray">{notes}</span>}
    </Drawer>
  );
}

/* ---------- 📅 Day type (move or copy the scope to another service) ---------- */
export function DayTypeDrawer({
  scopeLabel, currentServiceId, services, getClashes, onApply, onCancel,
}: {
  scopeLabel: string;
  currentServiceId: string;
  services: { serviceId: string; label: string }[];
  /** Departures that already run on the target at the same time (same pattern). */
  getClashes: (targetServiceId: string) => number;
  onApply: (targetServiceId: string, action: 'move' | 'copy') => void;
  onCancel: () => void;
}) {
  const others = services.filter((s) => s.serviceId !== currentServiceId);
  const [target, setTarget] = useState(others[0]?.serviceId ?? '');
  const [action, setAction] = useState<'move' | 'copy'>('copy');
  const clashes = target ? getClashes(target) : 0;
  const tLabel = others.find((s) => s.serviceId === target)?.label ?? target;
  const count = !target
    ? <span className="text-red-500">Add another service day in Calendars first.</span>
    : clashes > 0
      ? <span className="text-red-500">{plural(clashes, 'trip')} would leave at the same time as a trip already on {tLabel}.</span>
      : `${action === 'move' ? 'Moves' : 'Copies'} ${scopeLabel} to ${tLabel}`;
  return (
    <Drawer
      icon="📅"
      iconClassName="bg-gold-light text-[#b8860b]"
      title={`Day type: ${scopeLabel}`}
      sub="Copy is the usual start for another day: copy, then thin the copy. Copies are new, unblocked trips."
      count={count}
      applyLabel={`${action === 'move' ? 'Move' : 'Copy'} to ${tLabel || '…'}`}
      canApply={!!target && clashes === 0}
      onApply={() => onApply(target, action)}
      onCancel={onCancel}
    >
      <label className="inline-flex items-center gap-1.5 cursor-pointer">
        <input type="radio" className="accent-coral" checked={action === 'copy'} onChange={() => setAction('copy')} /> Copy
      </label>
      <label className="inline-flex items-center gap-1.5 cursor-pointer">
        <input type="radio" className="accent-coral" checked={action === 'move'} onChange={() => setAction('move')} /> Move
      </label>
      <span>to</span>
      <select aria-label="Target day type" value={target} onChange={(e) => setTarget(e.target.value)}
        className="h-[30px] rounded-md border border-sand bg-white text-xs px-1.5 focus:outline-none focus:border-coral">
        {others.map((s) => <option key={s.serviceId} value={s.serviceId}>{s.label}</option>)}
      </select>
    </Drawer>
  );
}
