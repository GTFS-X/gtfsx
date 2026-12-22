import { type ReactNode, useMemo, useState } from 'react';
import { Drawer } from '../ui/Drawer';
import { checkFrequencyDrawer, frequencyTimeLabel, headwayMinutesInput, parseHeadwayMinutes, parseShiftMinutes } from './timetableGridHelpers';
import { windowDepartureCount, type FrequencyWindow } from '../../services/frequencyExpansion';

const TIN = 'h-[30px] rounded-md border border-sand bg-white font-mono text-[12.5px] text-dark-brown px-2 text-center focus:outline-none focus:border-coral';
const TIN_TIME = `${TIN} w-[74px]`;
const TIN_NUM = `${TIN} w-[54px]`;

/* ---------- ⏲ Edit frequency windows ---------- */
// Windows hold the typed text while editing; checkFrequencyDrawer normalizes
// (and rejects garbage) for validation and on Apply.
const DEFAULT_WINDOW: FrequencyWindow = { start_time: '06:00', end_time: '22:00', headway_secs: 1800, exact_times: 0 };

export function FrequencyDrawer({
  ctx, tripId, initialWindows, onApply, onCancel,
}: {
  ctx: string;
  tripId: string;
  initialWindows: FrequencyWindow[];
  onApply: (windows: FrequencyWindow[]) => void;
  onCancel: () => void;
}) {
  // Seeded once per mount; the parent keys this drawer on the trip id so
  // switching trips re-seeds instead of carrying one trip's windows to another.
  const [windows, setWindows] = useState<FrequencyWindow[]>(
    () => (initialWindows.length
      ? initialWindows.map((w) => ({ ...w, start_time: frequencyTimeLabel(w.start_time), end_time: frequencyTimeLabel(w.end_time) }))
      : [{ ...DEFAULT_WINDOW }]),
  );
  const check = checkFrequencyDrawer(windows);
  const departures = windowDepartureCount(check.normalized.filter((_, i) => !check.errors[i].badTime));
  const empty = windows.length === 0;

  const setW = (i: number, patch: Partial<FrequencyWindow>) =>
    setWindows((ws) => ws.map((w, k) => (k === i ? { ...w, ...patch } : w)));

  const count = empty
    ? <span className="text-amber-600 font-normal">Removes the frequency — {tripId} becomes a plain single trip.</span>
    : <>→ {departures} departure{departures === 1 ? '' : 's'}{check.overlaps.length > 0 && <span className="text-red-500 font-normal"> · overlapping windows</span>}</>;

  return (
    <Drawer
      icon="⏲"
      iconClassName="bg-teal-light text-teal"
      title="Edit frequency"
      sub={`${ctx} · ${tripId} — headway windows. The trip's stop times stay editable in the grid.`}
      count={count}
      applyLabel={empty ? 'Remove frequency' : 'Apply windows'}
      canApply={check.canApply}
      onApply={() => onApply(check.normalized)}
      onCancel={onCancel}
    >
      {windows.map((w, i) => {
        const err = check.errors[i];
        const overlap = check.overlaps.includes(i);
        const note = err.badTime ? 'enter times like 06:00'
          : err.badHeadway ? 'headway must be > 0'
          : err.badRange ? 'end must be after start'
          : overlap ? 'overlaps another window' : null;
        return (
          <div key={i} className="basis-full flex items-center gap-2 flex-wrap">
            <span>Every</span>
            <input className={TIN_NUM} type="number" min={1} aria-label={`Window ${i + 1} headway minutes`}
              value={headwayMinutesInput(w.headway_secs)}
              onChange={(e) => setW(i, { headway_secs: parseHeadwayMinutes(e.target.value) })} />
            <span>min from</span>
            <input className={TIN_TIME} aria-label={`Window ${i + 1} start`} value={w.start_time} onChange={(e) => setW(i, { start_time: e.target.value })} />
            <span>to</span>
            <input className={TIN_TIME} aria-label={`Window ${i + 1} end`} value={w.end_time} onChange={(e) => setW(i, { end_time: e.target.value })} />
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[12.5px]">
              <input type="checkbox" checked={w.exact_times === 1} onChange={(e) => setW(i, { exact_times: e.target.checked ? 1 : 0 })} className="accent-coral" />
              Exact times
            </label>
            {note && <span className="text-[11px] text-red-500">{note}</span>}
            <button type="button" onClick={() => setWindows((ws) => ws.filter((_, k) => k !== i))} title="Remove window"
              className="ml-auto w-6 h-6 flex items-center justify-center rounded text-warm-gray hover:text-red-500 hover:bg-red-50 text-base leading-none">×</button>
          </div>
        );
      })}
      <button type="button" onClick={() => setWindows((ws) => [...ws, { ...DEFAULT_WINDOW }])}
        className="basis-full text-left text-[12.5px] font-heading font-bold text-teal hover:text-[#0d7a6f]">+ Add window</button>
    </Drawer>
  );
}

/* ---------- ⇆ Shift selected trips ---------- */

/** What a candidate shift would do, computed by the orchestrator from the
 *  live feed (`planShiftTrips` + `newBlockOverlaps`) as the planner types. */
export interface ShiftPreview {
  ok: boolean;
  error?: string;
  tripCount: number;
  /** frequencies.txt windows that move with their template trips. */
  windowCount: number;
  /** Selected trips that carry a block_id. */
  blockedTripCount: number;
  /** Block overlaps the shift would CREATE (blocks are never reassigned). */
  newOverlaps: { blockId: string; tripA: string; tripB: string }[];
  /** Shortest turnaround layover on the route + day type, before and after
   *  (seconds). Shifting one direction quietly changes the layovers. */
  shortestLayoverBefore?: number | null;
  shortestLayoverAfter?: number | null;
  minLayoverSecs?: number;
}

const SHIFT_PRESETS = [-15, -10, -5, 5, 10, 15];
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;

export function ShiftDrawer({
  ctx, getPreview, onApply, onCancel,
}: {
  /** e.g. "7 trips selected · Outbound". */
  ctx: string;
  getPreview: (deltaMin: number) => ShiftPreview;
  onApply: (deltaMin: number) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('+10');
  const delta = parseShiftMinutes(text);
  const preview: ShiftPreview | null = useMemo(() => (delta == null ? null : getPreview(delta)), [delta, getPreview]);
  const canApply = !!preview?.ok;
  const n = preview?.tripCount ?? 0;
  const trips = `${n} trip${n === 1 ? '' : 's'}`;

  let count: ReactNode;
  if (delta == null) count = <span className="text-red-500">Enter whole minutes, e.g. +10 or -5.</span>;
  else if (!preview?.ok) count = <span className="text-red-500">{preview?.error ?? '—'}</span>;
  else {
    const parts = [`Moves ${trips} ${delta > 0 ? 'later' : 'earlier'} by ${Math.abs(delta)} min`];
    if (preview.windowCount > 0) parts.push(`${preview.windowCount} frequency window${preview.windowCount === 1 ? '' : 's'} move too`);
    count = parts.join(' · ');
  }

  const overlapNote = preview?.ok && preview.newOverlaps.length > 0 ? (
    <span className="basis-full text-[11.5px] text-red-600">
      ⚠ Creates {preview.newOverlaps.length} block conflict{preview.newOverlaps.length === 1 ? '' : 's'}{' '}
      ({preview.newOverlaps.slice(0, 2).map((o) => `block ${o.blockId}: ${o.tripA} ↔ ${o.tripB}`).join('; ')}
      {preview.newOverlaps.length > 2 ? '; …' : ''}). Block assignments are kept as they are; fix them in the Blocks view (Re-block, or drag a trip).
    </span>
  ) : preview?.ok && preview.blockedTripCount > 0 ? (
    <span className="basis-full text-[11.5px] text-warm-gray">
      {preview.blockedTripCount} of these trip{preview.blockedTripCount === 1 ? ' is' : 's are'} on a block. Block assignments are kept as they are; check layovers in the Blocks view.
    </span>
  ) : null;

  const la = preview?.ok ? preview.shortestLayoverAfter : null;
  const lb = preview?.ok ? preview.shortestLayoverBefore : null;
  const layoverNote = la != null && la !== lb ? (
    <span className={`basis-full text-[11.5px] ${la < (preview?.minLayoverSecs ?? 0) ? 'text-red-600' : 'text-warm-gray'}`}>
      Shortest layover {lb != null ? `${Math.round(lb / 60)} min → ` : 'becomes '}{Math.round(la / 60)} min{la < 0 ? ' (a bus would leave before it arrives)' : ''}.
    </span>
  ) : null;

  return (
    <Drawer
      icon="⇆"
      iconClassName="bg-teal-light text-teal"
      title="Shift trips"
      sub={`${ctx} — every arrival and departure moves by the same amount; run times stay intact.`}
      count={count}
      applyLabel={canApply && delta != null ? `Shift ${trips} ${signed(delta)} min` : 'Shift trips'}
      canApply={canApply}
      onApply={() => { if (delta != null) onApply(delta); }}
      onCancel={onCancel}
    >
      <label htmlFor="shift-minutes">Shift by</label>
      <input
        id="shift-minutes"
        autoFocus
        className={`${TIN_NUM} w-[64px] ${delta == null ? 'border-red-400 focus:border-red-500' : ''}`}
        inputMode="numeric"
        value={text}
        aria-invalid={delta == null}
        title="Minutes: positive = later, negative = earlier"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && canApply && delta != null) onApply(delta); }}
      />
      <span>min</span>
      {SHIFT_PRESETS.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => setText(p > 0 ? `+${p}` : String(p))}
          className={`h-6 px-2 rounded border font-heading font-bold text-[11.5px] tabular-nums ${
            delta === p ? 'bg-coral border-coral text-white' : 'bg-white border-sand text-warm-gray hover:border-coral hover:text-[#d4603a]'
          }`}
        >
          {signed(p)}
        </button>
      ))}
      {overlapNote}
      {layoverNote}
    </Drawer>
  );
}
