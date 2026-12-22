import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { formatTimeShort, gtfsTimeToSeconds, normalizeTimeInput, secondsToGtfsTime } from '../../utils/time';
import { speedUnit, mphToSpeed, speedToMph, type UnitSystem } from '../../utils/units';
import {
  defaultLayoverSecs, distanceProfile, planBuild, planTotals, profileTotal, roadProfile,
  type BuildInput, type BuildMode, type BuildPattern, type BuildPlan, type DetectedSchedule, type Encoding,
  type ExistingTrip, type PatternStop,
} from '../../services/schedule/scheduleBuilder';
import type { AutoBlockCheck, RouteServiceMetrics } from '../../services/schedule/scheduleCommit';
import { describeScheme } from '../../services/schedule/tripIdPattern';

/** One direction the builder can lay out: the pattern (minus run time and
 *  profile, which the form decides) and what its existing trips look like. */
export interface BuilderDirection {
  label: string;
  pattern: Omit<BuildPattern, 'runSecs' | 'profile'>;
  detected: DetectedSchedule;
  /** Pattern length in metres (shape, else stop to stop), for average speed. */
  lengthM: number;
}

export interface BuilderContext {
  ctx: string;
  primary: BuilderDirection;
  paired: BuilderDirection | null;
  /** Why there is no return direction to pair, when `paired` is null. */
  pairedUnavailable?: string;
  existing: ExistingTrip[];
  allTripIds: ReadonlySet<string>;
  encoding: Encoding;
  encodingFromSetting: boolean;
  rememberedLayoverMin?: number;
  autoBlock: AutoBlockCheck;
  unitSystem: UnitSystem;
  estimateDefaults: { dwellSec: number; speedFactor: number };
  /** Cumulative car seconds per stop from the road network, or null. */
  estimateRoad: (stops: PatternStop[]) => Promise<number[] | null>;
  metrics: (plan: Extract<BuildPlan, { ok: true }> | null) => { before: RouteServiceMetrics; after: RouteServiceMetrics | null };
}

export interface BuilderApply {
  plan: Extract<BuildPlan, { ok: true }>;
  autoBlockMinLayoverSecs: number | null;
  layoverMin: number;
}

const TIN = 'h-[28px] rounded-md border border-sand bg-white font-mono text-[12.5px] text-dark-brown px-2 text-center focus:outline-none focus:border-coral';
const BAD = 'border-red-400 focus:border-red-500';
const HEADWAY_PRESETS = [10, 15, 20, 30, 60];

const fmt = (sec: number | null | undefined) => (sec == null ? '—' : formatTimeShort(secondsToGtfsTime(sec)));
const mins = (sec: number | null | undefined) => (sec == null ? null : Math.round(sec / 60));
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n / 1000)}k`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function parseTime(text: string): number | null {
  const n = normalizeTimeInput(text);
  return n ? gtfsTimeToSeconds(n) : null;
}

type RoadState = { status: 'loading' } | { status: 'ok'; cum: number[] } | { status: 'failed' };

/** Run-time state for one direction: the minutes field (null until known) and
 *  whether the planner typed it. */
interface RunState { min: number | null; touched: boolean }

function useRoadEstimate(dir: BuilderDirection | null, estimate: BuilderContext['estimateRoad']): RoadState | null {
  const [state, setState] = useState<RoadState | null>(dir ? { status: 'loading' } : null);
  const key = dir ? dir.pattern.stops.map((s) => `${s.lat},${s.lon}`).join(';') : '';
  useEffect(() => {
    if (!dir) { setState(null); return; }
    let live = true;
    setState({ status: 'loading' });
    estimate(dir.pattern.stops)
      .then((cum) => { if (live) setState(cum && cum.length === dir.pattern.stops.length ? { status: 'ok', cum } : { status: 'failed' }); })
      .catch(() => { if (live) setState({ status: 'failed' }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

function Section({ n, title, children, aside }: { n: number; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="py-2.5 border-t border-sand first:border-t-0">
      <div className="flex items-baseline gap-2 mb-1.5">
        <span className="font-heading font-extrabold text-[11px] uppercase tracking-wider text-warm-gray">{n} · {title}</span>
        {aside && <span className="ml-auto text-[11.5px] text-warm-gray">{aside}</span>}
      </div>
      <div className="flex items-center gap-2 flex-wrap text-xs text-brown">{children}</div>
    </section>
  );
}

/**
 * Timetable › Build schedule. One form: first departure, headway, last
 * departure or number of trips, run time (road-network estimate shown beside
 * the existing trips' run times), and the return direction after a layover.
 * Re-runnable: each run covers a window and reports exactly what it adds,
 * removes and keeps. Nothing touches the feed until Apply; Cancel discards.
 */
export function ScheduleBuilder({ c, onApply, onCancel }: { c: BuilderContext; onApply: (a: BuilderApply) => void; onCancel: () => void }) {
  const det = c.primary.detected;
  const hasExisting = c.existing.some((t) => t.directionId === c.primary.pattern.directionId && t.patternKey === c.primary.pattern.patternKey);

  // Window + headway, read back from the trips on screen when there are any.
  const [firstText, setFirstText] = useState(() => fmt(det.firstSec ?? 6 * 3600));
  const [endKind, setEndKind] = useState<'last' | 'count'>('last');
  const [lastText, setLastText] = useState(() => fmt(det.lastSec ?? 22 * 3600));
  const [countText, setCountText] = useState(() => String(det.tripCount || 12));
  const [headText, setHeadText] = useState(() => String(mins(det.headwaySecs) ?? 30));

  const [runInput, setRunInput] = useState<'minutes' | 'speed'>('minutes');
  const road = useRoadEstimate(c.primary, c.estimateRoad);
  const roadBack = useRoadEstimate(c.paired, c.estimateRoad);
  const [run, setRun] = useState<RunState>({ min: mins(det.medianRunSecs), touched: false });
  const [runBack, setRunBack] = useState<RunState>({ min: mins(c.paired?.detected.medianRunSecs), touched: false });

  const roadMin = (r: RoadState | null) => (r?.status === 'ok'
    ? Math.max(1, Math.round(profileTotal(roadProfile(r.cum, c.estimateDefaults.dwellSec, c.estimateDefaults.speedFactor)) / 60))
    : null);
  const roadOut = roadMin(road);
  const roadIn = roadMin(roadBack);
  // An untouched run time follows the best default as it arrives: existing
  // trips' median, else the road estimate (decision 2026-12-22 #3).
  useEffect(() => {
    if (!run.touched && run.min == null && roadOut != null) setRun({ min: roadOut, touched: false });
  }, [roadOut, run.touched, run.min]);
  useEffect(() => {
    if (!runBack.touched && runBack.min == null) {
      const v = roadIn ?? (run.min ?? null);
      if (v != null && (roadBack?.status !== 'loading')) setRunBack({ min: v, touched: false });
    }
  }, [roadIn, runBack.touched, runBack.min, run.min, roadBack?.status]);

  const [pair, setPair] = useState(!!c.paired);
  const defaultLay = c.rememberedLayoverMin ?? Math.round(defaultLayoverSecs((run.min ?? 20) * 60, (runBack.min ?? run.min ?? 20) * 60) / 60);
  const [layText, setLayText] = useState<string | null>(null);
  const layMin = layText == null ? defaultLay : Number(layText);
  const [backFirstText, setBackFirstText] = useState<string | null>(null);
  const [mode, setMode] = useState<BuildMode>('add');
  const [replaceHand, setReplaceHand] = useState(false);
  const [autoBlock, setAutoBlock] = useState(c.autoBlock.ok);

  // ---- parse ----
  const firstSec = parseTime(firstText);
  const lastSec = parseTime(lastText);
  const count = Number(countText);
  const head = Number(headText);
  const headOk = Number.isInteger(head) && head > 0;
  const layOk = Number.isFinite(layMin) && layMin >= 0 && Number.isInteger(layMin);
  const backFirstSec = backFirstText == null ? undefined : parseTime(backFirstText);

  const profileFor = (dir: BuilderDirection, r: RoadState | null) => (r?.status === 'ok'
    ? roadProfile(r.cum, c.estimateDefaults.dwellSec, c.estimateDefaults.speedFactor)
    : distanceProfile(dir.pattern.stops));

  const runOk = run.min != null && run.min > 0;
  const runBackOk = !pair || (runBack.min != null && runBack.min > 0);
  const inputError = firstSec == null ? 'Enter a first departure like 06:00.'
    : endKind === 'last' && lastSec == null ? 'Enter a last departure like 22:00.'
    : !headOk ? 'Headway must be a whole number of minutes, 1 or more.'
    : !runOk ? (road?.status === 'loading' ? 'Estimating the run time from the road network…' : 'Enter a run time in minutes.')
    : !runBackOk ? (roadBack?.status === 'loading' ? 'Estimating the return run time…' : 'Enter the return run time in minutes.')
    : pair && !layOk ? 'Layover must be a whole number of minutes, 0 or more.'
    : backFirstText != null && backFirstSec == null ? 'Enter the first return departure like 06:35.'
    : null;

  const plan: BuildPlan | null = useMemo(() => {
    if (inputError) return null;
    const input: BuildInput = {
      primary: { ...c.primary.pattern, runSecs: (run.min as number) * 60, profile: profileFor(c.primary, road) },
      paired: pair && c.paired ? {
        pattern: { ...c.paired.pattern, runSecs: (runBack.min as number) * 60, profile: profileFor(c.paired, roadBack) },
        layoverSecs: layMin * 60,
        firstSec: backFirstSec ?? undefined,
      } : null,
      firstSec: firstSec as number,
      end: endKind === 'last' ? { kind: 'last', lastSec: lastSec as number } : { kind: 'count', count },
      headwaySecs: head * 60,
      mode,
      replaceHandEdited: replaceHand,
      encoding: c.encoding,
      existing: c.existing,
      allTripIds: c.allTripIds,
    };
    return planBuild(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputError, run.min, runBack.min, road, roadBack, pair, layMin, backFirstSec, firstSec, lastSec, endKind, count, head, mode, replaceHand, c]);

  const okPlan = plan?.ok ? plan : null;
  const totals = okPlan ? planTotals(okPlan) : null;
  const metrics = useMemo(() => c.metrics(okPlan), [c, okPlan]);
  const error = inputError ?? (plan && !plan.ok ? plan.error : null);

  // Anything in the window to decide about? (the mode choice only matters then)
  const windowHasTrips = !!okPlan && okPlan.directions.some((d) => d.alreadyRun.length + d.removed.length + d.retimed.length + d.unchanged.length + d.protectedHandEdited.length > 0)
    || mode === 'replace';
  const handInWindow = okPlan ? okPlan.directions.reduce((n, d) => n + d.protectedHandEdited.length + d.overwrittenHandEdited.length, 0) : 0;
  const changes = totals ? totals.added + totals.removed + totals.retimed : 0;

  const backFirstShown = pair && firstSec != null
    ? backFirstSec ?? firstSec + (run.min ?? 0) * 60 + (layOk ? layMin : 0) * 60
    : null;

  const applyLabel = !totals ? 'Build schedule'
    : mode === 'replace' ? `Replace in window: +${totals.added} −${totals.removed}${totals.retimed ? ` · re-time ${totals.retimed}` : ''}`
    : hasExisting ? `Add ${plural(totals.added, 'trip')}`
    : `Build ${plural(totals.added, 'trip')}`;

  const dirName = (d: 0 | 1) => (d === c.primary.pattern.directionId ? c.primary.label : c.paired?.label ?? '');
  const speedOf = (dir: BuilderDirection, m: number | null) => (m && m > 0 && dir.lengthM > 0 ? (dir.lengthM / 1609.344) / (m / 60) : null);
  const setFromSpeed = (dir: BuilderDirection, text: string, setter: (r: RunState) => void) => {
    const v = Number(text);
    if (!Number.isFinite(v) || v <= 0 || dir.lengthM <= 0) { setter({ min: null, touched: true }); return; }
    const mph = speedToMph(v, c.unitSystem);
    setter({ min: Math.max(1, Math.round(((dir.lengthM / 1609.344) / mph) * 60)), touched: true });
  };

  const runRow = (dir: BuilderDirection, r: RoadState | null, roadM: number | null, state: RunState, setter: (r: RunState) => void, id: string) => {
    const d = dir.detected;
    const existingText = d.medianRunSecs == null ? 'no trips yet'
      : d.minRunSecs !== d.maxRunSecs ? `${mins(d.medianRunSecs)} min (${mins(d.minRunSecs)}–${mins(d.maxRunSecs)})` : `${mins(d.medianRunSecs)} min`;
    const sp = speedOf(dir, state.min);
    return (
      <div className="basis-full grid grid-cols-[110px_1fr] items-center gap-x-2 gap-y-0.5" key={id}>
        <span className="font-semibold text-dark-brown">{dir.label}</span>
        <span className="flex items-center gap-2 flex-wrap">
          {runInput === 'minutes' ? (
            <>
              <input
                aria-label={`${dir.label} run time (minutes)`}
                className={`${TIN} w-[56px] ${state.min == null || state.min <= 0 ? BAD : ''}`}
                type="number" min={1} value={state.min ?? ''}
                onChange={(e) => setter({ min: e.target.value === '' ? null : Math.round(Number(e.target.value)), touched: true })}
              />
              <span>min end to end</span>
              {sp != null && <span className="text-warm-gray">≈ {mphToSpeed(sp, c.unitSystem).toFixed(1)} {speedUnit(c.unitSystem)}</span>}
            </>
          ) : (
            <>
              <input
                aria-label={`${dir.label} average speed`}
                className={`${TIN} w-[60px]`}
                type="number" min={1} step="any"
                defaultValue={sp != null ? mphToSpeed(sp, c.unitSystem).toFixed(1) : ''}
                onChange={(e) => setFromSpeed(dir, e.target.value, setter)}
              />
              <span>{speedUnit(c.unitSystem)} average →</span>
              <b className="font-mono">{state.min ?? '—'} min</b>
            </>
          )}
          <span className="text-warm-gray">·</span>
          <span className="text-warm-gray" title={`Road network (Mapbox), ${c.estimateDefaults.dwellSec} s dwell per stop, buses ×${c.estimateDefaults.speedFactor} slower than a car`}>
            Road network: {r?.status === 'loading' ? 'estimating…' : r?.status === 'failed' ? 'unavailable' : `${roadM} min`}
          </span>
          {roadM != null && state.min !== roadM && (
            <button type="button" className="text-[11.5px] font-heading font-bold text-teal hover:underline" onClick={() => setter({ min: roadM, touched: true })}>use</button>
          )}
          <span className="text-warm-gray">· Existing trips: {existingText}</span>
          {d.medianRunSecs != null && state.min !== mins(d.medianRunSecs) && (
            <button type="button" className="text-[11.5px] font-heading font-bold text-teal hover:underline" onClick={() => setter({ min: mins(d.medianRunSecs), touched: true })}>use</button>
          )}
        </span>
      </div>
    );
  };

  const metricRow = (label: string, b: number, a: number | null | undefined, f: (n: number) => string) => (
    <span className="whitespace-nowrap">
      <span className="text-warm-gray">{label} </span>
      <b className="font-heading text-dark-brown">{f(b)}</b>
      {a != null && Math.abs(a - b) > 1e-6 && <> → <b className="font-heading text-dark-brown">{f(a)}</b></>}
    </span>
  );

  return (
    <div role="region" aria-label="Build schedule" className="shrink-0 bg-cream border-b border-sand flex flex-col max-h-[62vh]">
      <div className="flex items-start gap-3 px-4 pt-3">
        <div className="shrink-0 w-[34px] h-[34px] rounded-[10px] flex items-center justify-center text-base bg-coral-light text-coral">✨</div>
        <div className="min-w-0">
          <div className="font-heading font-extrabold text-[14.5px] text-dark-brown">Build schedule</div>
          <div className="text-xs text-warm-gray mt-px">
            {c.ctx} — {hasExisting
              ? 'read back from the trips on screen. Change the window to add trips (e.g. a morning peak) or replace what runs in it.'
              : 'set the first trip and a headway; run times come from the road network.'}
          </div>
        </div>
      </div>

      <div className="px-4 pb-1 overflow-y-auto min-h-0 flex-1">
        <Section n={1} title="Trips" aside={det.tripCount > 0 ? `On screen: ${det.tripCount} trips, ${fmt(det.firstSec)}–${fmt(det.lastSec)}${det.headwaySecs ? `, mostly every ${mins(det.headwaySecs)} min` : ''}` : undefined}>
          <label htmlFor="sb-first">First departure</label>
          <input id="sb-first" className={`${TIN} w-[70px] ${firstSec == null ? BAD : ''}`} value={firstText} onChange={(e) => setFirstText(e.target.value)} />
          <span>every</span>
          <input aria-label="Headway (minutes)" className={`${TIN} w-[52px] ${headOk ? '' : BAD}`} type="number" min={1} value={headText} onChange={(e) => setHeadText(e.target.value)} />
          <span>min</span>
          {HEADWAY_PRESETS.map((h) => (
            <button key={h} type="button" onClick={() => setHeadText(String(h))}
              className={`h-6 px-2 rounded border font-heading font-bold text-[11.5px] ${head === h ? 'bg-coral border-coral text-white' : 'bg-white border-sand text-warm-gray hover:border-coral hover:text-[#d4603a]'}`}>{h}</button>
          ))}
          <span className="w-px h-[18px] bg-sand" aria-hidden="true" />
          <select aria-label="End rule" value={endKind} onChange={(e) => setEndKind(e.target.value as 'last' | 'count')}
            className="h-[28px] rounded-md border border-sand bg-white text-xs px-1.5 focus:outline-none focus:border-coral">
            <option value="last">until</option>
            <option value="count">number of trips</option>
          </select>
          {endKind === 'last'
            ? <input aria-label="Last departure" className={`${TIN} w-[70px] ${lastSec == null ? BAD : ''}`} value={lastText} onChange={(e) => setLastText(e.target.value)} />
            : <input aria-label="Number of trips" className={`${TIN} w-[56px] ${Number.isInteger(count) && count >= 1 ? '' : BAD}`} type="number" min={1} value={countText} onChange={(e) => setCountText(e.target.value)} />}
        </Section>

        <Section n={2} title="Run time" aside={
          <span className="inline-flex items-center gap-1">
            Enter as
            <button type="button" onClick={() => setRunInput('minutes')} className={`px-1.5 rounded ${runInput === 'minutes' ? 'bg-white border border-sand text-dark-brown' : 'hover:underline'}`}>total minutes</button>
            <button type="button" onClick={() => setRunInput('speed')} className={`px-1.5 rounded ${runInput === 'speed' ? 'bg-white border border-sand text-dark-brown' : 'hover:underline'}`}>average speed</button>
          </span>
        }>
          {runRow(c.primary, road, roadOut, run, setRun, 'out')}
          {pair && c.paired && runRow(c.paired, roadBack, roadIn, runBack, setRunBack, 'back')}
          <span className="basis-full text-[11px] text-warm-gray">
            Times between stops follow the road network{road?.status === 'ok' ? '' : ' (or distance, until it answers)'}, scaled to the minutes above and rounded to whole minutes.
          </span>
        </Section>

        <Section n={3} title="Return trips and vehicles">
          {c.paired ? (
            <>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" className="accent-coral" checked={pair} onChange={(e) => setPair(e.target.checked)} />
                Build {c.paired.label} too, leaving after a
              </label>
              <input aria-label="Layover (minutes)" disabled={!pair} className={`${TIN} w-[48px] ${layOk ? '' : BAD}`} type="number" min={0}
                value={layText ?? String(defaultLay)} onChange={(e) => setLayText(e.target.value)} />
              <span>min layover at {c.primary.pattern.stops[c.primary.pattern.stops.length - 1]?.name}</span>
              {pair && (
                <span className="text-warm-gray">
                  · first {c.paired.label} trip{' '}
                  {backFirstText == null ? (
                    <>
                      <b className="font-mono text-dark-brown">{fmt(backFirstShown)}</b>{' '}
                      <button type="button" className="text-[11.5px] font-heading font-bold text-teal hover:underline" onClick={() => setBackFirstText(fmt(backFirstShown))}>change</button>
                    </>
                  ) : (
                    <>
                      <input aria-label="First return departure" className={`${TIN} w-[70px] ${backFirstSec == null ? BAD : ''}`} value={backFirstText} onChange={(e) => setBackFirstText(e.target.value)} />{' '}
                      <button type="button" className="text-[11.5px] font-heading font-bold text-teal hover:underline" onClick={() => setBackFirstText(null)}>reset</button>
                    </>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="text-warm-gray">{c.pairedUnavailable ?? 'This route has one direction.'}</span>
          )}
          <span className="basis-full h-0" />
          <label className={`inline-flex items-center gap-1.5 ${c.autoBlock.ok ? 'cursor-pointer' : 'opacity-60'}`} title={c.autoBlock.ok ? undefined : c.autoBlock.reason}>
            <input type="checkbox" className="accent-coral" disabled={!c.autoBlock.ok} checked={autoBlock && c.autoBlock.ok} onChange={(e) => setAutoBlock(e.target.checked)} />
            Re-block this route&rsquo;s trips on this day after building (min layover {layOk ? layMin : '—'} min)
          </label>
          {!c.autoBlock.ok && <span className="text-[11px] text-warm-gray">{c.autoBlock.reason}</span>}
        </Section>

        {okPlan && (windowHasTrips || hasExisting) && (
          <Section n={4} title={`Inside ${fmt(okPlan.directions[0].windowStart)}–${fmt(okPlan.directions[0].windowEnd)}`}>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" className="accent-coral" checked={mode === 'add'} onChange={() => setMode('add')} />
              Add alongside existing trips
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" className="accent-coral" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              Replace trips in this window
            </label>
            {mode === 'replace' && handInWindow > 0 && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-800">
                <input type="checkbox" className="accent-coral" checked={replaceHand} onChange={(e) => setReplaceHand(e.target.checked)} />
                Also replace {plural(handInWindow, 'hand-edited trip')}
              </label>
            )}
            <span className="basis-full text-[11px] text-warm-gray">Trips outside the window are never touched.</span>
          </Section>
        )}

        {okPlan && totals && (
          <div className="py-2 border-t border-sand text-xs text-brown space-y-1" aria-live="polite">
            {okPlan.directions.map((d) => (
              <div key={`${d.directionId}${d.patternKey}`}>
                <b className="text-dark-brown">{dirName(d.directionId)}</b>{' '}
                {fmt(d.windowStart)}–{fmt(d.windowEnd)}: {[
                  d.added.length ? `adds ${d.added.length}` : 'adds 0',
                  d.removed.length ? `removes ${d.removed.length}` : null,
                  d.retimed.length ? `re-times ${d.retimed.length}` : null,
                  d.unchanged.length ? `${d.unchanged.length} unchanged` : null,
                  d.alreadyRun.length ? `${d.alreadyRun.length} already run at those times` : null,
                  d.protectedHandEdited.length ? `${plural(d.protectedHandEdited.length, 'hand-edited trip')} kept` : null,
                  d.overwrittenHandEdited.length ? `${plural(d.overwrittenHandEdited.length, 'hand-edited trip')} overwritten` : null,
                  d.outside ? `${d.outside} outside the window untouched` : null,
                ].filter(Boolean).join(' · ')}
                {d.nearClashes > 0 && <span className="text-amber-700"> · ⚠ {plural(d.nearClashes, 'new trip')} within 2 min of an existing one</span>}
              </div>
            ))}
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 pt-0.5">
              {metricRow('Trips', metrics.before.trips, metrics.after?.trips, String)}
              {metricRow('Buses', metrics.before.vehicles, metrics.after?.vehicles, String)}
              {metricRow('Revenue hours/day', metrics.before.revHoursPerDay, metrics.after?.revHoursPerDay, (n) => n.toFixed(1))}
              {metricRow('Route cost/yr', metrics.before.annualCost, metrics.after?.annualCost, money)}
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 flex items-center gap-3 px-4 py-2.5 border-t border-sand bg-cream">
        <span className="mr-auto text-[11.5px] min-w-0">
          {error
            ? <span className="text-red-600 font-semibold">{error}</span>
            : (
              <span className="text-warm-gray">
                {c.encoding === 'frequency' ? 'Saved as a frequency window (frequencies.txt)' : 'Saved as individual trips'}
                {c.encodingFromSetting ? ', per Settings.' : ', like the rest of this feed. Change this in Settings.'}
                {' '}New trip IDs: {describeScheme(c.primary.pattern.idScheme, c.allTripIds)}, …
              </span>
            )}
        </span>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button
          variant="primary"
          disabled={!okPlan || changes === 0}
          title={okPlan && changes === 0 ? 'Nothing to change: every departure already runs.' : undefined}
          onClick={() => okPlan && onApply({
            plan: okPlan,
            autoBlockMinLayoverSecs: autoBlock && c.autoBlock.ok ? (layOk ? layMin : 0) * 60 : null,
            layoverMin: layOk ? layMin : defaultLay,
          })}
        >
          {applyLabel}
        </Button>
      </div>
    </div>
  );
}
